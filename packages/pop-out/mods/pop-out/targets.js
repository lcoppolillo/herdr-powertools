// What a pop-out window shows and where its data comes from. No `herdr` import: main.js passes in
// what Herdr said (focused(), panes(), spaces(), layout(), the editor's shown files), so node tests
// every rule here.

export const EDITOR_TAB = "pop-out:editor";
export const SIZE = { width: 1000, height: 760 };
export const BAR = 30;

// The kinds a window can hold. Each one was tried in a Herdr window (0.1.21):
// - file-editor follows the tab in its props; a window's copy gets a tab of its own and is told
//   which file to open through `file-editor.open`.
// - file-explorer follows the focused terminal by itself.
// - git-panel refreshes only while its layout block is on screen, unless `root` pins its folder
//   (its own provision for windows), so a window's copy always gets one.
// - issues reads only while its layout block is on screen, unless `root` pins its folder (as
//   git-panel's), so a window's copy gets one.
// Search stays out: it was not tried.
export const KINDS = {
  editor: { mod: "file-editor", title: "Editor" },
  files: { mod: "file-explorer", title: "Files" },
  git: { mod: "git-panel", title: "Git" },
  issues: { mod: "issues", title: "Issues" },
};
const BY_MOD = Object.fromEntries(Object.entries(KINDS).map(([kind, k]) => [k.mod, kind]));

export function find(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The mod the side panel shows now: null when the layout has no panel or it is hidden.
export function panelMod(tree) {
  const panel = find(tree, "panel");
  if (!panel || panel.hidden) return null;
  const stack = find(panel, "panel-body");
  const shown = stack?.children?.find(c => c.id === stack.active) ?? stack?.children?.find(c => !c.hidden);
  return shown?.content?.mod ?? null;
}

// The folder a window's Git follows: the focused terminal's, else (a mod pane focused) the tab's
// first terminal's, else the space's. As git-panel's own location(), without its memory.
export function folderOf(focus, allPanes, allSpaces) {
  const space = (allSpaces ?? []).find(s => s.active) ?? null;
  const pane = focus?.pane ? (allPanes ?? []).find(p => p.pane === focus.pane) : null;
  const tab = pane?.tab ?? focus?.tab;
  const terminal = (allPanes ?? []).find(p => p.tab === tab && p.terminal && p.cwd);
  const cwd = (pane && !pane.mod ? pane.cwd : null) || focus?.cwd || terminal?.cwd || space?.folder || null;
  return { cwd, on: space?.machine ?? null };
}

// The file the focused tab's editor shows (file-editor keeps them in shared `file-editor.shown`,
// by tab), or null.
export function editorFile(focus, shown) {
  const file = focus?.tab ? shown?.[focus.tab] : null;
  return typeof file?.path === "string" ? { path: file.path, on: file.on ?? null } : null;
}

// What `toggle` pops out: the editor when an editor pane has the keyboard, else what the side panel
// shows. `{ kind }`, or `{ unsupported: mod }` for a panel that can't float, or null for nothing.
export function choose(focus, allPanes, tree) {
  const pane = focus?.pane ? (allPanes ?? []).find(p => p.pane === focus.pane) : null;
  if (pane?.mod === KINDS.editor.mod) return { kind: "editor" };
  const mod = panelMod(tree);
  if (!mod) return null;
  return BY_MOD[mod] ? { kind: BY_MOD[mod] } : { unsupported: mod };
}

const base = path => (path ?? "").replace(/\/+$/, "").split("/").pop() ?? "";

// The window for a kind: a bar (this mod, with the window's key) over the panel's own mod.
export function windowSpec(kind, { folder = null, file = null } = {}) {
  const k = KINDS[kind];
  if (!k) throw new Error(`Unknown pop-out kind: ${kind}`);
  const key = `pop-out:${kind}`;
  const props = kind === "editor" ? { tab: EDITOR_TAB }
    : (kind === "git" || kind === "issues") && folder?.cwd ? { root: folder.cwd, on: folder.on ?? null }
    : undefined;
  // Git names its repository in its own header (it may pick one below the folder): the bar does not.
  const detail = kind === "editor" ? base(file?.path) : "";
  const title = detail ? `${k.title} · ${detail}` : k.title;
  return {
    kind: "window", key, width: SIZE.width, height: SIZE.height,
    layout: { type: "column", children: [
      { type: "block", size: { px: BAR }, content: { mod: "pop-out", props: { bar: key, title } } },
      { type: "block", content: props ? { mod: k.mod, props } : { mod: k.mod } },
    ] },
  };
}
