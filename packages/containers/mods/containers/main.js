// The Containers panel: every Docker container of the shown space's machine, also those Compose
// knows nothing of, in groups: the open project's stack, the other stacks, loose containers and
// Testcontainers'. A click on one unfolds what it is and what can be done with it.
//
//   due()      on a timer: reads the containers again, only while the panel is on screen
//   read()     one `docker ps` on the machine (data.js), kept per machine
//   change()   Start, Stop, Restart and Remove, one at a time for a container
//   terminal() Logs and Shell, each in a tab of its own
//   listKey()  the keys of the list, while the panel has the keyboard
//
// A container is known by its id everywhere: rows move while tests start and stop others, and a
// name is given again. The right-click menu and the question before Remove are this mod again, as a
// popup and a dialog (menu.js), and leave a request here (`act`).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, ScrollHandle, InputState } from "gpui-base";
import { spaces, panes, focused, exec, hc, theme, props, window, layout, layoutOptions, shared, nextCommand, openOverlay, run, checking, notify } from "herdr";
import { LIST, parse, grouped, matching, imageLabel, isStopped, health, lifecycle, logsTab, shellTab, openArgs, explain, address } from "./data.js";
import { Menu, Confirm, token, waiting, take, actions } from "./menu.js";
import { project } from "./alias.js";
import * as C from "./controls.js";

const MOD = "containers";
const EVERY = 5000;
const READ_FOR = 15000;        // milliseconds a read may take
const CHANGE_FOR = 180000;     // and an action: a container has its own time to stop, often 10 s
const TAB_FOR = 5000;          // and a new tab, until Herdr has made it
const KEEP_FOLDS = 100;        // groups whose fold is remembered
const CAPTION = 46;            // width of "Status" and "Ports" in a card, so that what follows them lines up
const TITLE = { stack: "Stack", loose: "Containers", testcontainers: "Testcontainers" };
const DOING = { start: "starting", stop: "stopping", restart: "restarting", remove: "removing" };
// When a menu that the keyboard opened last went without giving the keyboard back, and how long
// after it one `focus` from Herdr is not answered (takeKeys()). For every copy of this mod: the menu
// is another copy than the panel, and copies share what a module holds.
let passedAt = 0;
const PASS_FOR = 500;

// The switch in Power Tools Settings: on unless it is turned off. Off, the panel runs nothing.
const enabled = () => (shared("powertools.features") ?? layoutOptions())?.containers !== false;
const hidden = () => shared("names.hidden") === true;
const shownAs = (name) => (hidden() ? project(name) : name);
const key = (on, id) => `${on ?? ""}/${id}`;

// The folder and machine of the focused terminal. A mod pane (the editor, a diff) is in no folder:
// the one the tab's terminal had last stays, else a terminal's of that tab or space.
const held = new Map();
function location() {
  const space = spaces().find((s) => s.active), f = focused(), all = panes();
  const pane = f?.pane ? all.find((p) => p.pane === f.pane) : null;
  if (pane?.mod && held.has(pane.tab)) return held.get(pane.tab);
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const at = { cwd: pane?.cwd || f?.cwd || terminalFolder(all, space, pane?.tab ?? f?.tab) || space?.folder || null, on };
  if (pane && !pane.mod) held.set(pane.tab, at);
  return at;
}

function terminalFolder(all, space, tab) {
  const open = all.filter((p) => p.terminal && p.cwd), tabs = new Set((space?.tabs ?? []).map((t) => t.id));
  return (open.find((p) => p.tab === tab) ?? open.find((p) => tabs.has(p.tab)))?.cwd ?? null;
}

// Is a block showing this mod on screen: nothing hidden around it, and every stack around it on its
// child? Null when the layout has no block of this mod, so it was opened some other way (a pane).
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

