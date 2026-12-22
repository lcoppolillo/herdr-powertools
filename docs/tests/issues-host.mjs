// Run the Issues panel under node: its own modules, with stand-ins for Herdr's. Elements accept
// any call and note which were made; the window, folder, layout and programs are the test's
// (`app`). No owner's app state or CLI is read.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const mod = new URL("../../packages/issues/mods/issues/", import.meta.url);
const app = globalThis.issuesApp = {};
export { app };

const element = globalThis.issuesElement = () => {
  const calls = new Set();
  app.drawn?.push(calls);
  const el = new Proxy(function () {}, {
    get: (_t, k) => k === Symbol.toPrimitive ? () => "" : (...a) => {
      calls.add(k);
      if (k === "child" && typeof a[0] === "string") app.texts?.push(a[0]);
      if (k === "tooltip" && typeof a[0] === "string") app.tips?.push(a[0]);
      if (k === "when" && a[0]) a[1](el);
      return el;
    },
    apply: () => element(),
  });
  return el;
};

globalThis.localStorage = { data: new Map(), getItem(k) { return this.data.get(k) ?? null; }, setItem(k, v) { this.data.set(k, v); } };
export const stored = globalThis.localStorage;

const dir = mkdtempSync(join(tmpdir(), "issues-"));
writeFileSync(join(dir, "herdr.mjs"), `
const a = globalThis.issuesApp;
export const run = (...args) => { a.commands.push(args); }, openOverlay = spec => { a.commands.push(["overlay", spec]); };
export const spaces = () => [{ active: true, folder: a.folder, machine: a.machine, tabs: [{ id: "t1" }] }], panes = () => a.panes, focused = () => a.pane;
export const exec = (...args) => a.exec(...args);
export const shared = name => a.shared[name], layoutOptions = () => ({});
export const theme = () => new Proxy({}, { get: () => "#000000" }), props = () => a.props ?? null;
export const window = () => ({ visible: a.visible, active: a.active, platform: "macos" }), layout = () => a.layout;
export const nextCommand = () => new Promise(() => {}), checking = () => false;
`);
writeFileSync(join(dir, "kit.mjs"), `
export class View {}
const e = globalThis.issuesElement, a = globalThis.issuesApp;
export const div = e, svg = e, v_flex = e, h_flex = e, Popover = e(), Scrollbar = { vertical: () => { a.bars++; return e(); } }, TextView = e(), Input = e();
export const ScrollHandle = { new: e };
export const InputState = { new: ({ value = "" } = {}) => ({ value: () => value, set_value(v) { value = v; }, handlers: {}, on(name, f) { this.handlers[name] = f; }, focus() { a.focus = "search"; }, blur() { this.left = true; } }) };
`);
for (const name of ["data.js", "main.js"]) {
  writeFileSync(join(dir, name.replace(".js", ".mjs")), readFileSync(new URL(name, mod), "utf8")
    .replace('from "herdr"', 'from "./herdr.mjs"').replace(/from "gpui-(kit|base)"/g, 'from "./kit.mjs"').replace("./data.js", "./data.mjs"));
}
export const data = await import(pathToFileURL(join(dir, "data.mjs")));
const { default: Issues } = await import(pathToFileURL(join(dir, "main.mjs")));
rmSync(dir, { recursive: true, force: true });

export const settle = async () => { for (let k = 0; k < 6; k++) await new Promise(r => setTimeout(r, 0)); };

// The right panel's part of a layout, in the sheet.
export const tree = ({ hidden = false, active = "issues" } = {}) => ({ type: "row", children: [{ id: "sheet", type: "row", children: [
  { id: "panel", type: "column", hidden, children: [{ id: "panel-body", type: "stack", active, children: [
    { id: "files", type: "block" }, { id: "issues", type: "block", content: { mod: "issues" } }] }] }] }] });

// An issue as GitHub answers it, and one it waits on, blocks or belongs to, in `me/a` unless said otherwise.
export const related = (number, repo = "me/a", state = "OPEN") => ({ number, state, title: `t${number}`, url: `https://github.com/${repo}/issues/${number}`, repository: { nameWithOwner: repo } });
export const node = (number, { title = `t${number}`, names = [], ...more } = {}) => ({ number, title, url: `https://x/${number}`, body: "",
  createdAt: "2026-01-01", updatedAt: `2026-01-0${number}`, comments: { totalCount: 0 }, assignees: { nodes: [] },
  labels: { nodes: names.map(name => ({ name, color: "000000" })) }, blockedBy: { nodes: [] }, blocking: { nodes: [] }, ...more });

