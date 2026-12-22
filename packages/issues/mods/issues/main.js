// The Issues panel: the GitHub issues (open, closed or all) of the repository the focused pane is in, grouped by
// priority, flow, area or type, with what blocks what, a PRs tab with its open pull requests and
// their checks, and a CI tab with the workflow runs. The search field can also ask GitHub itself, by
// hand. It only reads: nothing here writes to GitHub.
//
//   refresh()   finds the repository (git, then `gh repo view`) and reads its issues (data.js)
//   due()       on a timer: reads again when the folder changed, every few minutes while shown,
//               and soon after a commit, merge, pull or push moves the repository's branches
//   listKey()   the keys of the list, while the panel has the keyboard
//   render()    the header, Group by and the search field, a one-line summary, and the grouped list
//
// Switching projects is instant for a folder seen before: which repository a folder belongs to is
// remembered (the refresh button looks it up again), and the last few repositories' issues are kept
// and shown at once while GitHub is read again in the background.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Popover, Scrollbar, ScrollHandle, TextView, InputState, Input } from "gpui-base";
import { spaces, panes, focused, exec, theme, props, window, layout, layoutOptions, shared, nextCommand, openOverlay, run, checking } from "herdr";
import { repoOf, fetchIssues, fetchPulls, fetchRuns, searchGitHub, fetchConversation, foldText, runGroup, runBoard, runsLabel, searchRuns, checksLabel, searchPulls, pullGroups, isDenied, search, grouped, filterMilestone, NONE, VIEWS, forAgent, ago, isPriority, isBlocked, areaOf, typeOf } from "./data.js";

const MOD = "issues";
const EVERY = 5 * 60 * 1000;
const SETTLE = 5 * 1000;       // after branches move, GitHub takes a moment to close the issues a push names
const FRESH = 60 * 1000;       // a repository read this recently isn't read again on a switch
const KEEP_ENTRIES = 16;       // lists kept between switches and restarts: a repository and a key (a state or the PRs) each
const KEEP_PLACES = 60;        // folders whose repository is remembered
const KEEP_REFS = 20;          // checkouts whose branches are remembered, to see them move
const KEEP_TALKS = 100;        // conversations kept in memory (never on disk)
const KEEP_VIEWS = 60;         // repositories whose chosen view is remembered
const KEEP_BYTES = 900 << 10;  // most UTF-8 bytes the kept lists (issues and pull requests) may take (the store refuses a value over 1 MiB)

function load(name, fallback) {
  try { return JSON.parse(localStorage.getItem(name) ?? "null") ?? fallback; } catch { return fallback; }
}

// Everything stored is a convenience: a write the store refuses must not stop the panel.
function store(name, text) {
  try { localStorage.setItem(name, text); } catch (e) { console.log(`issues: couldn't keep ${name}: ${e?.message ?? e}`); }
}

// UTF-8 size of a string (Korean is 3 bytes a character, `length` counts it as 1).
function bytes(text) {
  let n = 0;
  for (let k = 0; k < text.length; k++) {
    const c = text.charCodeAt(k);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00) { n += 4; k++; }   // a surrogate pair
    else n += 3;
  }
  return n;
}

// Where a repository's issues were read: each machine has its own `gh` login, which may see other
// issues, so what one read is never shown for another. Each state (open, closed, all) and the pull
// requests and the workflow runs are kept apart: KEYS are the lists a repository on a machine can have.
const STATES = ["open", "closed", "all"];
const KEYS = [...STATES, "pulls", "runs"];
const TABS = ["issues", "pulls", "runs"];
const RUN_TITLES = { failing: "Failing", running: "Running", passed: "Passed", other: "Other", pulls: "Pull requests" };
const source = (repo, on, state = "open") => JSON.stringify([on, repo, state]);

// The folder and machine of the focused terminal. A mod pane (the editor, a diff) is in no folder:
// the one the tab's terminal had last stays, else a terminal's of that tab or space.
const held = new Map();
function location() {
  const space = spaces().find(s => s.active), f = focused(), all = panes();
  const pane = f?.pane ? all.find(p => p.pane === f.pane) : null;
  if (pane?.mod && held.has(pane.tab)) return held.get(pane.tab);
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const at = { cwd: pane?.cwd || f?.cwd || terminalFolder(all, space, pane?.tab ?? f?.tab) || space?.folder || null, on };
  if (pane && !pane.mod) held.set(pane.tab, at);
  return at;
}

function terminalFolder(all, space, tab) {
  const open = all.filter(p => p.terminal && p.cwd), tabs = new Set((space?.tabs ?? []).map(t => t.id));
  return (open.find(p => p.tab === tab) ?? open.find(p => tabs.has(p.tab)))?.cwd ?? null;
}

// The switch in Power Tools Settings: on unless it is turned off. Off, the panel runs nothing.
const enabled = () => (shared("powertools.features") ?? layoutOptions())?.issues !== false;

// The letter keys of the list, as a Korean keyboard types them.
const HANGUL = { "ㅊ": "c", "ㅐ": "o", "ㅎ": "g", "ㄱ": "r", "ㅡ": "m" };

// Is a block showing this mod on screen: nothing hidden around it, and every stack around it on its
// child? Null when the layout has no block of this mod, so it was opened some other way (a pane, a window).
function shownInLayout(node, shown = true) {
  if (!node || typeof node !== "object") return null;
  const here = shown && !node.hidden;
  if (node.content?.mod === MOD) return here;
  let found = null;
  for (const c of node.children ?? []) {
    const r = shownInLayout(c, here && (node.type !== "stack" || node.active === c.id));
    if (r) return true;
    if (r === false) found = false;
  }
  return found;
}

// Whether the block is inside the `sheet`, where the panels are drawn bare. Not a prop: views with
// the same props share `localStorage`.
function inSheet(node, inside = false) {
  if (!node || typeof node !== "object") return null;
  const here = inside || node.id === "sheet";
  if (node.content?.mod === MOD) return here;
  for (const c of node.children ?? []) {
    const found = inSheet(c, here);
    if (found !== null) return found;
  }
  return null;
}

