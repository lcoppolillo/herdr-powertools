// node --test packages/issues/mods/issues/panel.test.mjs
// When the panel reads, what it remembers, and its keys. The stand-ins are in docs/tests/issues-host.mjs.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { app, comment, conversation, data, node, open, pull, related, review, rollup, settle, stored, tree, writes } from "../../../../docs/tests/issues-host.mjs";

const { NONE } = data;
const reads = ran => ran.filter(r => r === "gh api").length;

// Nothing the panel runs writes, in any flow below: the host notes each program that isn't a read.
// A stub that answers by itself, without the host's exec, notes the program it was asked to run the same way.
const noted = (cmd, args) => { const wrote = writes(cmd, args); if (wrote) app.violations.push(wrote); return true; };
afterEach(() => { assert.deepEqual(app.violations ?? [], [], "a program that writes was run"); app.violations = []; });

test("out of sight, turned off or with another app in front, nothing runs; then it catches up", async () => {
  const back = { layout: tree(), visible: true, active: true, shared: {} };
  for (const [how, state] of Object.entries({
    "panel hidden": { layout: tree({ hidden: true }) }, "another panel of the stack": { layout: tree({ active: "files" }) },
    "window hidden": { visible: false }, "another app in front": { active: false }, "turned off": { shared: { "powertools.features": { issues: false } } },
  })) {
    const p = await open(state);
    await p.draw(); await p.tick();
    app.folder = "/b";
    await p.draw(); await p.tick();
    assert.deepEqual(p.ran(), [], `${how}: nothing runs`);
    Object.assign(app, back);
    await p.draw();
    assert.equal(p.panel.repo, "me/b", `${how}: the current folder is read`);
    assert.equal(reads(p.ran()), 1, `${how}: once`);
  }
});

test("a new folder is read on the next draw, and an unchanged one isn't read again", async () => {
  const p = await open();
  assert.equal(p.panel.repo, "me/a");
  p.ran();
  await p.draw();
  assert.deepEqual(p.ran(), []);
  app.folder = "/b";
  await p.draw();
  assert.equal(p.panel.repo, "me/b");
});

test("one refresh after a remote change updates the checkout's folders on that machine", async () => {
  const p = await open({ roots: { "/a/src": "/a", "/a/new": "/a" }, issues: [node(1)] });
  const visit = async (folder, machine = null) => {
    Object.assign(app, { folder, machine });
    await p.draw();
  };
  await visit("/a/src");
  await visit("/a/src", "other");
  await visit("/a");
  app.repos["/a"] = "me/b";
  app.issues = [node(2)];
  p.panel.refresh(p.cx, true); await settle();
  for (const folder of ["/a/src", "/a/new"]) {
    await visit(folder);
    assert.equal(p.panel.repo, "me/b");
    assert.equal(p.panel.issues[0].number, 2);
  }
  await visit("/a/src", "other");
  assert.equal(p.panel.repo, "me/a");
  assert.equal(p.panel.issues[0].number, 1);
});

test("removing a remote and refreshing clears the checkout's other folders", async () => {
  const p = await open({ roots: { "/a/src": "/a" } });
  app.folder = "/a/src"; await p.draw();
  const run = app.exec;
  app.exec = (cmd, args, o) => noted(cmd, args) && args[0] === "repo" ? { code: 1, stdout: "", stderr: "no git remotes" } : run(cmd, args, o);
  p.panel.refresh(p.cx, true); await settle();
  app.folder = "/a"; await p.draw();
  assert.equal(p.panel.repo, null);
  assert.match(p.panel.error, /no remote/);
});

test("shown again in the same folder, it reads only when the issues are old", async () => {
  for (const [age, want] of [[0, 0], [6 * 60 * 1000, 1]]) {
    const p = await open();
    app.layout = tree({ hidden: true });
    await p.tick();
    p.ran(); p.panel.fetched = Date.now() - age;
    app.layout = tree();
    await p.draw();
    assert.equal(reads(p.ran()), want, `after ${age} ms`);
  }
});

test("a branch that moves has GitHub read again, and if the panel was hidden meanwhile, once it shows", async () => {
  const p = await open();
  await p.tick();
  app.refs = "2"; p.ran();
  await p.tick();
  assert.equal(reads(p.ran()), 1);
  app.refs = "3";
  app.sleeping = () => { app.layout = tree({ hidden: true }); };
  await p.tick();
  assert.equal(reads(p.ran()), 0);
  app.sleeping = null; app.layout = tree();
  await p.draw();
  assert.equal(reads(p.ran()), 1);
});

test("with the editor focused, the panel keeps the folder of the tab's terminal", async () => {
  const terminal = { pane: "p1", tab: "t1", terminal: "x1", cwd: "/a/src" }, editor = { pane: "p2", tab: "t1", mod: "file-editor" };
  const p = await open({ folder: "/elsewhere", roots: { "/a/src": "/a" }, panes: [terminal, editor], pane: { pane: "p1", tab: "t1", cwd: "/a/src" } });
  assert.equal(p.panel.repo, "me/a");
  p.ran();
  app.pane = { pane: "p2", tab: "t1", cwd: null };
  await p.draw();
  assert.deepEqual([p.panel.repo, p.ran()], ["me/a", []]);
});

test("a digits-only repository name is sent as text", async () => {
  const p = await open({ folder: "/2048" });
  const args = app.calls.find(a => a[1] === "graphql");
  assert.equal(p.panel.repo, "me/2048");
  assert.equal(args[args.indexOf("name=2048") - 1], "-f");
  assert.ok(!args.includes("-F"));
});

test("more open issues than are read are counted in the summary", async () => {
  const p = await open({ issues: [node(1), node(2)], labels: ["bug"], total: 812, more: true });
  assert.equal(p.ran().filter(r => r === "gh api").length, 5, "five pages at most");
  const says = async () => { app.texts = []; await p.draw(); const t = app.texts; app.texts = null; return t; };
  assert.ok((await says()).some(t => t.startsWith("10 of 812 open")));
  p.panel.query.set_value("zzz");
  assert.ok((await says()).includes("0 of 10 read match (812 open)"));
});

test("out of sight once a read has begun, no other program starts, and it is read when it shows", async () => {
  const steps = ["git rev-parse", "gh repo", "gh api"];
  for (const [at, state] of [["git rev-parse", {}], ["gh repo", {}], ["gh api", { more: true }]]) {
    const p = await open({ layout: tree({ hidden: true }), ...state });
    const run = app.exec;
    app.exec = async (cmd, args, o) => { const r = await run(cmd, args, o); if (`${cmd} ${args[0]}` === at) app.layout = tree({ hidden: true }); return r; };
    app.layout = tree();
    await p.draw();
    assert.deepEqual(p.ran(), steps.slice(0, steps.indexOf(at) + 1), `nothing runs after ${at}`);
    assert.equal(p.panel.loading, false);
    app.exec = run; app.layout = tree();
    await p.draw();
    assert.ok(p.ran().includes("gh api"), `read once shown, after ${at}`);
    assert.equal(p.panel.repo, "me/a");
  }
});

test("a refresh asked for by hand is finished out of sight", async () => {
  const p = await open({ more: true });
  p.ran();
  app.layout = tree({ hidden: true });
  p.panel.refresh(p.cx, true);
  await settle();
  assert.equal(p.ran().filter(r => r === "gh api").length, 5);
});

test("turned off, not even a refresh asked for by hand goes on or starts, and it is read once turned on", async () => {
  const off = { "powertools.features": { issues: false } }, steps = ["git rev-parse", "gh repo", "gh api"];
  for (const at of steps) {
    const p = await open({ more: true });
    p.ran();
    const run = app.exec;
    app.exec = async (cmd, args, o) => { const r = await run(cmd, args, o); if (`${cmd} ${args[0]}` === at) app.shared = off; return r; };
    p.panel.refresh(p.cx, true);
    await settle();
    assert.deepEqual(p.ran(), steps.slice(0, steps.indexOf(at) + 1), `nothing runs after ${at}`);
    p.panel.refresh(p.cx, true);
    await settle();
    assert.deepEqual([p.ran(), p.panel.loading], [[], false], "Issues: Refresh while off");
    app.exec = run; app.shared = {}; app.more = false;
    await p.draw();
    assert.equal(reads(p.ran()), 1, `read once on, after ${at}`);
  }
});

test("a slow read that ends after a later one doesn't take its place", async () => {
  const p = await open({ issues: [node(1)] });
  const run = app.exec, waiting = [];
  app.exec = (cmd, args, o) => args[1] === "graphql" ? new Promise(done => waiting.push(issues => { app.issues = issues; done(run(cmd, args, o)); })) : run(cmd, args, o);
  p.panel.refresh(p.cx, true); await settle();
  p.panel.refresh(p.cx, true); await settle();
  waiting[1]([node(1), node(2)]); await settle();
  waiting[0]([node(1)]); await settle();
  assert.deepEqual([p.panel.issues.length, p.panel.kept("me/a", null).issues.length], [2, 2]);
});

test("a read that ends after going to another project and back is shown", async () => {
  const p = await open({ issues: [node(1)] });
  app.folder = "/b"; await p.draw();
  app.folder = "/a"; await p.draw();
  const run = app.exec;
  let answer;
  app.exec = (cmd, args, o) => args[1] === "graphql" ? new Promise(done => { answer = () => { app.issues = [node(1), node(2)]; done(run(cmd, args, o)); }; }) : run(cmd, args, o);
  p.panel.refresh(p.cx, true); await settle();
  app.folder = "/b"; await p.draw();
  app.folder = "/a"; await p.draw();
  assert.deepEqual([p.panel.repo, p.panel.issues.length], ["me/a", 1]);
  answer(); await settle();
  assert.deepEqual([p.panel.issues.length, p.panel.loading], [2, false]);
});

test("once GitHub refuses a repository its kept issues go, but not for an error that passes", async () => {
  const p = await open({ issues: [node(1)] }), run = app.exec;
  const refuse = (what, error) => { app.exec = async (cmd, args, o) => noted(cmd, args) && args[0] === what ? { code: 1, stdout: "", stderr: error } : run(cmd, args, o); };
  const state = () => [p.panel.issues.length, Boolean(p.panel.kept("me/a", null)), stored.getItem("cache").includes("me/a")];
  const old = async () => { p.panel.fetched = 0; await p.tick(); };
  for (const passing of ["dial tcp: connection refused", "gh: API rate limit exceeded (HTTP 403)"]) {
    refuse("api", passing); await old();
    assert.deepEqual([p.panel.error, state()], [passing, [1, true, true]]);
  }
  for (const [what, error] of [["api", "gh: Could not resolve to a Repository with the name 'me/a'."], ["api", "gh: Bad credentials (HTTP 401)"],
    ["api", "To get started with GitHub CLI, please run:  gh auth login"], ["repo", "GraphQL: Could not resolve to a Repository with the name 'me/a'. (repository)"]]) {
    app.exec = run; p.panel.refresh(p.cx, true); await settle();
    assert.deepEqual([p.panel.error, state()], [null, [1, true, true]]);
    refuse(what, error);
    if (what === "repo") { p.panel.refresh(p.cx, true); await settle(); } else await old();
    assert.ok(p.panel.error.includes(error));
    assert.deepEqual(state(), [0, false, false], error);
  }
});

