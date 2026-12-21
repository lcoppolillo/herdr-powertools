// node --test packages/pop-out/mods/pop-out/targets.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as T from "./targets.js";

// The panel as layouts/herdr-powertools.json has it, with what Herdr's clicks change.
const tree = ({ hidden = false, active = "files" } = {}) => ({ id: "root", children: [
  { id: "main", content: { tab: "active" } },
  { id: "panel", hidden, children: [{ id: "panel-body", type: "stack", active, children: [
    { id: "files", content: { mod: "file-explorer" } },
    { id: "changes", content: { mod: "git-panel" } },
    { id: "search", content: { mod: "project-search" } },
  ] }] },
] });
const terminal = (pane, tab, cwd) => ({ pane, tab, terminal: `t-${pane}`, cwd });
const editorPane = (pane, tab) => ({ pane, tab, terminal: null, mod: "file-editor", cwd: null });

test("an editor with the keyboard wins over the side panel", () => {
  const panes = [editorPane("p1", "a")];
  assert.deepEqual(T.choose({ tab: "a", pane: "p1" }, panes, tree()), { kind: "editor" });
});

test("otherwise the panel's shown child picks the kind, and a hidden panel picks nothing", () => {
  const focus = { tab: "a", pane: "p1" }, panes = [terminal("p1", "a", "/work/app")];
  assert.deepEqual(T.choose(focus, panes, tree({ active: "changes" })), { kind: "git" });
  assert.deepEqual(T.choose(focus, panes, tree({ active: "search" })), { unsupported: "project-search" });
  assert.equal(T.choose(focus, panes, tree({ hidden: true })), null);
});

test("Git's folder is the focused terminal's, else the tab's terminal's, else the space's", () => {
  const spaces = [{ active: true, folder: "/work", machine: null }];
  const panes = [terminal("p1", "a", "/work/app"), editorPane("p2", "a"), terminal("p3", "b", "/work/lib")];
  assert.equal(T.folderOf({ tab: "b", pane: "p3", cwd: "/work/lib" }, panes, spaces).cwd, "/work/lib");
  assert.equal(T.folderOf({ tab: "a", pane: "p2" }, panes, spaces).cwd, "/work/app");
  assert.equal(T.folderOf({ tab: "c", pane: null }, [], spaces).cwd, "/work");
  assert.equal(T.folderOf({ tab: "a", pane: "p1" }, panes, [{ active: true, machine: "box" }]).on, "box");
});

test("the editor window opens the file the focused tab's editor shows", () => {
  const shown = { a: { path: "/work/app/README.md", on: null } };
  assert.deepEqual(T.editorFile({ tab: "a" }, shown), { path: "/work/app/README.md", on: null });
  assert.equal(T.editorFile({ tab: "b" }, shown), null);
});

test("a window is a bar over the panel's mod, and Git's copy is pinned to the folder", () => {
  const git = T.windowSpec("git", { folder: { cwd: "/work/app", on: null } });
  assert.equal(git.kind, "window");
  assert.equal(git.key, "pop-out:git");
  const [bar, body] = git.layout.children;
  assert.deepEqual(bar.content, { mod: "pop-out", props: { bar: "pop-out:git", title: "Git" } });
  assert.deepEqual(body.content, { mod: "git-panel", props: { root: "/work/app", on: null } });
  const editor = T.windowSpec("editor", { file: { path: "/work/app/README.md" } });
  assert.deepEqual(editor.layout.children[1].content, { mod: "file-editor", props: { tab: T.EDITOR_TAB } });
  assert.equal(editor.layout.children[0].content.props.title, "Editor · README.md");
  assert.deepEqual(T.windowSpec("files").layout.children[1].content, { mod: "file-explorer" });
});

test("Issues pops out pinned to the folder", () => {
  const spec = T.windowSpec("issues", { folder: { cwd: "/r", on: "vps" } });
  assert.equal(spec.key, "pop-out:issues");
  const [bar, body] = spec.layout.children;
  assert.deepEqual(bar.content, { mod: "pop-out", props: { bar: "pop-out:issues", title: "Issues" } });
  assert.deepEqual(body.content, { mod: "issues", props: { root: "/r", on: "vps" } });
});

test("the panel on Issues picks the issues kind", () => {
  const withIssues = { id: "root", children: [{ id: "panel", children: [{ id: "panel-body", type: "stack", active: "issues", children: [
    { id: "issues", content: { mod: "issues" } },
  ] }] }] };
  assert.deepEqual(T.choose({ tab: "a", pane: null }, [], withIssues), { kind: "issues" });
});