export default class Containers extends View {
  init(_props, cx) {
    // Opened by itself: a container's menu, or the question before Remove. It reads nothing.
    const p = props();
    if (p?.menu || p?.remove) { this.other = p.menu ? new Menu() : new Confirm(); this.other.init(cx); this.refocus = p.refocus === true; return; }
    // This panel's name for what its menu asks of it (`act`).
    this.panelId = token();
    // Machine → { list, error, text, turn }: what its last read said. `text` is the answer as it
    // came, to see whether anything changed. Reads are numbered as they begin, so that a slow one
    // never replaces a later one's. `reading`: machine → the read under way.
    this.machines = new Map(); this.turn = 0; this.reading = new Map(); this.asked = false;
    // key() → what is being done with a container, and what the last one that failed said.
    this.busy = new Map(); this.failed = new Map();
    // The tabs being opened, by name, so that a second click does not open another.
    this.opening = new Set();
    this.expanded = new Set();
    // The groups that are not as they start: Testcontainers starts folded, the others unfolded.
    try { this.turned = new Set(JSON.parse(localStorage.getItem("turned") ?? "[]")); } catch { this.turned = new Set(); }
    // The search field. While it has text every group starts unfolded, and the ones folded
    // meanwhile are kept apart from the saved ones.
    this.query = InputState.new({ placeholder: "Search" }); this.foldedInSearch = new Set();
    this.query.on("change", (_e, cx) => this.searched(cx));
    this.query.on("submit", (_e, cx) => this.toList(cx));
    // The keyboard: the panel's own handle, and the row the keys act on ({ group, id }, id null for
    // a group's header). That row tracks the handle, and keys go up from it to the panel.
    this.handle = cx.focus_handle(); this.cursor = null;
    this.scroll = ScrollHandle.new(); this.drawn = false; this.wasOn = undefined;
    if (checking()) return;
    this.due(cx);
    cx.timer.every(EVERY, (cx) => this.due(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "refresh") this.refresh(cx);
        if (command === "focus") this.takeKeys(cx);
      }
    });
  }

  // A menu goes. One that the keyboard opened gives it back to the list, but not after a click beside
  // it, when the keyboard is for what was clicked, or after a choice the panel does, which says where
  // it goes (`back`, menu.js, and `act`).
  async close() {
    if (!this.refocus) return;
    if (!this.other.back) { passedAt = Date.now(); return; }
    passedAt = 0;
    // With the panel off the screen no copy hears the command, and Herdr shows an error.
    if (shownInLayout(layout())) run(`${MOD}.focus`);
  }

  // The command `focus`. Herdr sends it too: when `pane.go` comes to the panel, and from then on each
  // time a popup or a dialog closes. The one it sends as a menu goes that did not give the keyboard
  // back is not answered: it could come after a field or a dialog took the keyboard.
  takeKeys(cx) {
    const passed = Date.now() - passedAt < PASS_FOR;
    passedAt = 0;
    if (passed) return;
    this.handle.focus();
    cx.notify();
  }

  // ---- What Docker says ----

  // Turned on, on screen, and Herdr the active app: otherwise the panel runs nothing.
  shown() {
    return enabled() && window()?.visible !== false && window()?.active !== false && shownInLayout(layout()) !== false;
  }

  due(cx) {
    this.wasShown = this.shown();
    if (this.wasShown) this.read(location().on, cx);
  }

  refresh(cx) {
    if (!enabled()) return;
    this.asked = true;   // the button turns: a read of the timer is too quick to show
    this.read(location().on, cx, true);
    cx.notify();
  }

  // `again`: also while a read is under way, which began before what happened since. The view is
  // drawn again only for something new: each draw is one of the whole window.
  read(on, cx, again = false) {
    if (this.reading.has(on) && !again) return;
    const turn = ++this.turn;
    this.reading.set(on, turn);
    cx.spawn(async (cx) => {
      let text = null, error = null;
      try {
        const r = await exec("docker", LIST, { on, timeout: READ_FOR });
        if (r.code === 0) text = r.stdout; else error = explain(r.stderr || r.stdout);
      } catch (e) {
        error = explain(e?.message ?? e);
      }
      const last = this.reading.get(on) === turn, had = this.machines.get(on), asked = this.asked;
      if (last) { this.reading.delete(on); this.asked = false; }
      if (turn < (had?.turn ?? 0)) return;
      // A read that failed keeps the list there was, under what went wrong.
      const list = text === null ? had?.list ?? null : parse(text), now = JSON.stringify(list);
      this.machines.set(on, { list, error, turn, now });
      if (text !== null) this.forget(on, new Set(list.map((c) => c.id)));
      if (asked || !had || had.error !== error || had.now !== now) cx.notify();
    });
  }

  // Marks of containers that are gone.
  forget(on, ids) {
    const mine = key(on, "");
    for (const k of this.failed.keys()) if (k.startsWith(mine) && !ids.has(k.slice(mine.length))) this.failed.delete(k);
    if (on === this.on) for (const id of this.expanded) if (!ids.has(id)) this.expanded.delete(id);
  }

  // ---- What is done with a container ----

  // Start, Stop, Restart or Remove. A second one waits for nobody: it is not begun.
  change(c, op, cx) {
    const on = this.on, k = key(on, c.id);
    if (this.busy.has(k)) return;
    this.busy.set(k, op); this.failed.delete(k);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("docker", lifecycle(op, c.id), { on, timeout: CHANGE_FOR });
        if (r.code !== 0) this.failed.set(k, explain(r.stderr || r.stdout));
      } catch (e) {
        this.failed.set(k, explain(e?.message ?? e));
      }
      this.busy.delete(k);
      this.read(on, cx, true);
      cx.notify();
    });
  }

  // Ask before Remove, which cannot be undone.
  ask(c, refocus = false) {
    const origin = c.testcontainers ? "It is a container of Testcontainers." : c.stack ? `It is a container of the stack ${shownAs(c.stack)}.` : `It is in no stack, and runs ${shownAs(c.image)}.`;
    openOverlay({ mod: MOD, kind: "dialog", width: 420, height: 180, props: { remove: { panel: this.panelId, on: this.on, id: c.id, label: shownAs(c.name), origin }, refocus } });
  }

  // Logs or Shell, in a tab of the shown space. A tab there with that name is shown instead. The
  // terminal is in the folder that has the focus, so that the panel stays with its project.
  terminal(c, op, cx) {
    const space = spaces().find((s) => s.active);
    if (!space || (space.machine ?? null) !== this.on) return notify({ title: "Containers", body: "Show a space on the container's machine, then try again.", level: "warning" });
    const windows = !this.on && window()?.platform === "windows", tab = (op === "logs" ? logsTab : shellTab)(c.name, windows);
    const there = space.tabs.find((x) => x.name === tab.name);
    if (there) return run("tab.select", { id: there.id });
    if (this.opening.has(tab.name)) return;
    this.opening.add(tab.name);
    const { cwd } = location(), on = this.on, id = `tb${token()}${token()}`, full = on ? `${on}/${id}` : id;
    cx.spawn(async (cx) => {
      try {
        const r = await hc(openArgs(tab, { space: space.id, tab: id, on, cwd }));
        if (r.code !== 0) throw new Error(r.stderr || r.stdout);
        const made = () => spaces().some((s) => s.tabs.some((x) => x.id === full));
        for (const until = Date.now() + TAB_FOR; !made();) {
          if (Date.now() > until) throw new Error("Herdr made no tab for the terminal.");
          await cx.sleep(50);
        }
        run("tab.rename", { id: full, name: tab.name });
        run("tab.select", { id: full });
      } catch (e) {
        notify({ title: "Containers", body: `Couldn't open the terminal: ${String(e?.message ?? e).trim()}`, level: "error" });
      } finally {
        this.opening.delete(tab.name);
      }
    });
  }

  do(c, op, cx, refocus = false) {
    if (op === "logs" || op === "shell") this.terminal(c, op, cx);
    else if (op === "remove") this.ask(c, refocus);
    else this.change(c, op, cx);
  }

  // Do what the menu or the question asked for, if the container is still there and still in a state
  // for it: both stay open while the list goes on.
  act(q, cx) {
    // The keyboard opened it: the list has the keyboard, until what was chosen gives it to a tab or a dialog.
    if (q.refocus) this.handle.focus();
    const c = q.on === this.on ? this.list().find((x) => x.id === q.id) : null, op = q.op === "removed" ? "remove" : q.op;
    if (!c) return notify({ title: "Containers", body: "That container is gone.", level: "info" });
    if (!actions(c).some(([can]) => can === op)) return notify({ title: "Containers", body: op === "remove" ? "That container runs again. Stop it first." : "That container changed meanwhile. Nothing was done.", level: "warning" });
    if (q.op === "removed") this.change(c, "remove", cx); else this.do(c, op, cx, q.refocus);
  }

  menu(g, c, refocus = false) {
    this.cursor = { group: g.id, id: c.id };
    // A popup is as tall as its rows: `height` is only the most.
    openOverlay({ mod: MOD, kind: "popup", width: 236, height: 460, props: { menu: {
      panel: this.panelId, on: this.on, id: c.id, name: c.name, label: shownAs(c.name), state: c.state, ports: this.addresses(c).map(address),
    }, refocus } });
  }

  // The ports a browser here can open: another machine's are not on this one's localhost.
  addresses(c) { return this.on ? [] : c.ports.filter(address); }

  // ---- The list ----

  list() { return this.machines.get(this.on)?.list ?? []; }

  isFolded(group) {
    if (this.query.value().trim()) return this.foldedInSearch.has(group);
    return this.turned.has(group) !== (group === "testcontainers");
  }

  toggle(group, cx) {
    const set = this.query.value().trim() ? this.foldedInSearch : this.turned;
    if (!set.delete(group)) set.add(group);
    if (set === this.turned) {
      for (const old of [...set].slice(0, -KEEP_FOLDS)) set.delete(old);
      try { localStorage.setItem("turned", JSON.stringify([...set])); } catch (e) { console.log(`containers: couldn't keep the folds: ${e?.message ?? e}`); }
    }
    cx.notify();
  }

  expand(id, cx) {
    if (!this.expanded.delete(id)) this.expanded.add(id);
    cx.notify();
  }

  // The search text changed: start again at the top of the list.
  searched(cx) {
    if (!this.query.value().trim()) this.foldedInSearch.clear();
    this.scroll.scroll_to_item(0);
    cx.notify();
  }

  clearSearch() {
    if (this.query.value()) this.query.set_value("");
    this.foldedInSearch.clear();
  }

  // Escape in the search field: clear it, or leave it when it is empty.
  searchKey(name, cx) {
    if (name !== "escape") return false;
    if (this.query.value()) { this.clearSearch(); this.searched(cx); } else this.query.blur();
    return true;
  }

  // What the list shows, top to bottom: { g } for a group's header and { g, c } for a container.
  // Their places are the list's children, so an index here is one to scroll to.
  rows(cwd = location().cwd) {
    const out = [];
    for (const g of grouped(matching(this.list(), this.query.value()), cwd)) {
      out.push({ g });
      if (!this.isFolded(g.id)) for (const c of g.items) out.push({ g, c });
    }
    return out;
  }

  // Where the keyboard is among the rows: its own row, else its group's header, else the first row.
  at(rows) {
    const c = this.cursor;
    if (!c) return 0;
    const own = rows.findIndex((r) => (c.id ? r.c?.id === c.id : r.g.id === c.group && !r.c));
    return Math.max(0, own >= 0 ? own : rows.findIndex((r) => r.g.id === c.group));
  }

  moveTo(rows, index) {
    const r = rows[index];
    if (!r) return;
    this.cursor = { group: r.g.id, id: r.c?.id ?? null };
    this.scroll.scroll_to_item(index);
  }

  // A click on a row: the keys go on from it.
  clicked(g, c) {
    this.cursor = { group: g.id, id: c?.id ?? null };
    this.handle.focus();
  }

  // From the search field to the list: its first container.
  toList(cx) {
    const rows = this.rows();
    this.handle.focus();
    this.moveTo(rows, rows.findIndex((r) => r.c));
    cx.notify();
  }

  // Give the keyboard back to the pane it came from.
  leave() {
    const f = focused();
    if (f?.pane) {
      run("pane.focus", { pane: f.pane });
      if (panes().some((p) => p.pane === f.pane && p.mod === "file-editor")) run("file-editor.focus");
    } else if (f?.terminal) run("pane.focus", { terminal: f.terminal });
  }

  // A key for the list. Only while the panel itself has the keyboard: the search field keeps its own
  // keys, and one with ⌘, Ctrl or Alt is a shortcut of the app. No key stops or removes anything.
  listKey(e, cx) {
    const m = e.modifiers ?? {};
    if (!this.handle.is_focused() || m.platform || m.control || m.alt) return;
    const name = e.key, rows = this.rows(), at = this.at(rows), { g, c } = rows[at] ?? {};
    const folded = g && this.isFolded(g.id), open = c && this.expanded.has(c.id);
    const moving = ["up", "down", "left", "right", "home", "end"].includes(name);
    if (e.is_held && !moving) return cx.stop_propagation();   // once a press: no row of tabs
    if (name === "escape") this.leave();
    else if (name === "/") this.query.focus();
    else if (name === "r") this.refresh(cx);
    else if (!g) return;
    else if (name === "up" && at === 0) this.query.focus();
    else if (name === "up") this.moveTo(rows, at - 1);
    else if (name === "down") this.moveTo(rows, Math.min(rows.length - 1, this.cursor ? at + 1 : at));
    else if (name === "home") this.moveTo(rows, 0);
    else if (name === "end") this.moveTo(rows, rows.length - 1);
    else if (name === "enter" || name === "space" || (name === "right" && (c ? !open : folded)) || (name === "left" && (c ? open : !folded))) {
      this.moveTo(rows, at);
      if (c) this.expand(c.id, cx); else this.toggle(g.id, cx);
    } else if (name === "left" && c) this.moveTo(rows, rows.findIndex((r) => r.g === g));
    else if (name === "l" && c) this.terminal(c, "logs", cx);
    else if (name === "s" && c && c.state === "running") this.terminal(c, "shell", cx);
    else if (name === "c" && c) cx.write_to_clipboard(c.name);
    else if (name === "m" && c) { this.moveTo(rows, at); this.menu(g, c, true); }
    else if (!moving) return;
    cx.stop_propagation();
    cx.notify();
  }

  // ---- Drawing ----

  // A row in its frame. The frame of the row the keys act on holds the keyboard, and has a background
  // only while it does. The frame, not the row: Enter and Space on the element that holds the keyboard
  // also count as a click on it, which folded again what the key had just unfolded. The color of an
  // unfolded card is behind the frame: `t.selected` is see-through, and on the card it can still be seen.
  framed(id, row, active, t, open = false) {
    const frame = div().id(`row-${id}`).flex_none().rounded(7).child(row);
    if (active) frame.track_focus(this.handle).focus((s) => s.bg(t.selected));
    return open ? div().flex_none().rounded(7).bg(t.raised).child(frame) : frame;
  }

  // The state: a full dot runs, a ring does not. Not by its color alone: what is wrong is in words
  // too, at the row's right end, and all of it is in the row's tooltip.
  dot(c, busy, t) {
    if (busy) return svg(C.chrome("spinner")).size(11).flex_none().text_color(t.working).spin(900);
    const well = health(c), off = isStopped(c);
    const color = c.state === "dead" || well === "unhealthy" ? t.ansi1 : off ? t.muted : c.state === "running" && well !== "starting" ? t.ansi2 : t.working;
    const el = div().flex_none().size(8).mx(1.5).rounded_full().border_1().border_color(color);
    return off ? el : el.bg(color);
  }

  // At the right end of a row: what is wrong or under way, else the published ports.
  tail(c, busy, t) {
    const word = busy ? DOING[busy] : health(c) === "unhealthy" ? "unhealthy" : health(c) === "starting" ? "starting" : ["running", "exited"].includes(c.state) ? null : c.state;
    const open = c.ports.filter((p) => p.port !== null).map((p) => p.port), text = word ?? (open.length > 2 ? `${open.slice(0, 2).join(" ")} +${open.length - 2}` : open.join(" "));
    return text ? div().flex_none().text_size(11).text_color(!busy && (word === "unhealthy" || word === "dead") ? t.ansi1 : t.muted).child(text) : null;
  }

  row(g, c, t) {
    const busy = this.busy.get(key(this.on, c.id)), open = this.expanded.has(c.id), failed = this.failed.get(key(this.on, c.id)), tail = this.tail(c, busy, t);
    const line = h_flex().id(`line-${c.id}`).h(26).px(8).gap(7).items_center().rounded(7).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip(`${shownAs(c.name)}: ${c.status || c.state}`)
      .on_click((_e, cx) => { this.clicked(g, c); this.expand(c.id, cx); })
      .child(this.dot(c, busy, t))
      // The name keeps its room: the image is cut first.
      .child(div().flex_none().max_w_3_4().truncate().text_color(isStopped(c) ? t.muted : t.foreground).child(shownAs(c.name)))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(hidden() ? project(c.image) : imageLabel(c.image)));
    if (tail) line.child(tail);
    return v_flex().id(`container-${c.id}`)
      .on_mouse_down("right", (_e, cx) => { this.clicked(g, c); this.menu(g, c); cx.stop_propagation(); cx.notify(); })
      .child(line)
      .when(Boolean(failed), (el) => el.child(C.message(t, hidden() ? "Docker refused. Its answer is hidden with the names." : failed, true).px(8).pt(0).pb(6).whitespace_normal()))
      .when(open, (el) => el.child(this.card(c, busy, t)));
  }

  card(c, busy, t) {
    const line = (label, el) => h_flex().gap(6).items_start().child(div().flex_none().w(CAPTION).text_size(11).text_color(t.dim).child(label)).child(el);
    const words = (text) => div().flex_1().min_w(0).whitespace_normal().text_color(t.muted).child(text);
    const can = new Set(this.addresses(c));
    const port = (p, k) => can.has(p)
      ? C.link(t, `port-${c.id}-${k}`, `${p.port} → ${p.to} ↗`, (cx) => cx.open_url(address(p)), { tip: `Open ${address(p)}`, name: `Open port ${p.port}` })
      : div().flex_none().text_color(t.muted).child(`${p.port === null ? p.to : `${p.port} → ${p.to}`}${p.proto === "tcp" ? "" : `/${p.proto}`}`);
    return v_flex().px(8).pt(2).pb(8).gap(4).text_size(11.5)
      .child(line("Status", words(c.status || c.state)))
      .child(line("Image", words(shownAs(c.image))))
      .when(Boolean(c.stack), (el) => el.child(line("Stack", words([c.stack, c.service].filter(Boolean).map(shownAs).join(" · ")))))
      .when(c.ports.length > 0, (el) => el.child(line("Ports", h_flex().flex_1().min_w(0).gap(8).flex_wrap().children(c.ports.map(port)))))
      .child(line("ID", words(c.id.slice(0, 12))))
      .child(h_flex().pt(4).gap(6).flex_wrap().children(actions(c).map(([op, label]) =>
        C.button(t, `${op}-${c.id}`, label, (cx) => this.do(c, op, cx), { place: "panel", off: Boolean(busy) && op !== "logs" }))));
  }

  heading(g, t) {
    const up = g.items.filter((c) => !isStopped(c)).length;
    return C.heading(t, `group-${g.id}`, TITLE[g.kind], up === g.items.length ? up : `${up} of ${g.items.length}`,
      { title: g.name ? shownAs(g.name) : undefined, open: !this.isFolded(g.id), fold: (cx) => { this.clicked(g); this.toggle(g.id, cx); } });
  }

  render(cx) { return this.other ? this.other.render(cx) : C.tabbed(this, cx, this.handle, () => this.draw(cx)); }

  draw(cx) {
    // The menu left something to do. Taken in a task, after this draw: `cx.notify()` is refused in it.
    if (!checking() && waiting(this.panelId)) cx.spawn(async (cx) => { await cx.sleep(0); const q = take(this.panelId); if (q) this.act(q, cx); cx.notify(); });
    const { cwd, on } = location(), shown = !checking() && this.shown();
    if (on !== this.on) { this.on = on; this.expanded.clear(); this.cursor = null; }
    // Shown again, or another machine: read it now, not when the timer comes. After this draw too.
    if (shown && (!this.wasShown || on !== this.wasOn)) cx.spawn(async (cx) => { await cx.sleep(0); this.due(cx); });
    this.wasShown = shown; this.wasOn = on;
    // The scrollbar comes with the second draw. After a reload of the mod the window still knows the
    // bar but the scroll handle is new, with no size before its first layout: the app then warns that
    // the bar drives nothing.
    const bar = this.drawn;
    if (!bar && !checking()) { this.drawn = true; cx.spawn(async (cx) => { await cx.sleep(0); cx.notify(); }); }
    const t = theme(), bare = props()?.bare === true || inSheet(layout()) === true;
    if (!enabled()) return v_flex().id("containers").size_full().p(14).gap(8)
      .when(!bare, (el) => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(C.message(t, "Containers is turned off.").p(0))
      .child(h_flex().child(C.button(t, "containers-settings", "Open Features…",
        () => openOverlay({ mod: "powertools-settings", kind: "dialog", width: 880, props: { section: "features" } }), { place: "panel" })));

    const state = this.machines.get(on), list = this.list(), rows = this.rows(cwd), at = this.at(rows);
    const up = list.filter((c) => !isStopped(c)).length, text = this.query.value().trim();
    const summary = !list.length ? "" : text ? `${matching(list, text).length} of ${list.length} match` : `${up} running${up < list.length ? ` · ${list.length - up} stopped` : ""}`;
    // Built before the rows: Tab takes the controls in the order they are built.
    const refresh = C.icon(t, "containers-refresh", `mods/${MOD}/refresh.svg`, "Refresh (R)", (cx) => this.refresh(cx), { spin: this.asked });
    const find = div().id("containers-search").flex_1().min_w(0).tooltip("Search names, images, stacks and ports (/)")
      .on_key_down((e, cx) => { if (this.searchKey(e.key, cx)) cx.stop_propagation(); })
      .child(C.filter(t, this.query, { clear: (cx) => { this.clearSearch(); this.searched(cx); this.query.focus(); } }));
    // Tab passes the headings and every row but the one the keyboard is on: the list's keys go to those.
    const items = rows.map(({ g, c }, k) => {
      if (c) return this.framed(c.id, k === at ? this.row(g, c, t) : C.untabbed(() => this.row(g, c, t)), k === at, t, this.expanded.has(c.id));
      const heading = this.framed(g.id, C.untabbed(() => this.heading(g, t)), k === at, t);
      return v_flex().flex_none().when(k > 0, (el) => el.mt(6).pt(6).border_t(1).border_color(t.border)).child(heading);
    });
    // What stands in the place of the list. With containers to show, an error is above them.
    const error = state?.error ?? null, empty = rows.length ? null : list.length ? "No containers match" : error ?? (state ? "No containers" : "Loading containers…");

    return v_flex().id("containers").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(12.5)
      .on_key_down((e, cx) => this.listKey(e, cx))
      .when(!rows.length, (el) => el.track_focus(this.handle))
      .when(!bare, (el) => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(32).flex_none().pl(14).pr(8).gap(6).items_center()
        .child(div().flex_none().font_medium().child("Containers"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(11).text_color(t.muted).child(summary))
        .child(refresh))
      .child(h_flex().flex_none().px(12).pb(6).items_center().child(find))
      .when(Boolean(error) && list.length > 0, (el) => el.child(C.message(t, error, true).flex_none().mx(6).whitespace_normal()))
      .child(div().flex_1().min_h(0).relative().border_t(1).border_color(t.border)
        .child(v_flex().id("containers-list").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll).p(6).gap(1)
          .children(items)
          .when(Boolean(empty), (el) => el.child(C.message(t, empty, empty === error).whitespace_normal())))
        .when(bar, (el) => el.child(Scrollbar.vertical("containers-list").absolute().inset_0())));
  }
}