test("a repository on two machines: what one's gh read is never shown for the other", async () => {
  const p = await open({ issues: [node(1)] });
  Object.assign(app, { machine: "box", issues: [node(2)] });
  await p.draw();
  assert.deepEqual(p.panel.issues.map(i => i.number), [2]);
  // Both folders are known now. Back here its own issues show, and a slow read there stays there.
  const run = app.exec;
  let answer;
  app.exec = (cmd, args, o) => args[1] === "graphql" && o.on === "box" ? new Promise(done => { answer = () => { app.issues = [node(3)]; done(run(cmd, args, o)); }; }) : run(cmd, args, o);
  p.panel.refresh(p.cx, true); await settle();
  app.machine = null;
  await p.draw();
  assert.deepEqual([p.panel.repo, p.panel.issues.map(i => i.number)], ["me/a", [1]]);
  answer(); await settle();
  assert.deepEqual([p.panel.issues, p.panel.kept("me/a", null).issues, p.panel.kept("me/a", "box").issues].map(l => l.map(i => i.number)), [[1], [1], [3]]);
  // There with gh failing: nothing of this computer's beside the error.
  app.machine = "other"; app.exec = async (cmd, args, o) => noted(cmd, args) && args[1] === "graphql" ? { code: 1, stdout: "", stderr: "not signed in" } : run(cmd, args, o);
  await p.draw();
  assert.deepEqual([p.panel.error, p.panel.issues], ["not signed in", []]);
});

test("a repository on another GitHub host is read there, and kept apart from its namesake", async () => {
  const hosts = () => app.calls.filter(a => a[1] === "graphql").map(a => a[a.indexOf("--hostname") + 1]);
  const p = await open({ more: true });
  assert.deepEqual([p.panel.repo, new Set(hosts())], ["me/a", new Set(["github.com"])]);
  Object.assign(app, { folder: "/b", host: "git.example.com", repos: { "/b": "me/a" }, calls: [], issues: [node(9)] });
  await p.draw();
  assert.deepEqual([p.panel.repo, hosts()], ["git.example.com/me/a", Array(5).fill("git.example.com")]);
  assert.ok(app.calls.at(-1).includes("owner=me") && app.calls.at(-1).includes("name=a"));
  assert.deepEqual(p.panel.kept("me/a", null).issues, []);
});

test("an issue of another repository opens there, though one here has its number", async () => {
  const p = await open({ issues: [node(7), node(8, { parent: related(7, "other/repo"), blockedBy: { nodes: [related(7), related(7, "other/repo")] }, blocking: { nodes: [related(99)] } })] });
  const i = p.panel.issues.find(x => x.number === 8);
  app.texts = []; await p.draw();
  for (const chip of ["waits #7", "waits other/repo#7", "parent other/repo#7", "→ #99"]) assert.ok(app.texts.includes(chip), chip);
  app.texts = null;
  p.panel.jump(i.parent, p.cx);
  assert.deepEqual([app.urls.splice(0), p.panel.flash], [["https://github.com/other/repo/issues/7"], null]);
  p.panel.jump(i.blockedBy[1], p.cx);
  assert.deepEqual([app.urls.splice(0), p.panel.flash], [["https://github.com/other/repo/issues/7"], null]);
  p.panel.jump(i.blockedBy[0], p.cx);
  assert.deepEqual([app.urls, p.panel.flash], [[], 7]);
});

test("a branch that moved while another project was shown is seen on coming back", async () => {
  const p = await open();
  await p.tick();
  app.folder = "/b";
  await p.draw(); await p.tick();
  app.refs = "2"; app.folder = "/a"; p.ran();
  await p.draw();
  assert.equal(reads(p.ran()), 0, "its issues are a moment old");
  await p.tick();
  assert.equal(reads(p.ran()), 1, "but its branches have moved");
  await p.tick();
  assert.equal(reads(p.ran()), 0, "once");
  // Left while the move settles: found again, too.
  app.refs = "3";
  app.sleeping = () => { app.folder = "/b"; };
  await p.tick();
  app.sleeping = null;
  await p.draw(); await p.tick(); p.ran();
  app.folder = "/a";
  await p.draw(); await p.tick();
  assert.equal(reads(p.ran()), 1);
});

test("a folder that became a checkout of its own is watched there after a refresh", async () => {
  const p = await open({ folder: "/a/sub", roots: { "/a/sub": "/a" }, repos: { "/a": "me/a", "/a/sub": "me/a" } });
  p.panel.setView("flow", p.cx); p.panel.query.set_value("t");
  assert.equal(p.panel.root, "/a");
  app.roots = {};
  p.panel.refresh(p.cx, true); await settle();
  app.calls = [];
  await p.tick();
  assert.equal(app.calls.find(a => a[0] === "for-each-ref").cwd, "/a/sub");
  assert.deepEqual([p.panel.root, p.panel.view, p.panel.query.value()], ["/a/sub", "flow", "t"], "the view and the search stay");
});

test("a label called _none has a group of its own", async () => {
  const { panel, cx, draw } = await open({ issues: [node(1, { names: ["area:_none"] }), node(2, { names: ["area:ui"] }), node(3)] });
  panel.setView("area", cx); await draw();
  const groups = () => panel.rows().filter(r => !r.i).map(r => r.g);
  assert.deepEqual(groups().map(g => g.title), ["_none", "ui", "No area"]);
  assert.equal(new Set(groups().map(g => g.id)).size, 3);
  panel.toggle(groups()[0].id, cx);
  assert.deepEqual(panel.rows().filter(r => r.i).map(r => r.i.number), [2, 3]);
});

test("the view is remembered per repository, and starts on Type without priority labels", async () => {
  const { panel, cx, draw } = await open({ labels: ["bug", "blocked: upstream"] });
  const go = async (folder, labels) => { Object.assign(app, { folder, labels }); await draw(); await draw(); return panel.shownView; };
  await draw();
  assert.equal(panel.shownView, "type");
  assert.equal(await go("/b", ["bug", "priority: high"]), "priority", "a priority label no open issue carries");
  panel.setView("flow", cx);
  assert.equal(await go("/a", []), "type", "the choice was for the other repository");
  assert.equal(await go("/b", ["P1"]), "flow");
  panel.setView("area", cx);
  await draw();
  assert.equal(panel.shownView, "priority", "no open issue has an area");
  // A first priority label made during a visit counts from the next one.
  await go("/a", []);
  app.labels = ["P1"];
  panel.refresh(cx, true);
  await settle(); await draw();
  assert.equal(panel.shownView, "type");
  await go("/b", []);
  assert.equal(await go("/a", ["P1"]), "priority");
});

test("the Group by menu: arrows go around, Enter chooses and closes, other keys are left alone", async () => {
  const { panel, cx, draw } = await open();
  const views = [{ id: "priority" }, { id: "flow" }, { id: "type" }];
  assert.equal(panel.menuKey("down", views, cx), false, "closed");
  panel.menu = { at: "priority" };
  await draw();
  assert.ok(panel.menuKey("up", views, cx));
  assert.equal(panel.menu.at, "type");
  panel.menuKey("down", views, cx); panel.menuKey("down", views, cx);
  assert.equal(panel.menu.at, "flow");
  assert.equal(panel.menuKey("x", views, cx), false);
  assert.equal(panel.view, null);
  assert.ok(panel.menuKey("enter", views, cx));
  assert.deepEqual([panel.view, panel.menu, stored.getItem("views")], ["flow", null, '{"me/a":"flow"}']);
});

test("a search starts unfolded and saves no folds, and a link to an issue it leaves out ends it", async () => {
  const { panel, cx, draw } = await open({ issues: [node(1, { title: "One" }), node(2, { title: "Two" })] });
  const here = number => ({ number, url: `https://github.com/me/a/issues/${number}`, elsewhere: null });
  const type = text => { panel.query.set_value(text); panel.searched(cx); };
  await draw();
  panel.toggle(NONE, cx);
  const saved = stored.getItem("collapsed");
  assert.equal(panel.folded().size, 1);
  type("one");
  await draw();
  assert.equal(panel.folded().size, 0);
  panel.toggle(NONE, cx);
  assert.equal(panel.folded().size, 1);
  assert.equal(stored.getItem("collapsed"), saved);
  panel.jump(here(1), cx);
  assert.deepEqual([panel.query.value(), panel.flash], ["one", 1], "an issue in the results keeps the search");
  panel.jump(here(2), cx);
  assert.deepEqual([panel.query.value(), panel.flash, app.urls.length], ["", 2, 0]);
  assert.equal(panel.folded().size, 0, "and its group unfolds");
  panel.jump(here(99), cx);
  assert.deepEqual(app.urls, ["https://github.com/me/a/issues/99"], "one not in the list opens on GitHub");

  type("one");
  assert.ok(panel.searchKey("escape", cx));
  assert.deepEqual([panel.query.value(), panel.query.left], ["", undefined], "Escape clears first");
  panel.searchKey("escape", cx);
  assert.equal(panel.query.left, true, "then leaves the field");
  type("one");
  app.folder = "/b";
  await draw();
  assert.deepEqual([panel.repo, panel.query.value()], ["me/b", ""]);
});