// A pull request as GitHub answers it. `checks` is a `rollup()`, or null for a commit with no checks;
// left out, the pull request has no commits at all. `review` is the raw reviewDecision.
export const pull = (number, { title = `t${number}`, names = [], draft = false, review = null, author = "ana", branch = `b${number}`, closes = [], checks, ...more } = {}) => ({ number, title,
  url: `https://x/pull/${number}`, body: "", isDraft: draft, reviewDecision: review, headRefName: branch, updatedAt: `2026-01-${String(number % 28 + 1).padStart(2, "0")}`,
  author: author && { login: author }, milestone: null, labels: { nodes: names.map(name => ({ name, color: "000000" })) }, assignees: { nodes: [] },
  closingIssuesReferences: { nodes: closes }, commits: { nodes: checks === undefined ? [] : [{ commit: { statusCheckRollup: checks } }] }, ...more });

// The checks of a commit: `runs` and `contexts` are counts by state ({ SUCCESS: 12, SKIPPED: 2 }), `nodes` what is listed.
export const rollup = ({ runs = {}, contexts = {}, nodes = [] } = {}) => {
  const counts = o => Object.entries(o).map(([state, count]) => ({ state, count }));
  const sum = o => Object.values(o).reduce((a, b) => a + b, 0);
  return { state: "SUCCESS", contexts: { totalCount: sum(runs) + sum(contexts), checkRunCountsByState: counts(runs), statusContextCountsByState: counts(contexts), nodes } };
};

// A conversation as GitHub answers `issueOrPullRequest`: an issue's comments, or with `reviews` a pull request's
// comments, reviews and code threads. The totals default to what is listed.
export const comment = (day, { author = "ana", body = `c${day}`, hidden = false } = {}) => ({ author: author && { login: author }, body,
  createdAt: `2026-02-${String(day).padStart(2, "0")}T10:00:00Z`, url: `https://x/c${day}`, isMinimized: hidden });
export const review = (day, state, { author = "bo", body = "", hidden = false, onCode = 0 } = {}) => ({ author: author && { login: author }, body, state,
  submittedAt: state === "PENDING" ? null : `2026-02-${String(day).padStart(2, "0")}T12:00:00Z`, createdAt: `2026-02-${String(day).padStart(2, "0")}T11:00:00Z`,
  url: `https://x/r${day}`, isMinimized: hidden, comments: { totalCount: onCode } });
export const conversation = ({ comments = [], reviews, commentsTotal = comments.length, reviewsTotal = reviews?.length ?? 0, threads = 0, url = "https://x/1" } = {}) => ({
  __typename: reviews ? "PullRequest" : "Issue", url, comments: { totalCount: commentsTotal, nodes: comments },
  ...reviews ? { reviews: { totalCount: reviewsTotal, nodes: reviews }, reviewThreads: { totalCount: threads } } : {} });

// Is this program one that writes? Null only for the shapes the panel runs: `git rev-parse --show-toplevel`,
// `git for-each-ref --format=... refs/heads refs/remotes`, `gh repo view --json url -q .url`, and `gh api --hostname <host> repos/<o>/<n>/actions/runs?per_page=100`, and `gh api graphql --hostname <host>`
// followed by nothing but `-f key=value` pairs (key: query, owner, name, cursor or search), with exactly one query that starts with `query` and has no `mutation` or `subscription` word.
// Anything else is described, as a write.
export const writes = (cmd, args) => {
  const same = (...want) => args.length === want.length && want.every((w, i) => w === args[i]);
  if (cmd === "git") {
    if (same("rev-parse", "--show-toplevel")) return null;
    return args[0] === "for-each-ref" && args.length === 4 && args[1].startsWith("--format=") && args[2] === "refs/heads" && args[3] === "refs/remotes" ? null : `git ${args.join(" ")}`;
  }
  if (cmd !== "gh") return `${cmd} ${args[0]}`;
  if (same("repo", "view", "--json", "url", "-q", ".url")) return null;
  if (args.length === 4 && args[0] === "api" && args[1] === "--hostname" && args[2] && /^repos\/[^/?]+\/[^/?]+\/actions\/runs\?per_page=100$/.test(args[3])) return null;
  const rest = args.slice(4);
  const pairs = rest.length > 0 && rest.length % 2 === 0 && rest.every((a, i) => i % 2 === 0 ? a === "-f" : /^(query|owner|name|cursor|search)=/.test(a));
  const queries = rest.filter(a => a.startsWith("query="));
  const query = queries[0]?.slice(6) ?? "";
  if (args[0] === "api" && args[1] === "graphql" && args[2] === "--hostname" && args[3] && pairs && queries.length === 1 && /^\s*query\b/.test(query) && !/\b(mutation|subscription)\b/i.test(query)) return null;
  return `gh ${args.join(" ")}`.slice(0, 40).trim();
};

