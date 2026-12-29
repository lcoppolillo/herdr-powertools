// Pop Out: opens the editor, Files, Git or Issues in a window of its own, bigger than the side panel and
// movable. One mod, three roles, told apart by props:
//
//   { keys: true }   the layout's 0 px block: takes the shortcuts and the palette's commands
//                    (toggle, editor, files, git, issues) through nextCommand().
//   { bar: <key> }   the window's title bar: its title and a close button. Presses elsewhere on it
//                    drag the window (Herdr's rule for windows); Esc doesn't close a window.
//   (opened alone)   `mod.open pop-out`: does what `toggle` does once, then closes itself.
//
// A window is one key per kind (`pop-out:git`…): Herdr remembers where it was dropped, and opening
// the key again replaces it. The ids of the open ones are kept in shared `pop-out.windows`, by key,
// so the same command closes a window it opened. A layout switch closes windows without telling:
// a stale id there costs one press that closes nothing.
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, closeOverlay, focused, layout, nextCommand, notify, openOverlay, panes, props, setShared, shared, spaces, theme } from "herdr";
import * as T from "./targets.js";

const WINDOWS = "pop-out.windows";
const SHOWN = "file-editor.shown", OPEN = "file-editor.open";

function close(key) {
  const all = { ...(shared(WINDOWS) ?? {}) };
  const id = all[key];
  delete all[key];
  setShared(WINDOWS, all);
  if (id) try { closeOverlay(id); } catch { /* already gone: a layout switch closed it */ }
  return Boolean(id);
}

// Opens the window of a kind, or closes it when it is open.
function toggle(kind) {
  const key = `pop-out:${kind}`;
  if (close(key)) return;
  const focus = focused();
  const folder = T.folderOf(focus, panes(), spaces());
  const file = kind === "editor" ? T.editorFile(focus, shared(SHOWN)) : null;
  // Asked before the window opens: the window's editor reads it on its first draw.
  if (file) setShared(OPEN, { tab: T.EDITOR_TAB, path: file.path, on: file.on, at: Date.now() });
  const id = openOverlay(T.windowSpec(kind, { folder, file }));
  setShared(WINDOWS, { ...(shared(WINDOWS) ?? {}), [key]: id });
}

// `toggle`: the editor when one has the keyboard, else what the side panel shows.
function front() {
  const pick = T.choose(focused(), panes(), layout());
  if (pick?.kind) return toggle(pick.kind);
  notify({
    title: "Nothing to pop out",
    body: pick?.unsupported ? `${pick.unsupported} can't open in a window yet.` : "Focus an editor or open Files, Git or Issues in the side panel.",
    level: "info", timeout: 4000,
  });
}

function command(name) {
  if (name === "toggle") return front();
  if (T.KINDS[name]) return toggle(name);
}

export default class PopOut extends View {
  init(_props, cx) {
    const p = props();
    this.bar = typeof p?.bar === "string" ? p.bar : null;
    this.title = typeof p?.title === "string" ? p.title : "";
    this.own = p?.overlay ?? null; // kept now: after this, props() may answer for another copy
    if (this.bar || checking()) return;
    if (p?.keys) {
      cx.spawn(async () => { for (;;) command(await nextCommand()); });
      return;
    }
    // Opened as an overlay by mod.open: one go, then gone.
    const overlay = p?.overlay;
    try { front(); } finally { if (overlay) closeOverlay(overlay); }
  }

  render() {
    if (!this.bar) return div();
    const t = theme(), key = this.bar;
    return h_flex().id("pop-out-bar").size_full().px(10).gap(8).items_center()
      .bg(t.chrome).border_b_1().border_color(t.border).text_size(12.5)
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(this.title))
      .child(div().id("pop-out-close").size(22).flex_none().flex().items_center().justify_center().rounded(6)
        .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
        .tooltip("Close")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => { if (!close(key) && this.own) closeOverlay(this.own); })
        .child(svg("mods/workspace-chrome/x.svg").size(12)));
  }
}