test("Copy for agent says so until its own timer, not an earlier one's", async () => {
  const { panel, cx } = await open();
  const i = { number: 7, title: "Fix it", url: "https://github.com/me/a/issues/7", body: "" };
  panel.copyForAgent(i, cx);
  assert.match(app.copied, /^GitHub issue me\/a#7: Fix it\n/);
  const first = app.later;
  panel.copyForAgent(i, cx);
  first();
  assert.equal(panel.copied?.number, 7);
  app.later();
  assert.equal(panel.copied, null);
});

test("a link the app refuses breaks nothing", async () => {
  const { panel } = await open();
  const log = console.log;
  console.log = () => {};
  try { panel.open("docs/usage.md", { open_url() { throw new Error("not an http(s) address"); } }); } finally { console.log = log; }
});

test("the scrollbar waits for the second draw, when the scroll area has a size", async () => {
  const { panel, cx } = await open();
  let notified = 0;
  cx.notify = () => { notified++; };
  panel.render(cx);
  assert.equal(app.bars, 0);
  await settle();
  assert.ok(notified >= 1, "a second draw is asked for");
  panel.render(cx);
  assert.equal(app.bars, 1);
});

// Two groups: a bug (3), and two issues without a type (2 and 1, the newer first).
async function keyboard() {
  const p = await open({ labels: [], issues: [node(1), node(2), node(3, { names: ["bug"] })], panes: [{ pane: "p1", tab: "t1", terminal: "x1", cwd: "/a" }], pane: { pane: "p1", tab: "t1", cwd: "/a" } });
  await p.draw();
  const { panel, cx } = p;
  p.stopped = 0;
  cx.stop_propagation = () => { p.stopped++; };
  p.press = (key, more = {}) => panel.listKey({ key, ...more }, cx);
  p.here = () => { const r = panel.rows()[panel.at(panel.rows())]; return r.i?.number ?? r.g.id; };
  return p;
}

// Enter and Space also count as a click on the element that holds the keyboard. Were that one that
// takes clicks, a key would unfold an issue and the click fold it again.
test("what holds the keyboard takes no clicks", async () => {
  const p = await keyboard();
  app.drawn = [];
  await p.draw();
  const holding = app.drawn.filter(calls => calls.has("track_focus"));
  assert.ok(holding.length >= 1);
  assert.ok(!holding.some(calls => calls.has("on_click")));
});

test("keys are left alone without the keyboard, and so are the app's shortcuts", async () => {
  const p = await keyboard();
  p.press("down"); p.press("c");
  p.panel.handle.focus();
  p.press("down", { modifiers: { platform: true } });
  assert.deepEqual([p.panel.cursor, app.copied, p.stopped], [null, undefined, 0]);
});

test("the list's keys move, fold and unfold", async () => {
  const p = await keyboard(), { panel, press, here } = p;
  panel.handle.focus();
  const seen = [];
  for (let k = 0; k < 6; k++) { press("down"); seen.push(here()); }
  assert.deepEqual(seen, ["bug", 3, NONE, 2, 1, 1]);
  press("enter");
  assert.ok(panel.expanded.has(1));
  press("right");
  assert.ok(panel.expanded.has(1), "already unfolded");
  press("left");
  assert.ok(!panel.expanded.has(1));
  press("left");
  assert.equal(here(), NONE);
  press("left");
  assert.deepEqual(panel.rows().map(r => r.i?.number ?? r.g.id), ["bug", 3, NONE]);
  press("space"); press("down");
  assert.equal(here(), 2);
  // Another view keeps the issue; one no longer listed leaves the keyboard on its group.
  panel.setView("priority", p.cx); await p.draw();
  assert.equal(here(), 2);
  panel.issues = panel.issues.filter(i => i.number !== 2);
  assert.equal(here(), NONE);
});

test("O opens once a press, also in Korean input; C copies and gives the keyboard back", async () => {
  const { panel, press } = await keyboard();
  panel.handle.focus();
  press("home"); press("down");
  press("o"); press("o", { is_held: true }); press("ㅐ");
  assert.deepEqual(app.urls, ["https://x/3", "https://x/3"]);
  press("c");
  assert.match(app.copied, /#3: t3/);
  assert.deepEqual(app.commands.splice(0), [["pane.focus", { pane: "p1" }]]);
  panel.handle.focus();
  press("escape");
  assert.deepEqual(app.commands.splice(0), [["pane.focus", { pane: "p1" }]]);
});

test("the keyboard goes to the search field and the menu, and comes back", async () => {
  const { panel, press, here, cx } = await keyboard();
  panel.handle.focus();
  press("/");
  assert.equal(app.focus, "search");
  panel.query.set_value("t1"); panel.toList(cx);
  assert.deepEqual([app.focus === panel.handle, here()], [true, 1]);
  press("home"); press("up");
  assert.equal(app.focus, "search");
  panel.handle.focus();
  press("g"); app.later();
  assert.equal(app.focus, panel.menuFocus);
  panel.menuKey("enter", [{ id: "flow" }], cx); app.later();
  assert.equal(app.focus, panel.handle);
  // Nothing listed: the keys that need a row do nothing.
  panel.query.set_value("nothing");
  for (const key of ["down", "up", "enter", "c", "o", "left", "end"]) press(key);
  panel.toList(cx);
});

// ---- States, the milestone filter and a window pinned to a folder ----

const shut = new Date(Date.now() - 3 * 86400000).toISOString();
const gone = number => node(number, { state: "CLOSED", closedAt: shut });
const says = async p => { app.texts = []; await p.draw(); const t = app.texts; app.texts = null; return t; };
const asked = state => app.calls.filter(a => a[1] === "graphql" && a.some(x => x.includes(`states:${state}`))).length;

test("pinned by props.root, it reads with the layout block hidden, and not with the window hidden", async () => {
  const props = { root: "/a", on: null }, hidden = tree({ hidden: true });
  const p = await open({ props, layout: hidden, folder: "/elsewhere", issues: [node(1)] });
  assert.ok(p.ran().includes("gh api"), "read though the block is hidden");
  assert.deepEqual([p.panel.repo, p.panel.issues.map(i => i.number)], ["me/a", [1]], "the pinned folder, not the focused one");
  const q = await open({ props, layout: hidden, visible: false });
  await q.draw(); await q.tick();
  assert.deepEqual(q.ran(), [], "window hidden: nothing runs");
  app.visible = true;
  await q.draw();
  assert.equal(reads(q.ran()), 1, "then it reads");
});

test("switching to Closed reads CLOSED and keeps the open issues apart", async () => {
  const p = await open({ issues: [node(1)], closed: [gone(9)] });
  p.ran();
  p.panel.setState("closed", p.cx); await settle();
  assert.equal(asked("CLOSED"), 1);
  assert.deepEqual(p.panel.issues.map(i => [i.number, i.state]), [[9, "closed"]]);
  assert.equal(stored.getItem("state"), '"closed"');
  p.ran();
  p.panel.setState("open", p.cx); await settle();
  assert.deepEqual([p.ran(), p.panel.issues.map(i => i.number)], [[], [1]], "the kept open issues, no read while recent");
  p.panel.setState("all", p.cx); await settle();
  assert.deepEqual(p.panel.issues.map(i => i.number), [1, 9]);
  assert.deepEqual((await says(p)).filter(t => /^\d+ (open|closed)/.test(t)), ["1 open · 1 closed · 1 no priority"]);
});

test("a state not shown isn't read, and an old one is read again on coming back", async () => {
  const p = await open({ issues: [node(1)], closed: [gone(9)] });
  app.layout = tree({ hidden: true });
  p.ran();
  p.panel.setState("closed", p.cx); await settle();
  assert.deepEqual([p.ran(), p.panel.issues], [[], []], "out of sight nothing runs");
  app.layout = tree();
  await p.tick();
  assert.deepEqual(p.panel.issues.map(i => i.number), [9], "read once it shows");
  p.panel.setState("open", p.cx); p.panel.kept("me/a", null, "closed").fetched = 0; p.panel.fetched = 0;
  p.ran();
  p.panel.setState("closed", p.cx); await settle();
  assert.equal(reads(p.ran()), 1, "an old closed list is read again");
});

test("a denied repository drops every state's kept issues", async () => {
  const p = await open({ issues: [node(1)], closed: [gone(9)] });
  p.panel.setState("closed", p.cx); await settle();
  p.panel.setState("all", p.cx); await settle();
  for (const state of ["open", "closed", "all"]) assert.ok(p.panel.kept("me/a", null, state), state);
  const run = app.exec;
  app.exec = async (cmd, args, o) => noted(cmd, args) && args[0] === "api" ? { code: 1, stdout: "", stderr: "gh: Bad credentials (HTTP 401)" } : run(cmd, args, o);
  p.panel.refresh(p.cx, true); await settle();
  for (const state of ["open", "closed", "all"]) assert.equal(p.panel.kept("me/a", null, state), undefined, state);
  assert.deepEqual([p.panel.issues, stored.getItem("cache").includes("me/a")], [[], false]);
});

test("a closed issue says when it closed", async () => {
  const p = await open({ kept: { state: "closed" }, closed: [gone(9)] });
  assert.equal(p.panel.state, "closed");
  const texts = await says(p);
  assert.ok(texts.some(t => t.startsWith("closed 3d ago")), texts.join("|"));
  assert.ok(texts.includes("1 closed"));
  app.closed = []; p.panel.fetched = 0;
  p.panel.refresh(p.cx, true); await settle();
  assert.ok((await says(p)).includes("No closed issues"));
});

test("the milestone filter narrows the list and the summary", async () => {
  const v1 = { number: 1, title: "v1", dueOn: null };
  const p = await open({ issues: [node(1, { milestone: v1 }), node(2), node(3, { milestone: v1 })], milestones: [v1] });
  const listed = () => p.panel.rows().filter(r => r.i).map(r => r.i.number).sort();
  const summary = async () => (await says(p)).find(t => /^\d+ open/.test(t));
  assert.deepEqual([listed(), await summary()], [[1, 2, 3], "3 open · 3 no priority"]);
  p.panel.setMilestone(1, p.cx);
  assert.deepEqual([listed(), await summary()], [[1, 3], "2 open · 2 no priority"]);
  p.panel.setMilestone(NONE, p.cx);
  assert.deepEqual([listed(), await summary()], [[2], "1 open · 1 no priority"]);
  p.panel.setMilestone(null, p.cx);
  assert.deepEqual(listed(), [1, 2, 3]);
  p.panel.setMilestone(1, p.cx);
  Object.assign(app, { folder: "/b" }); await p.draw();
  assert.equal(p.panel.milestone, null, "another repository starts unfiltered");
});

test("the kept issues of all three states of a big repository fit the store", async () => {
  const big = number => node(number, { body: "x".repeat(4000), ...(number > 1000 ? { state: "CLOSED", closedAt: shut } : {}) });
  const p = await open({ issues: Array.from({ length: 100 }, (_, k) => big(k + 1)), closed: Array.from({ length: 100 }, (_, k) => big(k + 1001)) });
  for (const state of ["closed", "all"]) { p.panel.setState(state, p.cx); await settle(); }
  const size = new TextEncoder().encode(stored.getItem("cache")).length;
  assert.ok(size <= 900 << 10, `${size} bytes`);
  assert.ok(p.panel.kept("me/a", null, "all"), "the newest is kept");
});

test("the Milestone menu from the keyboard: m opens it, arrows go around, Enter chooses, focus comes back", async () => {
  const v1 = { number: 1, title: "v1", dueOn: null }, v2 = { number: 2, title: "v2", dueOn: null };
  const p = await open({ issues: [node(1, { milestone: v1 }), node(2)], milestones: [v1, v2] });
  const { panel, cx } = p;
  await p.draw();
  const press = key => panel.listKey({ key }, cx);
  panel.handle.focus();
  press("m"); app.later();
  assert.equal(app.focus, panel.msFocus);
  assert.equal(panel.msMenu.at, "all", "starts on the current selection");
  assert.ok(panel.milestoneKey("down", cx));
  assert.ok(panel.milestoneKey("enter", cx)); app.later();
  assert.deepEqual([panel.milestone, panel.msMenu, app.focus], [1, null, panel.handle]);
  press("ㅡ"); assert.equal(panel.msMenu.at, "1", "opens on the chosen milestone, also on a Korean keyboard");
  panel.milestoneKey("up", cx); panel.milestoneKey("up", cx);
  assert.equal(panel.msMenu.at, "none", "up from the first wraps to No milestone");
  panel.milestoneKey("enter", cx);
  assert.equal(panel.milestone, NONE);
});

test("m opens nothing in a repository without milestones", async () => {
  const p = await open({ issues: [node(1), node(2)] });
  await p.draw();
  p.panel.handle.focus();
  p.panel.listKey({ key: "m" }, p.cx);
  assert.equal(p.panel.msMenu, null);
});

// ---- Fix round 1 ----

test("a milestone filter that no longer exists is cleared on the next read", async () => {
  const v1 = { number: 1, title: "v1", dueOn: null };
  const p = await open({ issues: [node(1, { milestone: v1 }), node(2), node(3)], milestones: [v1] });
  p.panel.setMilestone(1, p.cx);
  app.issues = [node(2), node(3)]; app.milestones = [];
  p.panel.refresh(p.cx, true); await settle();
  assert.equal(p.panel.milestone, null);
  assert.deepEqual(p.panel.rows().filter(r => r.i).map(r => r.i.number).sort(), [2, 3]);
  assert.ok(!(await says(p)).includes("No open issues"));
  p.panel.setMilestone(NONE, p.cx);
  p.panel.refresh(p.cx, true); await settle();
  assert.equal(p.panel.milestone, NONE, "No milestone is always there");
});

test("a denied older read of one state leaves a newer read of another state alone", async () => {
  const p = await open({ issues: [node(1)], closed: [gone(9)] });
  const held = holdingState("OPEN");
  p.panel.refresh(p.cx, true); await settle();
  p.panel.setState("closed", p.cx);
  p.panel.refresh(p.cx, true); await settle();
  assert.deepEqual(p.panel.issues.map(i => i.number), [9]);
  held[0].fail("gh: Bad credentials (HTTP 401)"); await settle();
  assert.deepEqual(p.panel.issues.map(i => i.number), [9]);
  assert.ok(p.panel.kept("me/a", null, "closed"), "its kept list stays");
});

test("a failed read of one state shows no error over another", async () => {
  const p = await open({ issues: [node(1)], closed: [gone(9)] });
  p.panel.setState("closed", p.cx); await settle();
  p.panel.setState("open", p.cx); await settle();
  const held = holdingState("OPEN");
  p.panel.refresh(p.cx, true); await settle();
  const fetched = p.panel.kept("me/a", null, "closed").fetched;
  p.panel.setState("closed", p.cx); await settle();
  held[0].fail("gh: HTTP 502"); await settle();
  assert.deepEqual([p.panel.error, p.panel.fetched, p.panel.issues.map(i => i.number)], [null, fetched, [9]]);
});

test("switching state clears a shown error", async () => {
  const p = await open({ issues: [node(1)], closed: [gone(9)] });
  const run = app.exec;
  app.exec = async (cmd, args, o) => noted(cmd, args) && args[1] === "graphql" ? { code: 1, stdout: "", stderr: "gh: HTTP 502" } : run(cmd, args, o);
  p.panel.refresh(p.cx, true); await settle();
  assert.ok(p.panel.error);
  app.exec = run;
  p.panel.setState("closed", p.cx);
  assert.equal(p.panel.error, null);
});

test("an open list cut at the read limit says so in All and with a milestone", async () => {
  const v1 = { number: 1, title: "v1", dueOn: null };
  const p = await open({ issues: [node(1, { milestone: v1 }), node(2)], closed: [gone(9)], labels: ["bug"], total: 812, closedTotal: 100, more: true, milestones: [v1] });
  p.panel.setState("all", p.cx); await settle();
  assert.ok((await says(p)).some(t => t.startsWith("10 of 812 open · 1 closed")), (await says(p)).join("|"));
  p.panel.setState("open", p.cx); await settle();
  p.panel.setMilestone(1, p.cx);
  assert.ok((await says(p)).some(t => t.startsWith("5 open · first 10 of 812 read")), (await says(p)).join("|"));
});

// ---- Pull requests and their checks ----

const isPulls = args => args[1] === "graphql" && args.some(a => a.includes("pullRequests("));
const pullReads = () => app.calls.filter(isPulls).length;
const issueReads = () => app.calls.filter(a => a[1] === "graphql" && !isPulls(a)).length;
// A read whose program matches `pred` waits for the test: `release()` answers it, `fail(text)` refuses it.
const heldBy = pred => {
  const run = app.exec, held = [];
  app.exec = (cmd, args, o) => pred(args)
    ? new Promise(done => held.push({ release: () => done(run(cmd, args, o)), fail: stderr => { noted(cmd, args); done({ code: 1, stdout: "", stderr }); } })) : run(cmd, args, o);
  return held;
};
const holdingIssues = () => heldBy(args => args[1] === "graphql" && !isPulls(args));
const holdingPulls = () => heldBy(isPulls);
// A read of one `states:` that waits for the test.
const holdingState = state => heldBy(args => args[1] === "graphql" && args.some(a => a.includes(`$cursor,states:${state}`)));
const failing = rollup({ runs: { FAILURE: 1, SUCCESS: 13 } });

test("the PRs tab reads pull requests, and the Issues tab never does", async () => {
  const p = await open({ issues: [node(1)], pulls: [pull(7, { checks: failing })] });
  await p.draw(); await p.tick(); await p.tick(); await p.draw();
  assert.equal(pullReads(), 0, "Issues: no pull request query");
  app.calls.length = 0;
  p.panel.setTab("pulls", p.cx); await settle();
  assert.deepEqual([pullReads(), issueReads()], [1, 0]);
  assert.deepEqual(p.panel.pulls.map(x => x.number), [7]);
  assert.equal(stored.getItem("tab"), '"pulls"');
});

test("an out-of-sight panel doesn't read the PRs tab", async () => {
  const p = await open({ kept: { tab: "pulls" }, visible: false, pulls: [pull(7)] });
  await p.draw(); await p.tick();
  assert.deepEqual(p.ran(), []);
  app.visible = true;
  await p.draw();
  assert.equal(pullReads(), 1);
  assert.equal(issueReads(), 0);
});

test("switching tabs shows the kept list without reading when it is fresh", async () => {
  const p = await open({ issues: [node(1)], pulls: [pull(7)] });
  p.panel.setTab("pulls", p.cx); await settle();
  p.ran();
  p.panel.setTab("issues", p.cx); await settle();
  assert.deepEqual([p.ran(), p.panel.issues.map(i => i.number), p.panel.pulls], [[], [1], []]);
  p.panel.setTab("pulls", p.cx); await settle();
  assert.deepEqual([p.ran(), p.panel.pulls.map(x => x.number)], [[], [7]]);
});

test("a denied older issues read leaves a newer shown PRs read alone", async () => {
  const p = await open({ issues: [node(1)], pulls: [pull(7)] });
  const held = holdingIssues();
  p.panel.refresh(p.cx, true); await settle();
  p.panel.setTab("pulls", p.cx); await settle();
  assert.deepEqual(p.panel.pulls.map(x => x.number), [7]);
  held[0].fail("gh: Bad credentials (HTTP 401)"); await settle();
  assert.deepEqual([p.panel.pulls.map(x => x.number), p.panel.error], [[7], null]);
  assert.ok(p.panel.kept("me/a", null, "pulls"), "its kept list stays");
});

test("a failed PRs read shows no error over the Issues tab, and switching tab clears an error", async () => {
  const p = await open({ issues: [node(1)], pulls: [pull(7)] });
  const run = app.exec;
  p.panel.setTab("pulls", p.cx); await settle();
  p.panel.setTab("issues", p.cx);
  p.panel.kept("me/a", null, "pulls").fetched = 0;
  const held = holdingPulls();
  p.panel.setTab("pulls", p.cx); await settle();
  assert.equal(held.length, 1, "an old PRs list is read again");
  p.panel.setTab("issues", p.cx);
  const fetched = p.panel.fetched;
  held[0].fail("gh: HTTP 502"); await settle();
  assert.deepEqual([p.panel.error, p.panel.fetched, p.panel.issues.map(i => i.number)], [null, fetched, [1]]);
  app.exec = async (cmd, args, o) => noted(cmd, args) && isPulls(args) ? { code: 1, stdout: "", stderr: "gh: HTTP 502" } : run(cmd, args, o);
  p.panel.setTab("pulls", p.cx); p.panel.refresh(p.cx, true); await settle();
  assert.equal(p.panel.error, "gh: HTTP 502");
  p.panel.setTab("issues", p.cx);
  assert.equal(p.panel.error, null);
});

test("a denied PRs read drops every kept list of the repository", async () => {
  const p = await open({ issues: [node(1)], closed: [], pulls: [pull(7)] });
  for (const state of ["closed", "all"]) { p.panel.setState(state, p.cx); await settle(); }
  p.panel.setTab("pulls", p.cx); await settle();
  for (const key of ["open", "closed", "all", "pulls"]) assert.ok(p.panel.kept("me/a", null, key), key);
  const run = app.exec;
  app.exec = async (cmd, args, o) => noted(cmd, args) && args[0] === "api" ? { code: 1, stdout: "", stderr: "gh: Bad credentials (HTTP 401)" } : run(cmd, args, o);
  p.panel.refresh(p.cx, true); await settle();
  for (const key of ["open", "closed", "all", "pulls"]) assert.equal(p.panel.kept("me/a", null, key), undefined, key);
  assert.deepEqual([p.panel.pulls, stored.getItem("cache").includes("me/a")], [[], false]);
});

test("the PR row shows its checks and the cap", async () => {
  const p = await open({ kept: { tab: "pulls" }, pulls: [pull(1, { checks: failing }), pull(2, { checks: null }), pull(3, { checks: rollup({ runs: { IN_PROGRESS: 3, SUCCESS: 11 } }), draft: true })] });
  const texts = await says(p);
  for (const want of ["✗ 1/14", "no CI", "● 3/14", "Draft", "3 open PRs · 1 failing", "Failing checks", "Drafts"]) assert.ok(texts.includes(want) || texts.some(t => t.startsWith(want)), `${want} in ${texts.join("|")}`);
  const q = await open({ kept: { tab: "pulls" }, pulls: Array.from({ length: 200 }, (_, k) => pull(k + 1, { checks: null })), pullsTotal: 230 });
  assert.ok((await says(q)).some(t => t.includes("200 of 230 open PRs")));
  const none = await open({ kept: { tab: "pulls" } });
  assert.ok((await says(none)).includes("No open pull requests"));
});

test("on the PRs tab g and m do nothing, and the rows are the groups and their pull requests", async () => {
  const p = await open({ kept: { tab: "pulls" }, pulls: [pull(1, { checks: failing }), pull(2, { checks: null })] });
  await p.draw();
  assert.deepEqual(p.panel.rows().map(r => [r.g.id, r.i?.number ?? null]), [["failing", null], ["failing", 1], ["ready", null], ["ready", 2]]);
  p.panel.handle.focus();
  for (const key of ["g", "m"]) p.panel.listKey({ key, modifiers: {} }, p.cx);
  assert.deepEqual([p.panel.menu, p.panel.msMenu], [null, null]);
  p.panel.toggle("ready", p.cx);
  assert.deepEqual(p.panel.rows().map(r => r.i?.number ?? null), [null, 1, null]);
  assert.deepEqual([...p.panel.collapsed], ["pulls:ready"]);
});

test("the kept lists stay under 900 KiB with PRs", async () => {
  const big = k => node(k, { body: "x".repeat(4000) });
  const p = await open({ issues: Array.from({ length: 100 }, (_, k) => big(k + 1)), pulls: Array.from({ length: 100 }, (_, k) => pull(k + 1, { body: "x".repeat(4000) })) });
  for (const tab of ["issues", "pulls"]) {
    if (tab === "pulls") p.panel.setTab("pulls", p.cx);
    for (const folder of ["/r1", "/r2", "/r3", "/r4"]) { app.folder = folder; await p.draw(); }
  }
  const size = new TextEncoder().encode(stored.getItem("cache")).length;
  assert.ok(size <= 900 << 10, `${size} bytes`);
  assert.ok(p.panel.kept("me/r4", null, "pulls"), "the newest is kept");
});

// ---- The PRs tab ----

const textsOf = async (p, what = "texts") => { app[what] = []; await p.draw(); const t = app[what]; app[what] = null; return t; };

test("a search on the PRs tab draws, and says the cap", async () => {
  const p = await open({ kept: { tab: "pulls" }, pulls: [pull(1, { title: "login bug" }), pull(2)] });
  p.panel.query.set_value("login");
  assert.ok((await textsOf(p)).includes("1 of 2 match"));
  const q = await open({ kept: { tab: "pulls" }, pulls: Array.from({ length: 200 }, (_, k) => pull(k + 1, { title: k < 3 ? "login" : "other" })), pullsTotal: 230 });
  q.panel.query.set_value("login");
  assert.ok((await textsOf(q)).includes("3 of 200 read match (230 open)"));
});

test("a search typed on Issues survives a switch to PRs and draws", async () => {
  const p = await open({ issues: [node(1)], pulls: [pull(1, { title: "login" }), pull(2)] });
  p.panel.query.set_value("login");
  p.panel.setTab("pulls", p.cx); await settle();
  assert.equal(p.panel.query.value(), "login");
  assert.ok((await textsOf(p)).includes("1 of 2 match"));
  assert.deepEqual(p.panel.rows().filter(r => r.i).map(r => r.i.number), [1]);
});

test("a closes chip goes to the issue under the view the Issues tab shows", async () => {
  const api = names => node(3, { names });
  const p = await open({ issues: [api(["area:api"]), node(4, { names: ["area:ui"] })], pulls: [pull(7, { closes: [related(3), related(99)] })] });
  p.panel.setView("area", p.cx); await p.draw();
  p.panel.toggle("api", p.cx);
  assert.ok(p.panel.collapsed.has("area:api"));
  p.panel.setTab("pulls", p.cx); await settle(); await p.draw();
  const [near, far] = p.panel.pulls[0].closes;
  p.panel.jumpFromPull(near, p.cx);
  assert.equal(p.panel.tab, "issues");
  assert.deepEqual([p.panel.collapsed.has("area:api"), p.panel.cursor, p.panel.flash, app.urls], [false, { group: "api", number: 3 }, 3, []]);
  p.panel.setTab("pulls", p.cx); await settle();
  p.panel.jumpFromPull(far, p.cx);
  assert.deepEqual([p.panel.tab, app.urls], ["pulls", [far.url]], "an issue not in the saved list opens on GitHub");
});

test("a repository first shown on the PRs tab starts Issues on its own view", async () => {
  const p = await open({ labels: ["bug"], issues: [node(1)], pulls: [pull(7)] });
  p.panel.setTab("pulls", p.cx); await settle();
  app.folder = "/b"; await p.draw();
  app.folder = "/a"; await p.draw();
  p.panel.setTab("issues", p.cx); await p.draw();
  assert.equal(p.panel.shownView, "type");
});

test("a pull request with every check skipped says so, and one without CI keeps its chip", async () => {
  const p = await open({ kept: { tab: "pulls" }, pulls: [pull(1, { checks: rollup({ runs: { SKIPPED: 3 } }) }), pull(2, { checks: null })] });
  const texts = await textsOf(p), tips = await textsOf(p, "tips");
  assert.ok(texts.includes("– 3 skipped") && texts.includes("no CI"), texts.join("|"));
  assert.ok(tips.includes("All 3 checks skipped") && tips.includes("No checks on the last commit"), tips.join("|"));
});

test("the search field says what each tab searches", async () => {
  const p = await open({ issues: [node(1)], pulls: [pull(1)] });
  assert.ok((await textsOf(p, "tips")).includes("Search titles, numbers, labels and assignees (#12 for a number, @name for an assignee)"));
  p.panel.setTab("pulls", p.cx); await settle();
  assert.ok((await textsOf(p, "tips")).includes("Search titles, numbers, labels and branches (#12 for a number, @name for an author)"));
});

test("nothing the panel runs writes", () => {
  for (const [cmd, args] of [["gh", ["pr", "merge", "7"]], ["gh", ["run", "rerun", "1"]], ["gh", ["issue", "close", "1"]], ["git", ["push"]], ["gh", ["api", "graphql", "-F", "n=1"]],
    ["gh", ["api", "-X", "POST", "repos/a/b/issues"]], ["gh", ["api", "graphql", "-f", "query=mutation { x }"]], ["gh", ["api", "graphql", "--method", "PUT"]]]) {
    assert.ok(writes(cmd, args), `${cmd} ${args.join(" ")}`);
  }
  for (const [cmd, args] of [["git", ["rev-parse", "--show-toplevel"]], ["git", ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"]], ["gh", ["repo", "view", "--json", "url", "-q", ".url"]], ["gh", ["api", "graphql", "--hostname", "github.com", "-f", "query=query { x }", "-f", "name=a"]]]) {
    assert.equal(writes(cmd, args), null, `${cmd} ${args.join(" ")}`);
  }
});

test("writes() lets through only the panel's own reads", () => {
  const q = "query($owner:String!,$name:String!){repository(owner:$owner,name:$name){id}}";
  const graphql = (...rest) => ["api", "graphql", "--hostname", "github.com", ...rest];
  const read = ["-f", `query=${q}`, "-f", "owner=me", "-f", "name=a"];
  const two = ["-f", `query=${q}`, "-f", "query=mutation{x}", "-f", "owner=me", "-f", "name=a"];
  for (const [cmd, args] of [["gh", graphql("-f", "query=query A{x} mutation B{y}", "-f", "owner=me")], ["gh", graphql(...two)], ["gh", graphql("-F", "search=x", "-f", `query=${q}`)],
    ["gh", ["api", "--hostname", "github.com", "repos/o/n/actions/runs/1/rerun"]], ["gh", graphql("-XPOST", ...read)], ["gh", graphql("--input", "f.json")], ["gh", graphql("--field", "a=1")], ["gh", graphql("-fquery=mutation{x}")],
    ["gh", graphql("-Fn=1")], ["gh", graphql("-F", "n=1")], ["gh", graphql("-f", "query=mutation{x}")], ["gh", ["pr", "merge", "1"]], ["gh", ["api", "repos/x"]],
    ["gh", graphql(...read, "-f", "other=1")], ["gh", ["api", "graphql", ...read]], ["git", ["rev-parse", "--show-toplevel", "extra"]], ["git", ["for-each-ref", "--delete"]], ["gh", ["repo", "view", "--web"]]]) {
    assert.ok(writes(cmd, args), `${cmd} ${args.join(" ")}`);
  }
  for (const [cmd, args] of [["gh", graphql(...read)], ["gh", graphql(...read, "-f", "cursor=abc")], ["gh", graphql("-f", `query=  ${q}`, "-f", "owner=me", "-f", "name=a")],
    ["gh", ["repo", "view", "--json", "url", "-q", ".url"]], ["git", ["rev-parse", "--show-toplevel"]],
    ["git", ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads", "refs/remotes"]]]) {
    assert.equal(writes(cmd, args), null, `${cmd} ${args.join(" ")}`);
  }
});

test("writes() lets through the runs read and the search read, and nothing near them", () => {
  const url = "repos/me/a/actions/runs?per_page=100", host = ["--hostname", "github.com"];
  const search = (query, text = "repo:me/a is:issue x") => ["api", "graphql", ...host, "-f", `query=${query}`, "-f", `search=${text}`];
  const q = "query($search:String!){search(query:$search,type:ISSUE,first:50){issueCount}}";
  for (const args of [["api", ...host, url], search(q)]) assert.equal(writes("gh", args), null, args.join(" "));
  for (const args of [["api", ...host, url, "-f", "per_page=100"], ["api", ...host, url, "-X", "GET"], ["api", ...host, url, "--method=GET"], ["api", ...host, url, "--paginate"],
    ["api", ...host, url, "--input", "f.json"], ["api", ...host, "repos/me/a/actions/runs/1/rerun"], ["api", ...host, `${url}&x=1`], search("mutation{x}")]) {
    assert.ok(writes("gh", args), args.join(" "));
  }
});

test("a write before a second open() still fails the test", async () => {
  await open();
  await app.exec("git", ["push"]);
  await open();
  assert.ok(app.violations.some(v => v.includes("git push")), String(app.violations));
  app.violations = [];
});

test("switching to PRs out of sight reads nothing, and in sight reads", async () => {
  // The `&& this.shown()` gate in setTab is defense in depth, redundant with go() in refresh(): a mutant without it alone survives on purpose.
  const p = await open({ issues: [node(1)], pulls: [pull(7)] });
  assert.equal(p.panel.repo, "me/a");
  p.ran(); app.visible = false;
  p.panel.setTab("pulls", p.cx); await settle();
  assert.deepEqual(p.ran(), []);
  const q = await open({ issues: [node(1)], pulls: [pull(7)] });
  q.panel.setTab("pulls", q.cx); await settle();
  assert.equal(pullReads(), 1);
});

test("a PRs read given up between pages stops there, and is owed", async () => {
  const p = await open({ visible: false, kept: { tab: "pulls" }, pulls: [pull(1)], pullsMore: true });
  const run = app.exec;
  app.exec = async (cmd, args, o) => { const r = await run(cmd, args, o); if (isPulls(args)) app.visible = false; return r; };
  app.visible = true;
  await p.draw();
  assert.equal(pullReads(), 1);
  assert.deepEqual([p.panel.owed, p.panel.loading], [true, false]);
});

test("the kept lists are 16: one more and the oldest goes", async () => {
  const p = await open();
  for (let k = 1; k <= 15; k++) p.panel.stash(`r${k}`, { pulls: [], fetched: 1, total: 0 });
  const keys = () => JSON.parse(stored.getItem("cache")).map(([k]) => k);
  assert.equal(keys().length, 16);
  assert.ok(p.panel.kept("me/a", null));
  p.panel.stash("r16", { pulls: [], fetched: 1, total: 0 });
  assert.equal(keys().length, 16);
  assert.deepEqual([keys().some(k => k.includes("me/a")), keys().some(k => k.includes("r16"))], [false, true]);
});

test("an older PRs read that ends later doesn't clear a newer one's error", async () => {
  const p = await open({ kept: { tab: "pulls" }, pulls: [pull(7)] });
  const held = holdingPulls();
  p.panel.refresh(p.cx, true); await settle();
  p.panel.refresh(p.cx, true); await settle();
  assert.equal(held.length, 2);
  held[1].fail("gh: HTTP 502"); await settle();
  held[0].release(); await settle();
  assert.equal(p.panel.error, "gh: HTTP 502");
});

test("Copy for agent on a pull request says so", async () => {
  const p = await open({ kept: { tab: "pulls" }, pulls: [pull(7, { title: "Fix it" })] });
  p.panel.copyForAgent(p.panel.pulls[0], p.cx);
  assert.match(app.copied, /^GitHub pull request me\/a#7: Fix it\n/);
});

// ---- The CI tab ----

const isRuns = args => args[0] === "api" && /actions\/runs\?/.test(args[3] ?? "");
const runReads = () => app.calls.filter(isRuns).length;
// A run as `gh api` gives it, `at` minutes ago.
const wf = (id, name, { branch = "main", event = "push", status = "completed", conclusion = "success", at = id } = {}) => ({ id, name, head_branch: branch, event, status, conclusion,
  html_url: `https://x/runs/${id}`, created_at: new Date(Date.now() - at * 60000).toISOString() });
const board = [wf(1, "Build", { conclusion: "failure" }), wf(2, "Lint"), wf(3, "Deploy", { status: "in_progress", conclusion: null }), wf(4, "Test", { branch: "refs/pull/9/head", event: "pull_request" }), wf(5, "Build", { at: 90 })];

test("the CI tab reads the runs once when it shows", async () => {
  const p = await open({ issues: [node(1)], runs: board });
  p.panel.setTab("runs", p.cx); await settle();
  assert.equal(runReads(), 1);
  assert.deepEqual([p.panel.runs.length, p.panel.runsTotal, stored.getItem("tab")], [5, 5, '"runs"']);
  assert.equal(p.panel.kept("me/a", null, "runs").runs.length, 5);
});

test("the Issues tab never reads runs", async () => {
  const p = await open({ issues: [node(1)], runs: board });
  await p.draw(); await p.tick(); await p.tick();
  p.panel.refresh(p.cx, true); await settle();
  assert.equal(runReads(), 0);
});

test("switching to CI out of sight reads nothing", async () => {
  const p = await open({ issues: [node(1)], runs: board });
  assert.equal(p.panel.repo, "me/a");
  p.ran(); app.visible = false;
  p.panel.setTab("runs", p.cx); await settle();
  assert.deepEqual(p.ran(), []);
});

test("a refused read drops the runs too", async () => {
  const p = await open({ issues: [node(1)], closed: [], pulls: [pull(7)], runs: board });
  for (const state of ["closed", "all"]) { p.panel.setState(state, p.cx); await settle(); }
  p.panel.setTab("pulls", p.cx); await settle();
  p.panel.setTab("runs", p.cx); await settle();
  for (const key of ["open", "closed", "all", "pulls", "runs"]) assert.ok(p.panel.kept("me/a", null, key), key);
  const run = app.exec;
  app.exec = async (cmd, args, o) => noted(cmd, args) && args[0] === "api" ? { code: 1, stdout: "", stderr: "gh: Bad credentials (HTTP 401)" } : run(cmd, args, o);
  p.panel.refresh(p.cx, true); await settle();
  for (const key of ["open", "closed", "all", "pulls", "runs"]) assert.equal(p.panel.kept("me/a", null, key), undefined, key);
  assert.deepEqual([p.panel.runs, stored.getItem("cache").includes("me/a")], [[], false]);
});

test("a failed runs read shows its error only on the CI tab", async () => {
  const p = await open({ issues: [node(1)], runs: board });
  const held = heldBy(isRuns);
  p.panel.setTab("runs", p.cx); await settle();
  p.panel.setTab("issues", p.cx);
  held[0].fail("gh: HTTP 502"); await settle();
  assert.equal(p.panel.error, null);
  p.panel.setTab("runs", p.cx);
  const run = app.exec;
  app.exec = async (cmd, args, o) => noted(cmd, args) && isRuns(args) ? { code: 1, stdout: "", stderr: "gh: HTTP 502" } : run(cmd, args, o);
  p.panel.refresh(p.cx, true); await settle();
  assert.equal(p.panel.error, "gh: HTTP 502");
  p.panel.setTab("issues", p.cx);
  assert.equal(p.panel.error, null);
});

test("the CI tab groups runs into Failing, Running and Passed, and names the tab", async () => {
  const p = await open({ kept: { tab: "runs" }, runs: board });
  const texts = await says(p);
  const heads = ["Failing", "Running", "Passed", "Pull requests"];
  assert.deepEqual(texts.filter(t => heads.includes(t)), heads);
  assert.deepEqual(p.panel.rows().map(r => r.g.id), ["failing", "failing", "running", "running", "passed", "passed", "pulls"]);
  for (const want of ["CI", "Build", "Lint", "Deploy", "main · push · 1m ago", "4 workflows · 1 failing · 1 running"]) assert.ok(texts.some(t => t.startsWith(want)), `${want} in ${texts.join("|")}`);
  assert.ok(!texts.includes("Open") && !texts.includes("Group by"), "no state row, no Group by");
});

test("the Pull requests group starts folded, and opening it is kept", async () => {
  const p = await open({ kept: { tab: "runs" }, runs: board });
  await p.draw();
  assert.deepEqual(p.panel.rows().filter(r => r.g.id === "pulls").length, 1);
  p.panel.toggle("pulls", p.cx);
  assert.deepEqual(p.panel.rows().filter(r => r.g.id === "pulls").map(r => r.i?.last.workflow ?? null), [null, "Test"]);
  assert.deepEqual([...p.panel.collapsed], ["runs:pulls:open"]);
  p.panel.toggle("failing", p.cx);
  assert.deepEqual([...p.panel.collapsed].sort(), ["runs:failing", "runs:pulls:open"]);
});

test("rows() stays one to one with the list on the CI tab", async () => {
  const p = await open({ kept: { tab: "runs" }, runs: board });
  p.panel.toggle("pulls", p.cx);
  await p.draw();
  assert.equal(p.panel.rows().length, 8);
  p.panel.expand("Build\nmain", p.cx);
  assert.equal(p.panel.rows().length, 8, "unfolding a workflow adds no row");
  p.panel.moveTo(p.panel.rows(), 1);
  assert.deepEqual(p.panel.cursor, { group: "failing", number: "Build\nmain" });
  p.panel.handle.focus();
  p.panel.listKey({ key: "down", modifiers: {} }, p.cx);
  assert.deepEqual(p.panel.cursor, { group: "running", number: null });
});

test("an unfolded workflow lists its earlier runs and opens each", async () => {
  const p = await open({ kept: { tab: "runs" }, runs: board });
  p.panel.expand("Build\nmain", p.cx);
  const texts = await says(p);
  assert.ok(texts.includes("Open on GitHub ↗"), texts.join("|"));
  p.panel.open("https://x/runs/5", p.cx);
  assert.deepEqual(app.urls, ["https://x/runs/5"]);
  p.panel.handle.focus(); p.panel.cursor = { group: "failing", number: "Build\nmain" };
  p.panel.listKey({ key: "o", modifiers: {} }, p.cx);
  assert.deepEqual(app.urls.at(-1), "https://x/runs/1");
});

test("a repository without runs shows No workflow runs, not an error", async () => {
  const p = await open({ kept: { tab: "runs" } });
  const texts = await says(p);
  assert.ok(texts.includes("No workflow runs"));
  assert.equal(p.panel.error, null);
});

test("typing on the CI tab filters the board without running gh", async () => {
  const p = await open({ kept: { tab: "runs" }, runs: board });
  await p.draw(); p.ran();
  p.panel.query.set_value("deploy");
  const texts = await says(p);
  assert.deepEqual(p.ran(), []);
  assert.ok(texts.includes("1 of 4 match") && texts.includes("Deploy") && !texts.includes("Lint"), texts.join("|"));
  assert.deepEqual(p.panel.rows().map(r => r.g.id), ["running", "running"]);
  p.panel.query.set_value("zzz");
  assert.ok((await says(p)).includes("No workflows match"));
  assert.ok((await textsOf(p, "tips")).includes("Search workflows, branches and events"));
});

test("the CI summary counts only the board's Failing and Running groups", async () => {
  const p = await open({ kept: { tab: "runs" }, runs: [wf(1, "Checks", { branch: "refs/pull/1/head", event: "pull_request", conclusion: "failure" }), wf(2, "Checks")] });
  const texts = await says(p);
  assert.ok(texts.includes("1 workflow"), texts.join("|"));
  assert.ok(!texts.some(t => t.includes("failing")), texts.join("|"));
});

// ---- Search on GitHub ----

const isSearch = args => args.some(a => a.startsWith("search="));
const searches = () => app.calls.filter(isSearch);
const submit = (p, e = {}) => p.panel.query.handlers.submit(e, p.cx);
const found = [pull(3, { title: "Found one" })];
// An issue as the search answers it (the Issues tab) with its own title.
const hit = number => node(number, { title: `Found ${number}` });

test("typing runs no gh", async () => {
  const p = await open({ issues: [node(1)] });
  await p.draw(); p.ran();
  p.panel.query.set_value("zzz");
  await p.draw();
  assert.deepEqual([p.ran(), searches().length], [[], 0]);
});

test("Enter in the field moves to the list and runs no gh", async () => {
  const p = await open({ issues: [node(1)] });
  await p.draw(); p.ran();
  p.panel.query.set_value("t1");
  submit(p); await settle();
  assert.deepEqual([p.ran(), p.panel.handle.is_focused()], [[], true]);
});

test("Ctrl or Cmd+Enter searches GitHub once", async () => {
  const p = await open({ issues: [node(1)], found: [hit(9)] });
  p.panel.query.set_value("login bug");
  p.ran();
  submit(p, { secondary: true }); await settle();
  assert.equal(searches().length, 1);
  assert.equal(searches()[0].find(a => a.startsWith("search=")), "search=repo:me/a is:issue login bug is:open");
  assert.deepEqual(p.panel.found.items.map(i => i.number), [9]);
  const q = await open({ kept: { tab: "pulls" }, pulls: [pull(7)], found });
  q.panel.query.set_value("fix");
  submit(q, { secondary: true }); await settle();
  assert.equal(searches()[0].find(a => a.startsWith("search=")), "search=repo:me/a is:pr fix is:open");
});

test("an empty field searches nothing", async () => {
  const p = await open({ issues: [node(1)] });
  p.ran();
  p.panel.query.set_value("   ");
  submit(p, { secondary: true }); p.panel.searchGitHubFor(p.cx); await settle();
  assert.deepEqual([searches().length, p.panel.found], [0, null]);
});

test("the Search GitHub row is the list's last child, or its first with no local match", async () => {
  const p = await open({ issues: [node(1), node(2)] });
  await p.draw();
  assert.ok(!p.panel.rows().some(r => r.gh), "no text, no row");
  p.panel.query.set_value("t1");
  let rows = p.panel.rows();
  assert.deepEqual([rows.at(-1).gh, rows.filter(r => r.gh).length], [true, 1]);
  assert.ok(rows.length > 1 && rows.slice(0, -1).some(r => r.i), "after the local matches");
  const texts = await says(p);
  assert.ok(texts.includes("Search GitHub for “t1”"), texts.join("|"));
  p.panel.query.set_value("nothing");
  rows = p.panel.rows();
  assert.deepEqual(rows.map(r => Boolean(r.gh)), [true]);
  const q = await open({ kept: { tab: "pulls" }, pulls: [pull(7)] });
  q.panel.query.set_value("x");
  assert.equal(q.panel.rows().at(-1).gh, true);
  const c = await open({ kept: { tab: "runs" }, runs: board });
  c.panel.query.set_value("build");
  assert.ok(!c.panel.rows().some(r => r.gh), "not on CI");
});

test("Enter on the Search GitHub row searches GitHub", async () => {
  const p = await open({ issues: [node(1)], found: [hit(9)] });
  await p.draw();
  p.panel.query.set_value("zzz");
  p.ran();
  p.panel.moveTo(p.panel.rows(), 0);
  p.panel.handle.focus();
  p.panel.listKey({ key: "left", modifiers: {} }, p.cx);
  assert.equal(searches().length, 0, "left does not fold the row away");
  p.panel.listKey({ key: "enter", modifiers: {} }, p.cx); await settle();
  assert.equal(searches().length, 1);
  assert.deepEqual(p.panel.found.items.map(i => i.number), [9]);
  const r = await open({ issues: [node(1)], found: [hit(9)] });
  r.panel.query.set_value("zzz");
  r.panel.clicked({ id: "github-search" }); r.panel.searchGitHubFor(r.cx); await settle();
  assert.equal(searches().length, 1, "a click on the row asks once too");
});

test("GitHub results replace the list and say how many matched", async () => {
  const p = await open({ issues: [node(1)], found: [hit(8), hit(9)], foundTotal: 120 });
  p.panel.query.set_value("zzz");
  p.panel.searchGitHubFor(p.cx); await settle();
  const texts = await says(p);
  assert.ok(texts.includes("GitHub: zzz · 120 (first 50)"), texts.join("|"));
  assert.deepEqual(p.panel.rows().map(r => r.i?.number ?? r.g.title), ["GitHub", 8, 9]);
  assert.ok(!texts.includes("Search GitHub for “zzz”"));
  app.foundTotal = null; app.found = [hit(8)];
  p.panel.searchGitHubFor(p.cx); await settle();
  assert.ok((await says(p)).includes("GitHub: zzz · 1"));
  const q = await open({ kept: { tab: "pulls" }, pulls: [pull(7)], found });
  q.panel.query.set_value("fix");
  q.panel.searchGitHubFor(q.cx); await settle();
  assert.deepEqual(q.panel.rows().map(r => r.i?.number ?? r.g.title), ["GitHub", 3]);
  assert.ok((await says(q)).includes("GitHub: fix · 1"));
  p.panel.found.loading = true;
  assert.ok((await says(p)).includes("Searching GitHub…"));
});

test("Escape closes the results first and keeps the text", async () => {
  const p = await open({ issues: [node(1)], found: [hit(9)] });
  p.panel.query.set_value("zzz");
  p.panel.searchGitHubFor(p.cx); await settle();
  assert.ok(p.panel.searchKey("escape", p.cx));
  assert.deepEqual([p.panel.found, p.panel.query.value()], [null, "zzz"]);
  assert.ok(p.panel.searchKey("escape", p.cx));
  assert.equal(p.panel.query.value(), "");
  p.panel.searchGitHubFor(p.cx); await settle();
  assert.equal(p.panel.found, null, "an empty field searches nothing");
});

test("a failed search shows its error and keeps the kept lists", async () => {
  const p = await open({ issues: [node(1)] });
  await p.draw();
  const before = stored.getItem("cache");
  const held = heldBy(isSearch);
  p.panel.query.set_value("zzz");
  p.panel.searchGitHubFor(p.cx); await settle();
  held[0].fail("gh: Bad credentials (HTTP 401)"); await settle();
  assert.ok((await says(p)).includes("GitHub: zzz · gh: Bad credentials (HTTP 401)"));
  assert.deepEqual([p.panel.error, p.panel.issues.map(i => i.number), p.panel.kept("me/a", null) !== undefined, stored.getItem("cache")], [null, [1], true, before]);
});

test("the results are not stored", async () => {
  const p = await open({ issues: [node(1)], found: [hit(9)] });
  await p.draw();
  const before = [stored.getItem("cache"), stored.getItem("collapsed")];
  p.panel.query.set_value("zzz");
  p.panel.searchGitHubFor(p.cx); await settle(); await p.draw();
  assert.deepEqual([stored.getItem("cache"), stored.getItem("collapsed")], before);
  assert.ok(![...p.panel.cache.values()].some(e => e.issues?.some(i => i.number === 9)));
});

test("the later of two searches wins even if the first answers last", async () => {
  const p = await open({ issues: [node(1)], found: [hit(9)] });
  const held = heldBy(isSearch);
  p.panel.query.set_value("one");
  p.panel.searchGitHubFor(p.cx); await settle();
  p.panel.query.set_value("two");
  p.panel.searchGitHubFor(p.cx); await settle();
  assert.equal(held.length, 2);
  app.found = [hit(2)]; held[1].release(); await settle();
  app.found = [hit(1)]; held[0].release(); await settle();
  assert.deepEqual([p.panel.found.text, p.panel.found.items.map(i => i.number)], ["two", [2]]);
});

test("a search that answers after a tab change is not shown", async () => {
  const p = await open({ issues: [node(1)], pulls: [pull(7)], found: [hit(9)] });
  const held = heldBy(isSearch);
  p.panel.query.set_value("zzz");
  p.panel.searchGitHubFor(p.cx); await settle();
  p.panel.setTab("pulls", p.cx); await settle();
  assert.equal(p.panel.found, null);
  held[0].release(); await settle();
  assert.equal(p.panel.found, null);
});

test("a search that answers after the repository changed is not shown", async () => {
  const p = await open({ issues: [node(1)], found: [hit(9)] });
  const held = heldBy(isSearch);
  p.panel.query.set_value("zzz");
  p.panel.searchGitHubFor(p.cx); await settle();
  app.folder = "/b"; await p.draw();
  assert.deepEqual([p.panel.repo, p.panel.found], ["me/b", null]);
  held[0].release(); await settle();
  assert.equal(p.panel.found, null);
});

test("changing the state closes the results", async () => {
  const p = await open({ issues: [node(1)], closed: [], found: [hit(9)] });
  p.panel.query.set_value("zzz");
  p.panel.searchGitHubFor(p.cx); await settle();
  assert.ok(p.panel.found);
  p.panel.setState("closed", p.cx); await settle();
  assert.equal(p.panel.found, null);
});

test("a refused CI read keeps the issues and shows its error only on CI", async () => {
  const p = await open({ issues: [node(1)], pulls: [pull(7)], runs: board });
  p.panel.setTab("pulls", p.cx); await settle();
  p.panel.setTab("runs", p.cx); await settle();
  const held = heldBy(isRuns);
  p.panel.refresh(p.cx, true); await settle();
  p.panel.setTab("issues", p.cx);
  held[0].fail("gh: Resource not accessible by integration (HTTP 403)"); await settle();
  assert.deepEqual([p.panel.error, p.panel.issues.map(i => i.number)], [null, [1]], "the Issues tab shows its issues and no error");
  assert.ok(p.panel.kept("me/a", null, "open") && p.panel.kept("me/a", null, "pulls"), "the other kept lists stay");
  assert.equal(p.panel.kept("me/a", null, "runs"), undefined, "the refused list goes");
  const run = app.exec;
  app.exec = async (cmd, args, o) => noted(cmd, args) && isRuns(args) ? { code: 1, stdout: "", stderr: "gh: Resource not accessible by integration (HTTP 403)" } : run(cmd, args, o);
  p.panel.setTab("runs", p.cx); await settle();
  assert.match(p.panel.error, /not accessible/);
  assert.ok(p.panel.kept("me/a", null, "open"), "still kept");
});

test("a relation chip in GitHub results jumps within them and keeps the text", async () => {
  const p = await open({ issues: [node(1)], found: [node(9, { blocking: { nodes: [related(10)] } }), hit(10)] });
  p.panel.query.set_value("zzz");
  p.panel.searchGitHubFor(p.cx); await settle();
  const here = number => ({ number, url: `https://github.com/me/a/issues/${number}`, elsewhere: null });
  p.panel.jump(here(10), p.cx);
  assert.deepEqual([p.panel.query.value(), p.panel.found?.items.length, p.panel.flash, p.panel.cursor?.number], ["zzz", 2, 10, 10]);
  p.panel.jump(here(99), p.cx);
  assert.deepEqual([p.panel.query.value(), p.panel.found?.items.length, app.urls], ["zzz", 2, ["https://github.com/me/a/issues/99"]]);
});

test("a failed GitHub search shows no rows from the previous one", async () => {
  const p = await open({ issues: [node(1)], found: [hit(9)] });
  p.panel.query.set_value("aaa");
  p.panel.searchGitHubFor(p.cx); await settle();
  assert.deepEqual(p.panel.found.items.map(i => i.number), [9]);
  const held = heldBy(isSearch);
  p.panel.query.set_value("bbb");
  p.panel.searchGitHubFor(p.cx); await settle();
  assert.deepEqual(p.panel.found.items.map(i => i.number), [9], "kept while loading");
  held[0].fail("gh: HTTP 502"); await settle();
  assert.deepEqual([p.panel.found.error, p.panel.found.items, p.panel.found.total], ["gh: HTTP 502", [], 0]);
  assert.deepEqual(p.panel.rows(), []);
});

test("the GitHub results header does not fold", async () => {
  const p = await open({ issues: [node(1)], found: [hit(9)] });
  p.panel.query.set_value("zzz");
  p.panel.searchGitHubFor(p.cx); await settle();
  const saved = stored.getItem("collapsed");
  p.panel.toggle("github", p.cx);
  p.panel.moveTo(p.panel.rows(), 0); p.panel.handle.focus();
  for (const key of ["enter", "space", "left", "right"]) p.panel.listKey({ key, modifiers: {} }, p.cx);
  assert.deepEqual([p.panel.isFolded("github"), p.panel.folded().size], [false, 0], "with the text in the field");
  p.panel.query.set_value("");   // the text erased by hand: folds are the saved ones
  p.panel.toggle("github", p.cx);
  for (const key of ["enter", "left"]) p.panel.listKey({ key, modifiers: {} }, p.cx);
  assert.deepEqual([p.panel.rows().map(r => r.i?.number ?? r.g.title), stored.getItem("collapsed"), p.panel.folded().size], [["GitHub", 9], saved, 0]);
});

test("the field's × also closes GitHub results", async () => {
  const p = await open({ issues: [node(1)], found: [hit(9)] });
  p.panel.query.set_value("zzz");
  p.panel.searchGitHubFor(p.cx); await settle();
  p.panel.clearSearch();
  assert.deepEqual([p.panel.found, p.panel.query.value()], [null, ""]);
});

test("the search asks with the repository's priority field, and open pull requests from the PRs tab", async () => {
  const field = { issueFieldValues: { nodes: [{ __typename: "IssueFieldSingleSelectValue", name: "High", field: { name: "Priority" } }] } };
  const p = await open({ issues: [node(1, field)], found: [node(9, { names: ["P0"] })] });
  await p.draw();
  p.panel.query.set_value("zzz");
  p.panel.searchGitHubFor(p.cx); await settle();
  assert.equal(p.panel.found.items[0].priority, null, "fielded: the label's priority is dropped");
  const q = await open({ issues: [node(1)], found: [node(9, { names: ["P0"] })] });
  q.panel.query.set_value("zzz");
  q.panel.searchGitHubFor(q.cx); await settle();
  assert.equal(q.panel.found.items[0].priority, 0, "not fielded: kept");
  const r = await open({ kept: { tab: "pulls" }, pulls: [pull(7)], found });
  r.panel.query.set_value("zzz");
  r.panel.searchGitHubFor(r.cx); await settle();
  const arg = searches().at(-1).find(a => a.startsWith("search="));
  assert.ok(/\bis:pr\b/.test(arg) && /\bis:open\b/.test(arg), arg);
});

test("no Search GitHub row on CI, with empty text, or when the panel isn't shown", async () => {
  const c = await open({ kept: { tab: "runs" }, runs: board });
  c.panel.query.set_value("build");
  assert.ok(!c.panel.rows().some(r => r.gh));
  const p = await open({ issues: [node(1)] });
  assert.ok(!p.panel.rows().some(r => r.gh), "empty text");
  p.panel.query.set_value("t1");
  app.visible = false; p.ran();
  p.panel.searchGitHubFor(p.cx); await settle();
  assert.deepEqual([searches().length, p.panel.found], [0, null], "not shown: nothing is asked");
});

test("while a search loads, the previous results stay on screen", async () => {
  const p = await open({ issues: [node(1)], found: [hit(9)] });
  p.panel.query.set_value("one");
  p.panel.searchGitHubFor(p.cx); await settle();
  const held = heldBy(isSearch);
  p.panel.query.set_value("two");
  p.panel.searchGitHubFor(p.cx); await settle();
  assert.deepEqual([p.panel.found.loading, p.panel.found.items.map(i => i.number)], [true, [9]]);
  assert.deepEqual(p.panel.rows().map(r => r.i?.number ?? r.g.title), ["GitHub", 9]);
  held[0].release(); await settle();
});

// ---- The conversation of an unfolded card ----

const talkReads = () => app.calls.splice(0).filter(a => a.some(x => x.includes("issueOrPullRequest("))).length;
const shownTalk = (p, number) => p.panel.talkFor(p.panel.shownItems().find(i => i.number === number));

test("unfolding a card reads its conversation once; folding and unfolding it again reads nothing", async () => {
  const p = await open({ issues: [node(3)], talks: { 3: conversation({ comments: [comment(1, { body: "hello" })] }) } });
  talkReads();
  p.panel.expand(3, p.cx); await settle();
  assert.equal(talkReads(), 1);
  assert.deepEqual(shownTalk(p, 3).read.entries.map(e => e.body), ["hello"]);
  app.texts = []; await p.draw();
  assert.ok(app.texts.includes("Conversation · 1"), app.texts.join("|"));
  p.panel.expand(3, p.cx); p.panel.expand(3, p.cx); await settle();
  assert.equal(talkReads(), 0);
  assert.ok(!stored.getItem("cache").includes("hello"), "the conversation is never kept on disk");
});

test("a list read that moves an unfolded card's time reads its conversation again, and a folded one's not", async () => {
  const p = await open({ issues: [node(1), node(3)] });
  p.panel.expand(1, p.cx); p.panel.expand(3, p.cx); await settle();
  p.panel.expand(1, p.cx); await settle();
  talkReads();
  app.issues = [node(1, { updatedAt: "2026-03-01" }), node(3, { updatedAt: "2026-03-01" })];
  p.panel.fetched = 0; await p.tick();
  assert.equal(talkReads(), 1);
  assert.equal(shownTalk(p, 3).updated, Date.parse("2026-03-01"));
});

test("out of sight, unfolding a card reads nothing; once shown it reads", async () => {
  for (const away of [{ visible: false }, { active: false }]) {
    const p = await open({ issues: [node(3)] });
    talkReads();
    Object.assign(app, away);
    await p.draw();
    p.panel.expand(3, p.cx); await settle();
    assert.equal(talkReads(), 0, JSON.stringify(away));
    Object.assign(app, { visible: true, active: true });
    await p.draw(); await settle();
    assert.equal(talkReads(), 1, JSON.stringify(away));
  }
});

test("a failed conversation read stays in its card, with Retry, and leaves the list and its error alone", async () => {
  for (const error of ["HTTP 502: Bad gateway", "gh: Resource not accessible by integration (HTTP 403)"]) {
    const p = await open({ issues: [node(3)], talkFails: error });
    p.panel.expand(3, p.cx); await settle();
    assert.equal(shownTalk(p, 3).error, error);
    assert.deepEqual([p.panel.error, p.panel.issues.length, Boolean(p.panel.kept("me/a", null))], [null, 1, true]);
    app.texts = []; await p.draw();
    assert.ok(app.texts.includes("Retry"));
    app.talkFails = null; talkReads();
    p.panel.expand(3, p.cx); p.panel.expand(3, p.cx); await settle();
    assert.equal(talkReads(), 1, "unfolding again tries again");
    assert.equal(shownTalk(p, 3).error, undefined);
  }
});

test("a conversation read that ↻ overtook is dropped", async () => {
  const p = await open({ issues: [node(3)], talks: { 3: conversation({ comments: [comment(1, { body: "old" })] }) } });
  const run = app.exec;
  let release;
  app.exec = async (cmd, args, o) => {
    if (!release && args.some(a => a.includes("issueOrPullRequest("))) { const answer = run(cmd, args, o); await new Promise(r => { release = r; }); return answer; }
    return run(cmd, args, o);
  };
  p.panel.expand(3, p.cx); await settle();
  app.talks = { 3: conversation({ comments: [comment(1, { body: "new" })] }) };
  p.panel.refresh(p.cx, true); await settle();
  release(); await settle();
  assert.deepEqual(shownTalk(p, 3).read.entries.map(e => e.body), ["new"]);
});

test("a conversation read on one machine is never shown for the same number on another", async () => {
  const p = await open({ issues: [node(3)], talks: { 3: conversation({ comments: [comment(1, { body: "here" })] }) } });
  p.panel.expand(3, p.cx); await settle();
  Object.assign(app, { machine: "vps", talkFails: "offline" });
  await p.draw(); await settle();
  assert.equal(p.panel.on, "vps");
  assert.equal(shownTalk(p, 3)?.read, undefined);
  p.panel.expand(3, p.cx); await settle();
  const talk = shownTalk(p, 3);
  assert.deepEqual([talk?.read, talk?.error], [undefined, "offline"]);
});

test("an issue and a pull request with the same number keep their own conversations", async () => {
  const same = "2026-01-03";
  const p = await open({ issues: [node(3, { updatedAt: same })], pulls: [pull(3, { updatedAt: same })],
    talks: { 3: conversation({ comments: [comment(1, { body: "issue says" })] }) } });
  p.panel.expand(3, p.cx); await settle();
  talkReads();
  app.talks = { 3: conversation({ comments: [comment(1, { body: "pull request says" })], reviews: [] }) };
  p.panel.setTab("pulls", p.cx); await settle();
  p.panel.expand(3, p.cx); await settle();
  assert.equal(talkReads(), 1, "the pull request's is read, not taken from the issue's");
  assert.deepEqual(shownTalk(p, 3).read.entries.map(e => e.body), ["pull request says"]);
  p.panel.setTab("issues", p.cx); await settle();
  assert.deepEqual(shownTalk(p, 3).read.entries.map(e => e.body), ["issue says"]);
});

test("Retry reads the conversation again, through the click of the drawn chip", async () => {
  const p = await open({ issues: [node(3)], talkFails: "HTTP 502: Bad gateway" });
  const clicks = {}, chip = p.panel.chip.bind(p.panel);
  p.panel.chip = (id, text, color, t, o = {}) => { clicks[id] = o.click; return chip(id, text, color, t, o); };
  p.panel.expand(3, p.cx); await settle();
  await p.draw();
  assert.ok(shownTalk(p, 3).error);
  assert.equal(typeof clicks["talk-retry-issues-3"], "function");
  app.talkFails = null; talkReads();
  clicks["talk-retry-issues-3"](p.cx); await settle();
  assert.equal(talkReads(), 1);
  assert.equal(shownTalk(p, 3).error, undefined);
});

test("↻ whose list read fails still reads the unfolded conversation", async () => {
  const p = await open({ issues: [node(3)] });
  p.panel.expand(3, p.cx); await settle();
  talkReads();
  const run = app.exec;
  app.exec = async (cmd, args, o) => {
    if (args.some(a => a.includes("issues(") && !a.includes("issueOrPullRequest("))) return { code: 1, stdout: "", stderr: "HTTP 502: Bad gateway" };
    return run(cmd, args, o);
  };
  p.panel.refresh(p.cx, true); await settle();
  assert.ok(p.panel.error, "the list read failed");
  assert.equal(talkReads(), 1);
  assert.ok(shownTalk(p, 3).read);
});

test("Copy for agent adds the conversation of an unfolded card, and says when it isn't read", async () => {
  const p = await open({ pulls: [pull(5)], talks: { 5: conversation({ comments: [comment(1, { body: "looks fine" })], reviews: [review(2, "APPROVED")] }) } });
  p.panel.setTab("pulls", p.cx); await settle();
  p.panel.copyForAgent(p.panel.pulls[0], p.cx);
  assert.match(app.copied, /\(conversation not loaded\)/);
  p.panel.expand(5, p.cx); await settle();
  p.panel.copyForAgent(p.panel.pulls[0], p.cx);
  assert.match(app.copied, /@ana commented 2026-02-01:\nlooks fine/);
  assert.match(app.copied, /@bo approved 2026-02-02/);
});

test("copy for agent during a re-read says the conversation is not loaded", async () => {
  const p = await open({ issues: [node(3)], talks: { 3: conversation({ comments: [comment(1, { body: "old" })] }) } });
  p.panel.expand(3, p.cx); await settle();
  assert.deepEqual(shownTalk(p, 3).read.entries.map(e => e.body), ["old"]);
  const run = app.exec;
  let release;
  app.exec = async (cmd, args, o) => {
    if (!release && args.some(a => a.includes("issueOrPullRequest("))) { const answer = run(cmd, args, o); await new Promise(r => { release = r; }); return answer; }
    return run(cmd, args, o);
  };
  app.issues = [node(3, { updatedAt: "2026-03-01" })];
  p.panel.fetched = 0; await p.tick();
  assert.ok(shownTalk(p, 3).loading, "the second read is held open");
  p.panel.copyForAgent(p.panel.issues[0], p.cx);
  assert.match(app.copied, /\(conversation not loaded\)/);
  assert.doesNotMatch(app.copied, /old/);
  release(); await settle();
});