// A panel in a fresh window, whose folder `/a` is the repository `me/a` (on `app.host`), on this computer
// unless `app.machine` names another. A folder's git root is itself, or what `app.roots` says. `ran()` lists the programs
// run since it was last asked, `draw()` renders and `tick()` is the panel's timer.
export async function open({ kept = {}, ...state } = {}) {
  stored.data.clear();
  for (const [k, v] of Object.entries(kept)) stored.setItem(k, JSON.stringify(v));
  app.violations ??= [];
  Object.assign(app, { folder: "/a", machine: null, host: "github.com", roots: {}, repos: {}, visible: true, active: true, layout: tree(), refs: "1", issues: [], labels: ["P1"], shared: {},
    commands: [], calls: [], texts: null, tips: null, total: null, closedTotal: null, more: false, bars: 0, panes: [], pane: null, copied: undefined, focus: null, programs: [], urls: [], sleeping: null, drawn: null, closed: [], milestones: [], props: null, pulls: [], pullsTotal: null, pullsMore: false, runs: [], runsTotal: null, found: [], foundTotal: null, talks: {}, talkFails: null }, state);
  app.exec = async (cmd, args, { cwd, on } = {}) => {
    const wrote = writes(cmd, args);
    if (wrote) app.violations.push(wrote);
    app.programs.push(`${cmd} ${args[0]}`); app.calls.push(Object.assign([...args], { cwd, on }));
    const closed = args.some(a => a.includes("states:CLOSED")), list = closed ? app.closed : app.issues;
    if (args[0] === "api" && /actions\/runs\?/.test(args[3] ?? "")) return { code: 0, stdout: JSON.stringify({ total_count: app.runsTotal ?? app.runs.length, workflow_runs: app.runs }), stderr: "" };
    // A conversation: `app.talks` by number (an empty issue's when not there, none when null); `app.talkFails` is gh's error, when set.
    const asked = /issueOrPullRequest\(number:(\d+)\)/.exec(args.find(a => a.startsWith("query=")) ?? "");
    if (asked) return app.talkFails ? { code: 1, stdout: "", stderr: app.talkFails }
      : { code: 0, stdout: JSON.stringify({ data: { repository: { issueOrPullRequest: asked[1] in app.talks ? app.talks[asked[1]] : conversation() } } }), stderr: "" };
    const searched = args.find(a => a.startsWith("search="));
    if (searched) return { code: 0, stdout: JSON.stringify({ data: { search: { issueCount: app.foundTotal ?? app.found.length, nodes: app.found } } }), stderr: "" };
    const pulling = args.some(a => a.includes("pullRequests("));
    // Each page of pull requests repeats `app.pulls` with its numbers moved up by 1000 a page, so the numbers stay distinct and the 4-page cap reaches 200 (listing one twice is tested in data.test.mjs with its own pager).
    const page = Number(args.find(a => a.startsWith("cursor="))?.slice(7).replace("page", "") ?? 0);
    const nodes = app.pulls.map(n => ({ ...n, number: n.number + 1000 * page }));
    const out = pulling ? JSON.stringify({ data: { repository: { nameWithOwner: ["owner=", "name="].map(k => args.find(a => a.startsWith(k))?.slice(k.length)).join("/"), pullRequests: { totalCount: app.pullsTotal ?? app.pulls.length, pageInfo: { hasNextPage: app.pullsMore, endCursor: `page${page + 1}` }, nodes } } } })
      : args[0] === "rev-parse" ? app.roots[cwd] ?? cwd : args[0] === "for-each-ref" ? app.refs : args[0] === "repo" ? `https://${app.host}/${app.repos[cwd] ?? `me${cwd}`}`
      : JSON.stringify({ data: { repository: { nameWithOwner: ["owner=", "name="].map(k => args.find(a => a.startsWith(k))?.slice(k.length)).join("/"), labels: { nodes: app.labels.map(name => ({ name })) }, milestones: { nodes: app.milestones }, issues: { totalCount: (closed ? app.closedTotal : null) ?? app.total ?? list.length, pageInfo: { hasNextPage: app.more && !closed, endCursor: "next" }, nodes: list } } } });
    return { code: 0, stdout: out, stderr: "" };
  };
  const cx = { notify() {}, open_url(url) { app.urls.push(url); }, write_to_clipboard(text) { app.copied = text; }, stop_propagation() {},
    sleep: async () => { await app.sleeping?.(); }, spawn(f) { f(cx); },
    focus_handle: () => { const h = { focus() { app.focus = h; }, is_focused: () => app.focus === h }; return h; },
    timer: { every(_ms, f) { app.tick = () => f(cx); }, after(_ms, f) { app.later = () => f(cx); } } };
  const panel = new Issues();
  panel.init({}, cx);
  await settle();
  return { panel, cx, ran: () => app.programs.splice(0), draw: async () => { panel.render(cx); await settle(); }, tick: async () => { app.tick(); await settle(); } };
}