export default class Issues extends View {
  init(_props, cx) {
    // Props { root, on } pin the folder shown, whatever has the focus: for a window. Read here and
    // kept: after an `await`, `props()` may answer for another copy, the one that drew last.
    const p = props();
    this.pin = typeof p?.root === "string" ? { cwd: p.root, on: p.on ?? null } : null;
    // Which issues are listed: open, closed or all (kept across restarts), and the milestone filter
    // (null: all, NONE, or a number) with the open milestones of the shown repository.
    const state = load("state", "open");
    this.state = STATES.includes(state) ? state : "open";
    const tab = load("tab", "issues");
    this.tab = TABS.includes(tab) ? tab : "issues";
    this.pulls = []; this.pullsTotal = 0; this.runs = []; this.runsTotal = 0;
    this.milestone = null; this.milestones = []; this.msMenu = null; this.msFocus = cx.focus_handle();
    // Repository → the view chosen for it. `view` is the shown repository's (null: none chosen), and
    // `start` the one it has until then: Type without priority labels, null before they are known.
    this.views = load("views", {}); this.view = null; this.start = null;
    try { this.collapsed = new Set(JSON.parse(localStorage.getItem("collapsed") ?? "[]")); } catch { this.collapsed = new Set(); }
    this.issues = []; this.repo = null; this.root = null; this.on = null; this.key = null;
    this.loading = false; this.error = null; this.fetched = 0; this.flash = null; this.copied = null;
    this.expanded = new Set();
    // Unfolded cards' conversations, in memory only, by talkKey(): { updated, read?, error?, loading, turn }, each
    // good for the card's `updated` it was read for. `more`: the long comments unfolded with Show more.
    this.talks = new Map(); this.more = new Set(); this.talkTurn = 0;
    // Folder (`{cwd, on}`) → { root, repo }, and repository on a machine and key (source()) → { issues,
    // fetched, ranked, openTotal, milestones } or { pulls, fetched, total }, most recent last.
    this.places = load("places", {});
    this.cache = new Map(load("cache", []));
    // Checkout (`{root, on}`) → its branches as last read, the last looked at last.
    this.refs = new Map();
    // Reads are numbered as they begin: the last one kept for each source() (`newest`), so that a
    // slow one never replaces a later one's issues. `owed`: a read was given up out of sight.
    this.turn = 0; this.newest = new Map(); this.owed = false; this.openTotal = 0;
    this.scroll = ScrollHandle.new(); this.drawn = false;
    // The keyboard: the panel's own handle, and the row the keys act on ({ group, number }, number
    // null for a group's header). That row tracks the handle, and keys go up from it to the panel.
    this.handle = cx.focus_handle(); this.cursor = null;
    // The Group by menu while it is open: { at }, the view the arrow keys are on.
    this.menu = null; this.menuFocus = cx.focus_handle();
    // The search field. While it has text every group starts unfolded, and the ones folded
    // meanwhile are kept apart from the saved ones.
    this.query = InputState.new({ placeholder: "Search" }); this.querying = false; this.foldedInSearch = new Set();
    // What GitHub found for a search asked by hand, in place of the list (never kept), and the last search's number.
    this.found = null; this.searchTurn = 0;
    this.query.on("change", (_e, cx) => this.searched(cx));
    // Enter goes to the list; Ctrl or Cmd+Enter asks GitHub (the only way out besides the row and its click).
    this.query.on("submit", (e, cx) => e?.secondary ? this.searchGitHubFor(cx) : this.toList(cx));
    this.query.on("focus", (_e, cx) => { this.querying = true; cx.notify(); });
    this.query.on("blur", (_e, cx) => { this.querying = false; cx.notify(); });
    if (checking()) return;
    this.due(cx);
    cx.timer.every(20000, cx => this.due(cx));
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "refresh") this.refresh(cx, true);
        if (command === "focus") { this.handle.focus(); cx.notify(); }
      }
    });
  }

  // The list on screen: the PRs tab's, the CI tab's, else the state's.
  shownKey() {
    return this.tab === "pulls" || this.tab === "runs" ? this.tab : this.state;
  }

  // The folder and machine shown: the pinned ones, else those of the focused terminal.
  where() { return this.pin ?? location(); }

  // Turned on, on screen, and Herdr the active app. A window pinned to a folder is on screen as long
  // as it is open: it has no block in the layout.
  shown() {
    return enabled() && window()?.visible !== false && window()?.active !== false && (Boolean(this.pin) || shownInLayout(layout()) !== false);
  }

  // Otherwise the panel runs nothing, not even for a new folder; `render` calls this once it is again.
  due(cx) {
    this.wasShown = this.shown();
    if (!this.wasShown) return;
    if (JSON.stringify(this.where()) !== this.key) return this.refresh(cx);
    if (this.owed || Date.now() - this.fetched > EVERY) this.refresh(cx);
    this.checkRefs(cx);
    this.talkShown(cx);
  }

  // A commit, merge, pull or push moves a branch: read GitHub again once it has settled, so an
  // issue closed by it goes without waiting for the next read. Only `git` runs here, not `gh`;
  // a move while the panel was hidden is seen when it shows again.
  checkRefs(cx) {
    const { root, on } = this, at = JSON.stringify({ root, on });
    if (!root || this.refsChecking) return;
    this.refsChecking = true;
    cx.spawn(async cx => {
      try {
        const r = await exec("git", ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads", "refs/remotes"], { cwd: root, on });
        if (r.code !== 0) return;
        const seen = this.refs.get(at);
        if (seen !== undefined && seen !== r.stdout) {
          await cx.sleep(SETTLE);
          // Hidden or on another project meanwhile: not noted, so found again once this one shows.
          if (!this.shown()) { this.wasShown = false; return; }
          if (JSON.stringify(this.where()) !== this.key || JSON.stringify({ root: this.root, on: this.on }) !== at) return;
          this.reread(cx);
        }
        this.refs.delete(at);
        this.refs.set(at, r.stdout);
        if (this.refs.size > KEEP_REFS) this.refs.delete(this.refs.keys().next().value);
      } catch {
        // git couldn't run or the machine is away: the timed read still comes
      } finally {
        this.refsChecking = false;
      }
    });
  }

  refresh(cx, force = false) {
    if (!enabled()) return;
    // ↻ reads the conversations again too: the unfolded cards' once the list read ends, even a failed one (a read under way is dropped).
    if (force) this.talks.clear();
    const { cwd, on } = this.where(), key = JSON.stringify({ cwd, on });
    const list = this.shownKey();
    const moved = key !== this.key;
    if (this.loading && !moved && !force) return;
    this.key = key;
    if (!cwd) { this.show(null, null, on); this.error = "No folder is open"; this.ticket = null; this.loading = false; cx.notify(); return; }
    // A folder seen before: show its repository's kept issues now, and skip the lookups.
    const place = force ? null : this.places[key];
    if (moved) this.show(place?.repo ?? null, place?.root ?? null, on);
    if (moved && place && Date.now() - this.fetched < FRESH) { this.ticket = null; this.loading = false; cx.notify(); return; }
    const ticket = this.ticket = {}, turn = ++this.turn;
    // Asked before each program: once the panel is out of sight a read goes no further, and is owed
    // for when it shows again. One asked for by hand is finished, unless Issues is turned off.
    const go = () => enabled() && (force || this.shown());
    const stop = () => { if (this.ticket === ticket) { this.owed = true; this.wasShown = false; } };
    this.owed = false;
    this.loading = true; cx.notify();
    cx.spawn(async cx => {
      let root = place?.root, repo = place?.repo;
      try {
        if (!repo) {
          const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
          if (this.ticket !== ticket) return;
          root = top.code === 0 ? top.stdout.trim() : null;
          if (!root) { this.forget(key); this.show(null, null, on); this.error = "Not a git repository"; return; }
          // Several folders share a git root: ask `gh` only for a root not seen yet (or on ↻).
          repo = force ? null : Object.values(this.places).find(p => p.root === root && p.on === on)?.repo;
          if (!repo) {
            if (!go()) return stop();
            const found = await repoOf(root, on);
            if (this.ticket !== ticket) return;
            const was = this.places[key]?.repo;
            // A remote belongs to the whole checkout. Keep other machines and nested roots separate.
            if (force) {
              for (const [folder, entry] of Object.entries(this.places)) {
                if (entry.root !== root || entry.on !== on) continue;
                if (found.repo) entry.repo = found.repo;
                else delete this.places[folder];
              }
            }
            if (!found.repo) {
              if (was && isDenied(found.error ?? "")) this.drop(was, on, KEYS, turn);
              this.forget(key); this.show(null, root, on);
              this.error = /no git remotes/i.test(found.error ?? "") ? "This git repository has no remote. Add one with `git remote add origin <url>`, then refresh." : `Couldn't find the GitHub repository${found.error ? `: ${found.error}` : ""}`;
              return;
            }
            repo = found.repo;
          }
          this.remember(key, root, repo, on);
          // The same repository from another checkout (a nested one, made since): watch that one's branches.
          if (repo !== this.repo) this.show(repo, root, on); else this.root = root;
        }
        if (!go()) return stop();
        const pulling = list === "pulls", running = list === "runs";
        const read = pulling ? await fetchPulls(repo, root, on, go) : running ? await fetchRuns(repo, root, on) : await fetchIssues(repo, root, on, go, { state: list }), fetched = Date.now();
        if (!read) return stop();
        // Kept even if the panel has moved on meanwhile, but not over what a later read brought.
        const from = source(repo, on, list);
        if (turn <= (this.newest.get(from) ?? 0)) return;
        this.newest.set(from, turn);
        this.stash(from, pulling ? { pulls: read.pulls, fetched, total: read.total } : running ? { runs: read.runs, fetched, total: read.total }
          : { issues: read.issues, fetched, ranked: read.ranked, openTotal: read.openTotal, milestones: read.milestones ?? [] });
        // Shown whenever its repository and list are, also when the panel went to another one and came back meanwhile.
        if (source(this.repo, this.on, this.shownKey()) !== from) return;
        if (pulling || running) {
          if (pulling) { this.pulls = read.pulls; this.pullsTotal = read.total; } else { this.runs = read.runs; this.runsTotal = read.total; }
          this.fetched = fetched;
          if (this.ticket === ticket) this.error = null;
          return;
        }
        const { issues, openTotal, ranked, milestones } = read;
        this.issues = issues; this.openTotal = openTotal; this.fetched = fetched; this.milestones = milestones;
        // A milestone filter whose milestone is no longer in the repository would leave an empty list.
        if (typeof this.milestone === "number" && !milestones.some(m => m.number === this.milestone) && !issues.some(i => i.milestone?.number === this.milestone)) this.milestone = null;
        if (this.ticket === ticket) this.error = null;   // a later read's error stays
        this.startOn(ranked);
      } catch (e) {
        const error = String(e?.message ?? e);
        // A refused CI read costs only the CI list (the token may lack Actions access and still read issues),
        // unless the login itself is refused.
        const only = list === "runs" && !/bad credentials|http 401\b|gh auth login/i.test(error);
        const gone = isDenied(error) && this.drop(repo, on, only ? ["runs"] : KEYS, turn);
        // Another state or tab may be on screen by now: its list and its time are not this read's to touch.
        if ((gone && !only) || (this.ticket === ticket && list === this.shownKey())) { this.error = error; this.fetched = Date.now(); }
      } finally {
        if (this.ticket === ticket) this.loading = false;
        // Whatever the list did (it failed, or a later read overtook it), the unfolded cards ↻ cleared are read now.
        this.talkShown(cx);
        cx.notify();
      }
    });
  }

  // Switch the panel to a repository, with its kept issues if there are any.
  show(repo, root, on) {
    if (repo !== this.repo || on !== this.on) this.found = null;
    if (repo !== this.repo) { this.flash = null; this.expanded.clear(); this.clearSearch(); this.start = null; this.menu = null; this.milestone = null; this.msMenu = null; }
    const kept = repo ? this.kept(repo, on, this.shownKey()) : null;
    this.view = this.views[repo] ?? null;
    if (kept?.ranked !== undefined) this.startOn(kept.ranked);
    this.repo = repo; this.root = root; this.on = on; this.error = null;
    this.load(kept);
  }

  // Put a kept list on screen: the PRs tab's, the CI tab's, or the state's issues. The other tabs' lists are empty.
  load(kept) {
    this.fetched = kept?.fetched ?? 0;
    const pulls = this.tab === "pulls", runs = this.tab === "runs", issues = !pulls && !runs;
    this.pulls = pulls ? kept?.pulls ?? [] : []; this.pullsTotal = pulls ? kept?.total ?? 0 : 0;
    this.runs = runs ? kept?.runs ?? [] : []; this.runsTotal = runs ? kept?.total ?? 0 : 0;
    this.issues = issues ? kept?.issues ?? [] : []; this.openTotal = issues ? kept?.openTotal ?? 0 : 0; this.milestones = issues ? kept?.milestones ?? [] : [];
  }

  // Settled once per visit to a repository: the view doesn't change under the pointer when the
  // repository gets its first priority label.
  startOn(ranked) {
    this.start ??= ranked ? "priority" : "type";
  }

  remember(key, root, repo, on) {
    delete this.places[key];
    this.places[key] = { root, repo, on };
    const keys = Object.keys(this.places);
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_PLACES))) delete this.places[k];
    store("places", JSON.stringify(this.places));
  }

  forget(key) {
    delete this.places[key];
    store("places", JSON.stringify(this.places));
  }

  kept(repo, on, key = "open") {
    return this.cache.get(source(repo, on, key));
  }

  // Keep a repository's list for the next switch; the oldest go when there are too many.
  stash(from, entry) {
    this.cache.delete(from);
    this.cache.set(from, entry);
    this.saveCache();
  }

  // GitHub refused a read: what was kept from before goes, under every key (each state, the PRs and CI),
  // or only under `keys`, also from the list. True if it was on screen.
  drop(repo, on, keys, turn) {
    // A later read under any of these keys was let in: this refusal is older than what it brought.
    if (keys.some(k => turn <= (this.newest.get(source(repo, on, k)) ?? 0))) return false;
    let saved = false;
    for (const s of keys) {
      const from = source(repo, on, s);
      this.newest.set(from, Math.max(turn, this.newest.get(from) ?? 0));
      if (this.cache.delete(from)) saved = true;
    }
    if (saved) this.saveCache();
    if (this.repo !== repo || this.on !== on) return false;
    if (keys.includes("runs")) { this.runs = []; this.runsTotal = 0; }
    if (keys.length > 1) { this.issues = []; this.openTotal = 0; this.milestones = []; this.pulls = []; this.pullsTotal = 0; }
    return true;
  }

  // Open, closed or all: the kept list of that state shows at once, and one that is old or missing is
  // read (only while shown: nothing runs out of sight).
  setState(state, cx) {
    if (!STATES.includes(state) || state === this.state) return;
    this.state = state; this.found = null;
    store("state", JSON.stringify(state));
    const kept = this.repo ? this.kept(this.repo, this.on, this.shownKey()) : null;
    this.load(kept);
    // An error is one read's (a repository's, never a folder's): it doesn't follow to another state.
    if (this.repo) this.error = null;
    this.milestone = null; this.expanded.clear(); this.cursor = null;
    if (this.repo && (!kept || Date.now() - kept.fetched > FRESH) && this.shown()) this.reread(cx);
    cx.notify();
  }

  // Issues, PRs or CI: like a state, the kept list shows at once and an old or missing one is read (only
  // while shown). The state, milestone, view menus and the issues' folds don't follow.
  setTab(tab, cx) {
    if (!TABS.includes(tab) || tab === this.tab) return;
    this.tab = tab; this.found = null;
    store("tab", JSON.stringify(tab));
    const kept = this.repo ? this.kept(this.repo, this.on, this.shownKey()) : null;
    this.load(kept);
    // A repository first shown on the PRs tab has not settled its starting view yet.
    if (kept?.ranked !== undefined) this.startOn(kept.ranked);
    if (this.repo) this.error = null;
    this.milestone = null; this.menu = null; this.msMenu = null; this.expanded.clear(); this.cursor = null; this.foldedInSearch.clear();
    this.scroll.scroll_to_item(0);
    if (this.repo && (!kept || Date.now() - kept.fetched > FRESH) && this.shown()) this.reread(cx);
    cx.notify();
  }

  // The milestone filter: null for all, NONE, or a milestone's number.
  setMilestone(sel, cx) {
    this.milestone = sel;
    this.cursor = null;
    this.scroll.scroll_to_item(0);
    this.closeMilestoneMenu(cx);
  }

  // The options of the Milestone menu: All, each open milestone, No milestone.
  milestoneOptions() {
    return [{ id: "all", sel: null, label: "All" }, ...this.milestones.map(m => ({ id: String(m.number), sel: m.number, label: m.title })), { id: "none", sel: NONE, label: "No milestone" }];
  }

  // Open the Milestone menu on the current selection. From the keyboard (`back`) the keyboard goes
  // back to the list once it closes.
  openMilestoneMenu(cx, back = false) {
    this.msMenu = { at: (this.milestoneOptions().find(o => o.sel === this.milestone) ?? { id: "all" }).id, back };
    if (back) cx.timer.after(40, () => { if (this.msMenu) this.msFocus.focus(); });
    cx.notify();
  }

  closeMilestoneMenu(cx) {
    const back = this.msMenu?.back;
    this.msMenu = null;
    if (back) cx.timer.after(40, () => { if (!this.msMenu) this.handle.focus(); });
    cx.notify();
  }

  // A key in the open Milestone menu, as in Group by: ↑/↓ move, Enter chooses. True when taken.
  milestoneKey(key, cx) {
    if (!this.msMenu) return false;
    const options = this.milestoneOptions(), n = options.length, at = Math.max(0, options.findIndex(o => o.id === this.msMenu.at));
    if (key === "down") this.msMenu.at = options[(at + 1) % n].id;
    else if (key === "up") this.msMenu.at = options[(at + n - 1) % n].id;
    else if (key === "enter") this.setMilestone(options[at].sel, cx);
    else return false;
    cx.notify();
    return true;
  }

  // The issues the milestone filter leaves.
  listed() {
    return filterMilestone(this.issues, this.milestone);
  }

  saveCache() {
    while (this.cache.size > KEEP_ENTRIES) this.cache.delete(this.cache.keys().next().value);
    let text = JSON.stringify([...this.cache]);
    while (bytes(text) > KEEP_BYTES && this.cache.size > 1) {
      this.cache.delete(this.cache.keys().next().value);
      text = JSON.stringify([...this.cache]);
    }
    store("cache", bytes(text) > KEEP_BYTES ? "[]" : text);
  }

  setView(view, cx) {
    this.view = view;
    this.closeMenu(cx);
    if (this.repo) {
      delete this.views[this.repo];
      this.views[this.repo] = view;
      for (const repo of Object.keys(this.views).slice(0, -KEEP_VIEWS)) delete this.views[repo];
      store("views", JSON.stringify(this.views));
    }
    cx.notify();
  }

  // The groups folded now, as `view:group`: the saved ones, or a search's own.
  folded() {
    return this.query.value().trim() ? this.foldedInSearch : this.collapsed;
  }

  fold(k, on) {
    const set = this.folded();
    if (on) set.add(k); else set.delete(k);
    if (set === this.collapsed) store("collapsed", JSON.stringify([...set]));
  }

  // Is this group of the shown list folded? The CI tab's Pull requests group starts folded: its saved
  // sign is the opposite one (`runs:pulls:open`), so a fold made by hand is kept too. In a search every group starts unfolded.
  isFolded(group) {
    const k = this.foldKey(group);
    return this.tab === "runs" && group === "pulls" && this.folded() === this.collapsed ? !this.collapsed.has(`${k}:open`) : this.folded().has(k);
  }

  setFolded(group, on) {
    const k = this.foldKey(group);
    if (this.tab === "runs" && group === "pulls" && this.folded() === this.collapsed) this.fold(`${k}:open`, !on); else this.fold(k, on);
  }

  // The search text changed: start again at the top of the list.
  searched(cx) {
    if (!this.query.value().trim()) this.foldedInSearch.clear();
    this.scroll.scroll_to_item(0);
    cx.notify();
  }

  clearSearch() {
    this.found = null;
    if (this.query.value()) this.query.set_value("");
    this.foldedInSearch.clear();
  }

  // Escape in the search field: clear it, or leave it when it is empty.
  searchKey(key, cx) {
    if (key !== "escape") return false;
    if (this.found) { this.found = null; this.cursor = null; cx.notify(); return true; }
    if (this.query.value()) { this.clearSearch(); this.searched(cx); } else this.query.blur();
    return true;
  }

  // A key in the open Group by menu: ↑/↓ move, Enter chooses (Escape is the popover's). True when taken.
  menuKey(key, views, cx) {
    if (!this.menu) return false;
    const at = Math.max(0, views.findIndex(v => v.id === this.menu.at)), n = views.length;
    if (key === "down") this.menu.at = views[(at + 1) % n].id;
    else if (key === "up") this.menu.at = views[(at + n - 1) % n].id;
    else if (key === "enter") this.setView(views[at].id, cx);
    else return false;
    cx.notify();
    return true;
  }

  searchField(t) {
    return h_flex().id("issues-search").flex_1().min_w(0).h(24).px(7).gap(5).items_center().rounded(6).border_1()
      .border_color(this.querying ? t.accent : t.input).bg(t.background).cursor_text()
      .tooltip(this.tab === "runs" ? "Search workflows, branches and events"
        : this.tab === "pulls" ? "Search titles, numbers, labels and branches (#12 for a number, @name for an author)"
        : "Search titles, numbers, labels and assignees (#12 for a number, @name for an assignee)")
      .on_click(() => this.query.focus())
      .on_key_down((e, cx) => { if (this.searchKey(e.key, cx)) cx.stop_propagation(); })
      .child(svg("mods/workspace-chrome/search.svg").flex_none().size(11).text_color(t.dim))
      .child(div().flex_1().min_w(0).child(Input.new(this.query).w_full().text_size(11.5).text_color(t.foreground)))
      .when(Boolean(this.query.value()), el => el.child(div().id("issues-search-clear").flex_none().size(16).flex().items_center().justify_center()
        .rounded(4).cursor_pointer().hover(s => s.bg(t.hover)).tooltip("Clear the search")
        .on_click((_e, cx) => { cx.stop_propagation(); this.clearSearch(); this.searched(cx); this.query.focus(); })
        .child(svg("mods/workspace-chrome/x.svg").size(10).text_color(t.muted))));
  }

  // The CI board, filtered by the search, as groups like the other tabs': `issues` holds the board's rows,
  // each with `number` set to its key (workflow and branch), which the cursor and the unfolded set go by.
  runGroups(text = this.query.value()) {
    const groups = [];
    for (const g of runBoard(this.runs)) {
      const rows = searchRuns(g.rows, text);
      if (rows.length) groups.push({ id: g.id, title: RUN_TITLES[g.id], issues: rows.map(r => ({ ...r, number: r.key })) });
    }
    return groups;
  }

  // What the list shows, top to bottom: { g } for a group's header and { g, i } for an issue. Their
  // places are the list's children, so an index here is one to scroll to.
  // On the PRs tab, `foundPulls` is the render's own search, so it runs once a draw.
  rows(foundPulls) {
    const out = [];
    if (this.found) {
      if (this.found.items.length) { const g = { id: "github", title: "GitHub", issues: this.found.items }; out.push({ g }, ...g.issues.map(i => ({ g, i }))); }
      return out;
    }
    const groups = this.tab === "runs" ? this.runGroups() : this.tab === "pulls" ? pullGroups(foundPulls ?? searchPulls(this.pulls, this.query.value())) : grouped(this.shownView, search(this.listed(), this.query.value()));
    for (const g of groups) {
      out.push({ g });
      if (!this.isFolded(g.id)) for (const i of g.issues) out.push({ g, i });
    }
    // The way to ask GitHub, a row of its own at the end of the filtered list (not on CI).
    if (this.tab !== "runs" && this.query.value().trim()) out.push({ g: { id: "github-search", title: "", issues: [] }, gh: true });
    return out;
  }

  // The views the Group by menu offers for these issues. Area only for a repository whose issues have
  // areas, Milestone only when an issue has one.
  viewsOf(issues) {
    return VIEWS.filter(v => v.id === "area" ? issues.some(i => i.areas.length) : v.id === "milestone" ? issues.some(i => i.milestone) : true);
  }

  // The view shown: the chosen one if those offer it, else the starting one.
  viewOf(views) {
    return views.some(v => v.id === this.view) ? this.view : this.start ?? "priority";
  }

  // A group's fold, as it is saved: `view:group` for issues, `pulls:group` for the PRs, `runs:group` for CI.
  foldKey(group) {
    return `${this.tab === "pulls" || this.tab === "runs" ? this.tab : this.shownView}:${group}`;
  }

  // A row in its frame. The frame of the row the keys act on holds the keyboard, and has a border only
  // while it does (the app draws that by itself: the panel isn't drawn again when the keyboard leaves).
  // The frame, not the row: Enter and Space on the element that holds the keyboard also count as a
  // click on it, which folded again what the key had just unfolded.
  framed(id, row, active, t) {
    const frame = div().id(`row-${id}`).flex_none().rounded(7).border_1().border_color("#00000000").child(row);
    return active ? frame.track_focus(this.handle).focus(s => s.border_color(t.accent)) : frame;
  }

  // A click on a row: the keys go on from it.
  clicked(g, i) {
    this.cursor = { group: g.id, number: i?.number ?? null };
    this.handle.focus();
  }

  // Where the keyboard is among the rows: its own row, else the same issue in another group (after
  // another view was chosen), else its group's header, else the first row.
  at(rows) {
    const c = this.cursor;
    if (!c) return 0;
    const own = rows.findIndex(r => r.g.id === c.group && (r.i?.number ?? null) === c.number);
    if (own >= 0) return own;
    const same = c.number === null ? -1 : rows.findIndex(r => r.i?.number === c.number);
    return Math.max(0, same >= 0 ? same : rows.findIndex(r => r.g.id === c.group));
  }

  moveTo(rows, index) {
    const r = rows[index];
    if (!r) return;
    this.cursor = { group: r.g.id, number: r.i?.number ?? null };
    this.scroll.scroll_to_item(index);
  }

  // Ask GitHub for the search text, among the issues or the pull requests (by hand only). The answer
  // replaces the list if it is the latest search and the repository, machine, tab and state are unchanged.
  searchGitHubFor(cx) {
    const text = this.query.value().trim();
    if (!text || this.tab === "runs" || !this.repo || !this.shown()) return;
    const { repo, root, on, tab } = this, kind = this.itemKind(), state = tab === "pulls" ? "open" : this.state;
    const turn = ++this.searchTurn, before = this.found;
    const fielded = kind === "issue" && STATES.some(s => this.kept(repo, on, s)?.issues.some(i => i.priorityFrom === "field"));
    // The previous results stay until the new ones come.
    this.found = { text, kind, state, repo, on, tab, turn, items: before?.items ?? [], total: before?.total ?? 0, error: null, loading: true };
    this.cursor = null; this.scroll.scroll_to_item(0);
    cx.notify();
    cx.spawn(async cx => {
      let read = null, error = null;
      try { read = await searchGitHub(repo, root, on, text, { kind, state, fielded }); } catch (e) { error = String(e?.message ?? e); }
      const f = this.found;
      if (f?.turn === turn && this.repo === repo && this.on === on && this.tab === tab && (tab === "pulls" || this.state === state)) {
        this.found = { ...f, items: read?.items ?? [], total: read?.total ?? 0, error, loading: false };
      }
      cx.notify();
    });
  }

  // From the search field to the list: its first issue.
  toList(cx) {
    const rows = this.rows();
    this.handle.focus();
    this.moveTo(rows, rows.findIndex(r => r.i));
    cx.notify();
  }

  // Give the keyboard back to the pane it came from.
  leave() {
    const f = focused();
    if (f?.pane) {
      run("pane.focus", { pane: f.pane });
      if (panes().some(p => p.pane === f.pane && p.mod === "file-editor")) run("file-editor.focus");
    } else if (f?.terminal) run("pane.focus", { terminal: f.terminal });
  }

  // A key for the list. Only while the panel itself has the keyboard: a text field or the Group by
  // menu in it keeps its own keys, and one with ⌘, Ctrl or Alt is a shortcut of the app.
  listKey(e, cx) {
    const m = e.modifiers ?? {};
    if (!this.handle.is_focused() || m.platform || m.control || m.alt) return;
    const key = HANGUL[e.key] ?? e.key, rows = this.rows(), at = this.at(rows), { g, i, gh } = rows[at] ?? {};
    const folded = g && this.isFolded(g.id), open = i && this.expanded.has(i.number);
    const moving = ["up", "down", "left", "right", "home", "end"].includes(key);
    if (e.is_held && !moving) return cx.stop_propagation();   // once a press: no row of browser tabs
    if (key === "escape") this.leave();
    else if (key === "/") this.query.focus();
    else if (key === "g") { if (this.tab !== "issues") return; this.openMenu(cx); }
    else if (key === "m" && this.tab === "issues" && this.hasMilestones()) this.openMilestoneMenu(cx, true);
    else if (key === "r") this.refresh(cx, true);
    else if (!g) return;
    else if (key === "up" && at === 0) this.query.focus();
    else if (key === "up") this.moveTo(rows, at - 1);
    else if (key === "down") this.moveTo(rows, Math.min(rows.length - 1, this.cursor ? at + 1 : at));
    else if (key === "home") this.moveTo(rows, 0);
    else if (key === "end") this.moveTo(rows, rows.length - 1);
    else if (gh && (key === "enter" || key === "space")) this.searchGitHubFor(cx);
    else if (!gh && (key === "enter" || key === "space" || (key === "right" && (i ? !open : folded)) || (key === "left" && (i ? open : !folded)))) {
      this.moveTo(rows, at);
      if (i) this.expand(i.number, cx); else this.toggle(g.id, cx);
    } else if (key === "left" && i) this.moveTo(rows, rows.findIndex(r => r.g === g));
    else if (key === "c" && i && this.tab !== "runs") this.copyForAgent(i, cx);
    else if (key === "o" && i) this.open(this.tab === "runs" ? i.last.url : i.url, cx);
    else if (!moving) return;
    cx.stop_propagation();
    cx.notify();
  }

  // Open the Group by menu from the keyboard, which goes back to the list once it closes.
  openMenu(cx) {
    this.menu = { at: this.shownView, back: true };
    cx.timer.after(40, () => { if (this.menu) this.menuFocus.focus(); });
    cx.notify();
  }

  closeMenu(cx) {
    const back = this.menu?.back;
    this.menu = null;
    if (back) cx.timer.after(40, () => { if (!this.menu) this.handle.focus(); });
    cx.notify();
  }

  // "Group by <view>", and the menu of views it opens.
  groupBy(views, view, t) {
    const button = h_flex().id("group-by").flex_none().h(24).px(8).gap(5).items_center().rounded(6).text_size(11.5).cursor_pointer()
      .role("button").accessibility_label(`Group by ${views.find(v => v.id === view).label}`)
      .bg(this.menu ? t.selected : t.raised).hover(s => s.bg(t.hover))
      .child(div().text_color(t.muted).child("Group by"))
      .child(div().font_medium().child(views.find(v => v.id === view).label))
      .child(svg("mods/workspace-chrome/chevron-down.svg").size(11).text_color(t.dim));
    const list = v_flex().id("group-by-menu").role("menu").track_focus(this.menuFocus).w(150).mt(4).p(4).rounded(8)
      .bg(t.popover).border_1().border_color(t.border).shadow_lg().text_color(t.foreground).text_size(12)
      .on_key_down((e, cx) => { if (this.menuKey(e.key, views, cx)) cx.stop_propagation(); })
      .children(views.map(v => h_flex().id(`view-${v.id}`).role("menu_item").h(26).px(7).gap(7).items_center().rounded(5).cursor_pointer()
        .when(this.menu?.at === v.id, el => el.bg(t.selected))
        .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.setView(v.id, cx))
        .child(div().flex_1().child(v.label))
        .when(v.id === view, el => el.child(svg("mods/workspace-chrome/check.svg").size(12).text_color(t.accent)))));
    return Popover.new("group-by-popover").anchor("top_left").open(Boolean(this.menu)).track_focus(this.menuFocus)
      .on_open_change((open, cx) => { if (!open) return this.closeMenu(cx); this.menu = { at: view }; cx.notify(); })
      .trigger(button).content(list);
  }

  // Issues · PRs · CI: the header's three segments.
  tabs(t) {
    return h_flex().flex_none().gap(2).items_center()
      .children(TABS.map(k => div().id(`tab-${k}`).h(22).px(8).flex().items_center().rounded(5).font_medium().cursor_pointer()
        .role("button").accessibility_label(k === "pulls" ? "Show pull requests" : k === "runs" ? "Show workflow runs" : "Show issues")
        .bg(this.tab === k ? t.selected : "#00000000").text_color(this.tab === k ? t.foreground : t.muted)
        .hover(x => x.bg(this.tab === k ? t.selected : t.hover))
        .on_click((_e, cx) => this.setTab(k, cx))
        .child(k === "pulls" ? "PRs" : k === "runs" ? "CI" : "Issues")));
  }

  // Open · Closed · All: three small segments under the header.
  stateRow(t) {
    return h_flex().flex_none().px(10).pb(6).gap(2).items_center()
      .children(STATES.map(s => div().id(`state-${s}`).h(22).px(9).flex().items_center().rounded(5).text_size(11.5).cursor_pointer()
        .role("button").accessibility_label(`Show ${s} issues`)
        .bg(this.state === s ? t.selected : "#00000000").text_color(this.state === s ? t.foreground : t.muted)
        .hover(x => x.bg(this.state === s ? t.selected : t.hover))
        .on_click((_e, cx) => this.setState(s, cx))
        .child(s[0].toUpperCase() + s.slice(1))));
  }

  // The filter is for a repository with milestones: open ones, or ones its issues are in.
  hasMilestones() {
    return this.milestones.length > 0 || this.issues.some(i => i.milestone);
  }

  // "Milestone ▾" and its popover: All, each open milestone, No milestone.
  milestoneFilter(t) {
    const sel = this.milestone, named = sel === null ? "All" : sel === NONE ? "No milestone"
      : this.milestones.find(m => m.number === sel)?.title ?? this.issues.find(i => i.milestone?.number === sel)?.milestone.title ?? `#${sel}`;
    const options = this.milestoneOptions();
    const button = h_flex().id("milestone-filter").flex_none().h(24).px(8).gap(5).items_center().rounded(6).text_size(11.5).cursor_pointer()
      .role("button").accessibility_label(`Milestone ${named}`)
      .bg(this.msMenu ? t.selected : t.raised).hover(s => s.bg(t.hover))
      .child(div().text_color(t.muted).child("Milestone"))
      .when(sel !== null, el => el.child(div().font_medium().max_w(90).truncate().child(named)))
      .child(svg("mods/workspace-chrome/chevron-down.svg").size(11).text_color(t.dim));
    const list = v_flex().id("milestone-menu").role("menu").track_focus(this.msFocus).w(190).mt(4).p(4).rounded(8)
      .bg(t.popover).border_1().border_color(t.border).shadow_lg().text_color(t.foreground).text_size(12)
      .on_key_down((e, cx) => { if (this.milestoneKey(e.key, cx)) cx.stop_propagation(); })
      .children(options.map(o => h_flex().id(`milestone-${o.id}`).role("menu_item").h(26).px(7).gap(7).items_center().rounded(5).cursor_pointer()
        .when(this.msMenu?.at === o.id, el => el.bg(t.selected))
        .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.setMilestone(o.sel, cx))
        .child(div().flex_1().min_w(0).truncate().child(o.label))
        .when(o.sel === sel, el => el.child(svg("mods/workspace-chrome/check.svg").size(12).text_color(t.accent)))));
    return Popover.new("milestone-popover").anchor("top_left").open(Boolean(this.msMenu)).track_focus(this.msFocus)
      .on_open_change((open, cx) => { if (!open) return this.closeMilestoneMenu(cx); this.openMilestoneMenu(cx); })
      .trigger(button).content(list);
  }

  toggle(group, cx) {
    if (this.found) return;   // the GitHub results' header has nothing to fold
    this.setFolded(group, !this.isFolded(group));
    cx.notify();
  }

  expand(number, cx) {
    if (this.expanded.has(number)) this.expanded.delete(number);
    else {
      this.expanded.add(number);
      // Unfolded again after an error: try again.
      const i = this.shownItems().find(x => x.number === number);
      if (i) this.talk(i, cx, true);
    }
    cx.notify();
  }

  // The issues or pull requests on screen, whose numbers the unfolded set goes by (none on the CI tab).
  shownItems() {
    if (this.tab === "runs") return [];
    return this.found?.items ?? (this.tab === "pulls" ? this.pulls : this.issues);
  }

  // A conversation is kept under its repository on its machine, and whether it is an issue's or a pull request's.
  talkKey(i) { return `${source(this.repo, this.on, "talk")}${this.itemKind()}#${i.number}`; }
  // What the cards on screen are: pull requests on the PRs tab, issues anywhere else.
  itemKind() { return this.tab === "pulls" ? "pr" : "issue"; }
  talkFor(i) { return i && this.repo ? this.talks.get(this.talkKey(i)) : undefined; }

  // Read a card's conversation, unless it is read or being read for the card as it is now (its `updated`). An
  // error is read again only when asked (`retry`: unfolded again, Retry). Only while shown, like every read: a
  // card unfolded out of sight is read once the panel shows (talkShown). Its errors stay in the card.
  talk(i, cx, retry = false) {
    if (!this.repo || !this.shown()) return;
    const key = this.talkKey(i), had = this.talks.get(key);
    if (had?.updated === i.updated && (had.loading || !had.error || !retry)) return;
    const turn = ++this.talkTurn, { repo, root, on } = this, kind = this.itemKind(), updated = i.updated;
    this.talks.delete(key);
    this.talks.set(key, { updated, read: had?.read, loading: true, turn });
    while (this.talks.size > KEEP_TALKS) this.talks.delete(this.talks.keys().next().value);
    cx.spawn(async cx => {
      let read = null, error = null;
      try { read = await fetchConversation(repo, root, on, kind, i.number); } catch (e) { error = String(e?.message ?? e); }
      // ↻ or a later read came meanwhile: this one is older than what they bring.
      if (this.talks.get(key)?.turn !== turn) return;
      this.talks.set(key, error ? { updated, error, loading: false, turn } : { updated, read, loading: false, turn });
      cx.notify();
    });
  }

  // The unfolded cards whose conversation isn't read for them as they are now (new, or `updated` moved): read them.
  talkShown(cx) {
    if (!this.shown()) return;
    const items = this.shownItems();
    for (const number of this.expanded) {
      const i = items.find(x => x.number === number);
      if (i) this.talk(i, cx);
    }
  }

  // Read GitHub again now, even if a read is under way (it may have started before the branches moved).
  reread(cx) {
    this.ticket = null; this.loading = false;
    this.refresh(cx);
  }

  // On this computer, whichever machine the repository is on. The app takes only http(s) addresses:
  // a relative link in an issue's body opens nothing.
  open(url, cx) {
    try { cx.open_url(url); } catch (e) { console.log(`issues: couldn't open ${url}: ${e?.message ?? e}`); }
  }

  // Copied to be pasted: the keyboard goes back to the pane.
  copyForAgent(i, cx) {
    const talk = this.talkFor(i), read = talk?.read && !talk.loading && talk.updated === i.updated ? talk.read : null;
    cx.write_to_clipboard(forAgent(this.repo, i, this.itemKind(), read));
    if (this.handle.is_focused()) this.leave();
    const mark = this.copied = { number: i.number };   // its button says so for a moment
    cx.timer.after(1500, cx => { if (this.copied === mark) { this.copied = null; cx.notify(); } });
    cx.notify();
  }

  // Scroll to an issue in this view and light it for a moment; one not in the list opens on GitHub.
  // So does one of another repository, whose number may be some other issue's here. One the search
  // leaves out ends the search.
  jump({ number, url, elsewhere }, cx) {
    if (elsewhere) return this.open(url, cx);
    const view = this.shownView, among = list => list.some(i => i.number === number);
    // GitHub results stay as they are: the issue is among them, or opens on GitHub.
    if (!this.found) {
      if (among(this.listed()) && !among(search(this.listed(), this.query.value()))) this.clearSearch();
      const group = grouped(view, search(this.listed(), this.query.value())).find(g => g.issues.some(i => i.number === number));
      if (!group) return this.open(url, cx);
      const k = `${view}:${group.id}`;
      if (this.folded().has(k)) this.fold(k, false);
    }
    const rows = this.rows(), at = rows.findIndex(r => r.i?.number === number);
    if (at < 0) return this.open(url, cx);
    this.moveTo(rows, at);
    this.flash = number;
    const mark = this.flash;
    cx.timer.after(1800, cx => { if (this.flash === mark) { this.flash = null; cx.notify(); } });
    cx.notify();
  }

  chip(id, text, color, t, { tip, click, strong } = {}) {
    return div().id(id).px(5).h(18).flex().items_center().rounded(4).text_size(10.5)
      .text_color(color ?? t.muted).bg(strong ? (color ?? t.muted) + "22" : t.raised)
      .when(Boolean(tip), el => el.tooltip(tip))
      .when(Boolean(click), el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((e, cx) => { cx.stop_propagation(); click(cx); }))
      .child(text);
  }

  priorityColors(t) {
    return [t.ansi1, t.ansi3, t.ansi4, t.dim];
  }

  row(g, i, t) {
    const PRIORITY = this.priorityColors(t);
    const chips = [], name = d => `${d.elsewhere ?? ""}#${d.number}`;
    for (const d of i.blockedBy) chips.push(this.chip(`by-${i.number}-${name(d)}`, `waits ${name(d)}`, t.blocked, t,
      { strong: true, tip: `Can start once ${name(d)} ${d.title} is done`, click: cx => this.jump(d, cx) }));
    for (const d of i.blocking) chips.push(this.chip(`blk-${i.number}-${name(d)}`, `→ ${name(d)}`, t.accent, t,
      { tip: `Blocks ${name(d)} ${d.title}`, click: cx => this.jump(d, cx) }));
    if (i.parent) chips.push(this.chip(`up-${i.number}`, `parent ${name(i.parent)}`, t.muted, t,
      { tip: i.parent.title, click: cx => this.jump(i.parent, cx) }));
    if (i.sub) chips.push(this.chip(`sub-${i.number}`, `sub ${i.sub.completed}/${i.sub.total}`, i.sub.completed === i.sub.total ? t.done : t.muted, t, { tip: "Sub-issues done/total" }));
    // Labels, priority ones left out (the card shows P0-P3), and the ones the list is grouped by.
    // Area and type labels show without their prefix. A GitHub issue type shows as a plain chip.
    const view = this.shownView;
    if (i.issueType && view !== "type") chips.push(div().h(18).px(5).flex().items_center().rounded(4).border_1().border_color(t.border)
      .text_size(10.5).text_color(t.muted).child(i.issueType));
    for (const l of i.labels) {
      if (isPriority(l.name)) continue;
      const area = areaOf(l.name), type = typeOf(l.name);
      if (view === "area" && area) continue;
      if (view === "type" && type && !i.issueType) continue;
      chips.push(div().h(18).px(5).flex().items_center().rounded(4).text_size(10.5).text_color(t.foreground).bg(l.color + "33")
        .child(area ?? type ?? l.name));
    }
    const shut = i.state === "closed";
    const meta = [shut && i.closed ? `closed ${ago(i.closed)}` : ago(i.updated), i.comments ? `${i.comments} comment${i.comments === 1 ? "" : "s"}` : null, i.assignees.length ? i.assignees.join(", ") : null].filter(Boolean).join(" · ");
    const open = this.expanded.has(i.number);
    return v_flex().id(`issue-${i.number}`).w_full().px(7).py(5).gap(4).rounded(7).cursor_pointer()
      .when(open, el => el.bg(t.raised))
      .when(this.flash === i.number, el => el.bg(t.selected))
      .when(!open, el => el.hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { this.clicked(g, i); this.expand(i.number, cx); })
      .child(h_flex().gap(6).items_start()
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).flex_none().mt(3).size(10).text_color(t.dim))
        .when(i.priority !== null, el => el.child(div().flex_none().mt(1).px(4).rounded(4).text_size(10).font_semibold()
          .text_color(PRIORITY[i.priority]).bg(PRIORITY[i.priority] + "26").child(`P${i.priority}`)
          .when(i.priorityFrom === "field", el => el.tooltip(`Priority: ${i.priorityName} (field)`))))
        .child(div().flex_none().text_color(t.dim).text_size(11.5).mt(1).child(`#${i.number}`))
        .child(div().flex_1().min_w(0).whitespace_normal().text_color(shut || isBlocked(i) ? t.muted : t.foreground).child(i.title)))
      .when(chips.length > 0, el => el.child(h_flex().flex_wrap().gap(4).children(chips)))
      .child(div().text_size(10.5).text_color(t.dim).child(meta))
      .when(open, el => el.child(this.body(i, t)));
  }

  // The unfolded part of a card: what to do with the issue, and its body as Markdown.
  // Clicks in here don't fold the card, so the text can be selected and its links followed.
  // `extra` goes between the buttons and the description (a pull request's checks).
  body(i, t, extra = null) {
    return v_flex().id(`body-${i.number}`).mt(2).pt(8).gap(8).border_t(1).border_color(t.border).cursor_default()
      .on_click((_e, cx) => cx.stop_propagation())
      // Above the body, which can be long: in reach as soon as the card unfolds.
      .child(h_flex().flex_wrap().gap(6)
        .child(this.chip(`copy-${i.number}`, this.copied?.number === i.number ? "Copied" : "Copy for agent", t.accent, t,
          { strong: true, tip: "Copy the title, description and URL, to paste into an agent's prompt (C)", click: cx => this.copyForAgent(i, cx) }))
        .child(this.chip(`gh-${i.number}`, "Open on GitHub ↗", t.accent, t, { strong: true, tip: "Open in the browser (O)", click: cx => this.open(i.url, cx) })))
      .when(Boolean(extra), el => el.child(extra))
      .child(i.body
        ? div().text_size(12).whitespace_normal().child(TextView.markdown(`md-${i.number}`, i.body).selectable(true)
            .on_link_click((url, cx) => this.open(url, cx)))
        : div().text_size(11.5).text_color(t.dim).child("No description."))
      .child(this.conversation(i, t));
  }

  // Below the description: the comments and, on a pull request, the reviews, as one line oldest first.
  conversation(i, t) {
    const talk = this.talkFor(i), read = talk?.read, id = `${this.tab}-${i.number}`;
    if (talk?.error) return v_flex().gap(4).pt(6).border_t(1).border_color(t.border)
      .child(div().text_size(11.5).text_color(t.blocked).whitespace_normal().child(`Couldn't read the conversation: ${talk.error}`))
      .child(h_flex().child(this.chip(`talk-retry-${id}`, "Retry", t.accent, t, { strong: true, click: cx => this.talk(i, cx, true) })));
    if (!read) return div().pt(6).border_t(1).border_color(t.border).text_size(11.5).text_color(t.dim).child("Loading the conversation…");
    const notes = [read.hidden ? `${read.hidden} hidden` : null, read.earlier ? `${read.earlier} earlier` : null].filter(Boolean);
    return v_flex().gap(8).pt(6).border_t(1).border_color(t.border)
      .child(h_flex().gap(6).items_center()
        .child(div().text_size(11).font_semibold().text_color(t.muted).child(`Conversation · ${read.entries.length}`))
        .when(Boolean(talk.loading), el => el.child(svg("mods/workspace-chrome/spinner.svg").size(10).spin(900).text_color(t.dim))))
      .when(notes.length > 0, el => el.child(div().id(`talk-gh-${id}`).text_size(10.5).text_color(t.dim).cursor_pointer().hover(s => s.text_color(t.accent))
        .tooltip("The hidden comments and the earlier conversation are on GitHub").on_click((_e, cx) => this.open(read.url, cx))
        .child(`${notes.join(" · ")} · Open on GitHub ↗`)))
      .when(read.entries.length === 0 && notes.length === 0, el => el.child(div().text_size(11.5).text_color(t.dim).child("No comments yet.")))
      .children(read.entries.map((e, k) => this.said(e, `${id}-${k}`, `${this.talkKey(i)} ${e.url}`, t)))
      .when(Boolean(read.threads), el => el.child(div().id(`talk-code-${id}`).text_size(10.5).text_color(t.accent).cursor_pointer()
        .tooltip("The comments on lines of code are on GitHub").on_click((_e, cx) => this.open(`${i.url}/files`, cx))
        .child(`${read.threads} code thread${read.threads === 1 ? "" : "s"} ↗`)));
  }

  // One comment or review: who, what and when, then its text (a long one folded, `more` its key in this.more).
  // A review with no text is its header alone.
  said(e, id, more, t) {
    const color = t[e.tone] ?? t.muted, review = e.kind === "review";
    const { short, long } = foldText(e.body.trim()), unfolded = this.more.has(more);
    return v_flex().id(`said-${id}`).gap(3).pl(8).border_l(2).border_color(review ? color : t.border)
      .child(h_flex().flex_wrap().gap(4).text_size(10.5).text_color(t.dim)
        .child(div().font_semibold().text_color(t.foreground).child(`@${e.author ?? "ghost"}`))
        .child(div().text_color(review ? color : t.dim).child(e.verb))
        .child(div().child(`· ${ago(e.at)}`))
        .when(e.onCode > 0, el => el.child(div().id(`said-code-${id}`).cursor_pointer().text_color(t.accent).tooltip("Its comments on lines of code, on GitHub")
          .on_click((_e, cx) => this.open(e.url, cx)).child(`· ${e.onCode} on code ↗`))))
      .when(Boolean(short), el => el.child(div().text_size(12).whitespace_normal()
        .child(TextView.markdown(`said-md-${id}`, unfolded ? e.body.trim() : short).selectable(true).on_link_click((url, cx) => this.open(url, cx)))))
      .when(long, el => el.child(h_flex().child(this.chip(`said-more-${id}`, unfolded ? "Show less" : "Show more", t.accent, t,
        { click: cx => { if (this.more.has(more)) this.more.delete(more); else this.more.add(more); cx.notify(); } }))));
  }

  // A "closes #n" chip: scroll to the issue when the Issues tab has it, else open it on GitHub.
  jumpFromPull(d, cx) {
    if (d.elsewhere || !this.kept(this.repo, this.on, this.state)?.issues.some(i => i.number === d.number)) return this.open(d.url, cx);
    this.setTab("issues", cx);
    // The view the Issues tab is going to draw, from its issues, which are on screen now.
    this.shownView = this.viewOf(this.viewsOf(this.issues));
    this.jump(d, cx);
  }

  // A pull request's card: the same frame as an issue's, with its checks, review and what it closes.
  pullRow(g, p, t) {
    const color = { failed: t.blocked, running: t.working, passed: t.done, none: t.dim, skipped: t.dim }[p.checks.state];
    const { state, skipped } = p.checks;
    const chips = [this.chip(`checks-${p.number}`, checksLabel(p.checks), color, t,
      { strong: state !== "none" && state !== "skipped",
        tip: state === "none" ? "No checks on the last commit" : state === "skipped" ? `All ${skipped} check${skipped === 1 ? "" : "s"} skipped` : `${p.checks.passed} passed · ${p.checks.failed} failed · ${p.checks.running} running` })];
    if (p.draft) chips.push(this.chip(`draft-${p.number}`, "Draft", t.muted, t));
    if (p.review === "approved") chips.push(this.chip(`review-${p.number}`, "Approved", t.done, t, { strong: true }));
    if (p.review === "changes") chips.push(this.chip(`review-${p.number}`, "Changes requested", t.blocked, t, { strong: true }));
    for (const d of p.closes) chips.push(this.chip(`closes-${p.number}-${d.elsewhere ?? ""}${d.number}`, `closes ${d.elsewhere ?? ""}#${d.number}`, t.accent, t,
      { tip: d.title, click: cx => this.jumpFromPull(d, cx) }));
    for (const l of p.labels) chips.push(div().h(18).px(5).flex().items_center().rounded(4).text_size(10.5).text_color(t.foreground).bg(l.color + "33").child(l.name));
    const meta = [ago(p.updated), p.author, p.branch].filter(Boolean).join(" · ");
    const open = this.expanded.has(p.number);
    return v_flex().id(`pull-${p.number}`).w_full().px(7).py(5).gap(4).rounded(7).cursor_pointer()
      .when(open, el => el.bg(t.raised))
      .when(this.flash === p.number, el => el.bg(t.selected))
      .when(!open, el => el.hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { this.clicked(g, p); this.expand(p.number, cx); })
      .child(h_flex().gap(6).items_start()
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).flex_none().mt(3).size(10).text_color(t.dim))
        .child(div().flex_none().text_color(t.dim).text_size(11.5).mt(1).child(`#${p.number}`))
        .child(div().flex_1().min_w(0).whitespace_normal().text_color(p.draft ? t.muted : t.foreground).child(p.title)))
      .child(h_flex().flex_wrap().gap(4).children(chips))
      .child(div().text_size(10.5).text_color(t.dim).child(meta))
      .when(open, el => el.child(this.pullBody(p, t)));
  }

  // A workflow's row on the CI board: its last run, and unfolded the earlier ones (a click opens a run).
  runRow(g, r, t) {
    const color = { "✓": t.done, "✗": t.blocked, "●": t.working, "–": t.dim };
    const mark = run => div().flex_none().w(12).text_color(color[runsLabel(run)]).child(runsLabel(run));
    const last = r.last, n = g.issues.indexOf(r), open = this.expanded.has(r.number);
    return v_flex().id(`run-${g.id}-${n}`).w_full().px(7).py(5).gap(4).rounded(7).cursor_pointer()
      .when(open, el => el.bg(t.raised))
      .when(!open, el => el.hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { this.clicked(g, r); this.expand(r.number, cx); })
      .child(h_flex().gap(6).items_start()
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).flex_none().mt(3).size(10).text_color(t.dim))
        .child(mark(last))
        .child(div().flex_1().min_w(0).whitespace_normal().child(last.workflow)))
      .child(div().text_size(10.5).text_color(t.dim).child([last.branch, last.event, ago(last.at)].filter(Boolean).join(" · ")))
      .when(open, el => el.child(v_flex().id(`run-body-${g.id}-${n}`).mt(2).pt(8).gap(8).border_t(1).border_color(t.border).cursor_default()
        .on_click((_e, cx) => cx.stop_propagation())
        .child(h_flex().flex_wrap().gap(6)
          .child(this.chip(`run-gh-${g.id}-${n}`, "Open on GitHub ↗", t.accent, t, { strong: true, tip: "Open the last run in the browser (O)", click: cx => this.open(last.url, cx) })))
        .child(v_flex().gap(2)
          .when(r.history.length === 0, el => el.child(div().text_size(11.5).text_color(t.dim).child("No earlier runs")))
          .children(r.history.map((h, k) => h_flex().id(`run-past-${g.id}-${n}-${k}`).gap(6).items_center().h(20).px(4).rounded(4).text_size(11.5)
            .cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => this.open(h.url, cx))
            .child(mark(h))
            .child(div().flex_1().min_w(0).truncate().child(h.event))
            .child(div().flex_none().text_size(10.5).text_color(t.dim).child(ago(h.at))))))));
  }

  // The unfolded part of a pull request: the card's body, with its checks (a click opens one) above the description.
  pullBody(p, t) {
    const glyph = { failed: ["✗", t.blocked], running: ["●", t.working], passed: ["✓", t.done], skipped: ["–", t.dim] };
    return this.body(p, t, v_flex().gap(2)
      .when(p.checks.runs.length === 0, el => el.child(div().text_size(11.5).text_color(t.dim).child("No checks")))
      .children(p.checks.runs.map((r, k) => h_flex().id(`check-${p.number}-${k}`).gap(6).items_center().h(20).px(4).rounded(4).text_size(11.5)
        .when(Boolean(r.url), el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => this.open(r.url, cx)))
        .child(div().flex_none().w(12).text_color(glyph[r.result][1]).child(glyph[r.result][0]))
        .child(div().flex_1().min_w(0).truncate().child(r.name))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(r.result))))
      .when(p.checks.runs.length >= 100, el => el.child(div().text_size(10.5).text_color(t.dim).child("First 100 checks listed"))));
  }

  render(cx) {
    // Shown again, or a new folder while shown: read it after this render. `cx.notify()` throws
    // during render, and a task's body runs at once up to its first await, so it waits a tick
    // first (calling refresh here directly left the panel stuck on "Loading issues…" until ↻).
    const here = JSON.stringify(this.where()), shown = !checking() && this.shown();
    if (shown && (!this.wasShown || here !== this.key) && here !== this.queued) {
      this.queued = here;
      cx.spawn(async cx => { await cx.sleep(0); this.queued = null; this.due(cx); });
    }
    this.wasShown = shown;
    // The scrollbar comes with the second draw. After a reload of the mod the window still knows the
    // bar but the scroll handle is new, with no size before its first layout: the app then warns that
    // the bar drives nothing.
    const bar = this.drawn;
    if (!bar && !checking()) { this.drawn = true; cx.spawn(async cx => { await cx.sleep(0); cx.notify(); }); }
    const t = theme(), bare = props()?.bare === true || (!this.pin && inSheet(layout()) === true);
    if (!enabled()) return v_flex().id("issues").size_full().p(14).gap(8).text_size(12.5).text_color(t.dim)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child("Issues is turned off.")
      .child(h_flex().child(this.chip("issues-settings", "Open Features", t.accent, t,
        { strong: true, click: () => openOverlay({ mod: "powertools-settings", kind: "dialog", width: 880, props: { section: "features" } }) })));
    const issues = this.issues, pulling = this.tab === "pulls", pulls = this.pulls, ci = this.tab === "runs", runs = this.runs;
    // Area only for a repository whose open issues have areas; its view falls back to the starting one.
    // Milestone only when an issue has one.
    const views = this.viewsOf(issues);
    const view = this.shownView = this.viewOf(views);
    const listed = this.listed(), text = this.query.value().trim(), found = search(listed, text);
    const foundPulls = pulling ? searchPulls(pulls, text) : [];
    const rows = this.rows(pulling ? foundPulls : undefined), at = this.at(rows);
    const live = listed.filter(i => i.state !== "closed"), done = listed.length - live.length;
    const blocked = live.filter(isBlocked).length;
    const unranked = live.filter(i => i.priority === null).length;
    // More are open than were read: say so, in a search too. A milestone filter narrows what is listed,
    // so there the cut is said apart.
    const readOpen = issues.filter(i => i.state !== "closed").length, more = this.state !== "closed" && this.openTotal > readOpen;
    const open = more ? (this.milestone === null ? `${readOpen} of ${this.openTotal} open` : `${live.length} open · first ${readOpen} of ${this.openTotal} read`) : `${live.length} open`;
    const counts = this.state === "closed" ? `${done} closed` : this.state === "all" ? `${open} · ${done} closed` : open;
    // The PRs tab's summary and its empty text, each computed once here.
    let pullsSummary = "", pullsEmpty = null;
    if (pulling) {
      const cut = this.pullsTotal > pulls.length, failing = pulls.filter(p => p.checks.state === "failed").length, running = pulls.filter(p => p.checks.state === "running").length;
      const openPulls = cut ? `${pulls.length} of ${this.pullsTotal} open PRs` : `${pulls.length} open PR${pulls.length === 1 ? "" : "s"}`;
      pullsSummary = text ? `${foundPulls.length} of ${pulls.length} ${cut ? `read match (${this.pullsTotal} open)` : "match"}`
        : [openPulls, failing && `${failing} failing`, running && `${running} running`].filter(Boolean).join(" · ");
      pullsEmpty = this.error ? null : this.loading && !pulls.length ? "Loading pull requests…" : !pulls.length && this.repo ? "No open pull requests" : pulls.length && !foundPulls.length ? "No pull requests match" : null;
    }
    // The CI tab's summary and its empty text.
    let runsSummary = "", runsEmpty = null;
    if (ci) {
      const all = runBoard(runs).flatMap(g => g.rows), names = new Set(all.map(r => r.last.workflow)).size, hit = this.runGroups(text).reduce((n, g) => n + g.issues.length, 0);
      const failing = all.filter(r => runGroup(r.last) === "failing").length, going = all.filter(r => runGroup(r.last) === "running").length;
      const cut = this.runsTotal > runs.length ? `last ${runs.length} of ${this.runsTotal} runs` : null;
      runsSummary = text ? `${hit} of ${all.length} match` : [`${names} workflow${names === 1 ? "" : "s"}`, failing && `${failing} failing`, going && `${going} running`, cut].filter(Boolean).join(" · ");
      runsEmpty = this.error ? null : this.loading && !runs.length ? "Loading workflow runs…" : !runs.length && this.repo ? "No workflow runs" : runs.length && !hit ? "No workflows match" : null;
    }
    const summary = ci ? runsSummary : pulling ? pullsSummary : text ? `${found.length} of ${listed.length} ${more ? `read match (${this.openTotal} open)` : this.state === "open" ? "open match" : "match"}` : [counts, blocked && `${blocked} blocked`, unranked && `${unranked} no priority`].filter(Boolean).join(" · ");

    const items = [];
    for (const [k, { g, i, gh }] of rows.entries()) {
      if (gh) { items.push(this.framed(g.id, h_flex().id("issues-search-github").w_full().h(28).px(7).gap(6).items_center().rounded(6).cursor_pointer()
        .hover(s => s.bg(t.hover)).on_click((_e, cx) => { this.clicked(g); this.searchGitHubFor(cx); })
        .child(svg("mods/workspace-chrome/search.svg").flex_none().size(11).text_color(t.accent))
        .child(div().flex_1().min_w(0).truncate().text_color(t.accent).child(`Search GitHub for “${text}”`)), k === at, t).mt(items.length ? 6 : 0)); continue; }
      if (i) { items.push(this.framed(`${g.id}-${i.number}`, ci ? this.runRow(g, i, t) : pulling ? this.pullRow(g, i, t) : this.row(g, i, t), k === at, t)); continue; }
      const closed = this.isFolded(g.id);
      items.push(this.framed(g.id, h_flex().id(`group-${g.id}`).w_full().h(24).px(5).gap(6).items_center().rounded(6).cursor_pointer()
        .hover(s => s.bg(t.hover)).on_click((_e, cx) => { this.clicked(g); this.toggle(g.id, cx); })
        .child(svg(`mods/workspace-chrome/chevron-${closed ? "right" : "down"}.svg`).size(12).text_color(t.dim))
        .child(div().font_medium().text_size(12).child(g.title))
        .child(div().text_size(11).text_color(t.dim).child(String(g.issues.length))), k === at, t).mt(items.length ? 6 : 0));
    }

    const f = this.found;
    const foundLine = f ? (f.loading ? "Searching GitHub…" : f.error ? `GitHub: ${f.text} · ${f.error}` : `GitHub: ${f.text} · ${f.total}${f.total > 50 ? " (first 50)" : ""}`) : null;
    const empty = f ? null : ci ? runsEmpty : pulling ? pullsEmpty : this.error ? null : this.loading && !issues.length ? "Loading issues…" : !listed.length && this.repo ? (this.state === "closed" ? "No closed issues" : this.state === "all" ? "No issues" : "No open issues") : listed.length && !found.length ? "No issues match" : null;

    return v_flex().id("issues").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(12.5)
      .on_key_down((e, cx) => this.listKey(e, cx))
      .when(!rows.length, el => el.track_focus(this.handle))
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      // Header: the repository and a refresh button.
      .child(h_flex().h(32).flex_none().px(14).gap(8).items_center()
        .child(this.tabs(t))
        .when(Boolean(this.repo), el => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(this.repo)))
        .when(!this.repo, el => el.child(div().flex_1()))
        .child(div().id("issues-refresh").size(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip(this.fetched ? `Refresh (last: ${ago(this.fetched)})` : "Refresh")
          .on_click((_e, cx) => this.refresh(cx, true))
          .child(this.loading ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900) : div().text_size(14).child("↻"))))
      // How the list is grouped, the search, and what is in it.
      .when(!pulling && !ci, el => el.child(this.stateRow(t)))
      .child(h_flex().flex_none().px(10).pb(6).gap(6).items_center()
        .when(!pulling && !ci, el => el.child(this.groupBy(views, view, t)))
        .when(!pulling && !ci && this.hasMilestones(), el => el.child(this.milestoneFilter(t)))
        .child(this.searchField(t)))
      .when(!f && (ci ? runs.length > 0 : pulling ? pulls.length > 0 : issues.length > 0), el => el.child(div().flex_none().px(14).pb(6).truncate().text_size(11).text_color(t.dim).child(summary)))
      .when(Boolean(f), el => el.child(h_flex().flex_none().px(14).pb(6).gap(6).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(f.error ? t.ansi1 : t.dim).child(foundLine))
        .child(div().id("issues-found-close").flex_none().size(16).flex().items_center().justify_center().rounded(4).cursor_pointer()
          .hover(s => s.bg(t.hover)).tooltip("Close the GitHub results")
          .on_click((_e, cx) => { this.found = null; this.cursor = null; cx.notify(); })
          .child(svg("mods/workspace-chrome/x.svg").size(10).text_color(t.muted)))))
      .when(Boolean(this.error), el => el.child(div().flex_none().mx(10).mb(6).p(8).rounded(6).bg(t.ansi1 + "18").text_size(11).text_color(t.ansi1).whitespace_normal().child(this.error)))
      .child(div().flex_1().min_h(0).relative().border_t(1).border_color(t.border)
        .child(v_flex().id("issues-list").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll).p(6).gap(2)
          .children(items)
          .when(Boolean(empty), el => el.child(div().p(8).text_color(t.dim).child(empty))))
        .when(bar, el => el.child(Scrollbar.vertical("issues-list").absolute().inset_0())));
  }
}
