// What the panel opens over itself, each this mod again:
//   Menu     a container's right-click menu, a popup with props { menu: { panel, on, id, name, label,
//            state, ports } }. `label` is the name as it is shown (hide names), `ports` the
//            addresses that can be opened.
//   Confirm  the question before Remove, a dialog with props { remove: { panel, on, id, label, origin } }
// ↑/↓ move, Enter runs, Esc closes. Drawn like Herdr's own menu and dialogs.
// `refocus` beside them: the keyboard opened it, and the list takes the keyboard back when it
// closes, but not after a click beside it (main.js, close()).
// The clipboard and the browser are used here. What runs Docker is left for the panel, as a request
// it takes on its next draw.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, theme, shared, setShared } from "herdr";
import { isStopped } from "./data.js";
import * as C from "./controls.js";

const MOD = "containers";
const KEY = "containers.request";
// A request older than this was left for a panel that closed before taking it.
const FRESH = 10000;
const ROW = 31;
const ICON = {
  logs: C.chrome("file-text"), shell: C.chrome("terminal"), start: `mods/${MOD}/start.svg`, stop: `mods/${MOD}/stop.svg`,
  restart: `mods/${MOD}/refresh.svg`, copy: `mods/${MOD}/copy.svg`, open: `mods/${MOD}/open.svg`, remove: `mods/${MOD}/remove.svg`,
};

// A panel's name for its requests: there may be several panels, each with a menu of its own.
export const token = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// Leave something for a panel to do: { panel, on, id, op, refocus }.
export function request(r) {
  const now = Date.now(), pending = {};
  for (const [panel, entry] of Object.entries(shared(KEY) ?? {})) {
    if (entry?.panel === panel && now - entry.at < FRESH) pending[panel] = entry;
  }
  pending[r.panel] = { ...r, at: now };
  setShared(KEY, pending);
}

export const waiting = (panel) => Boolean(shared(KEY)?.[panel]);

// A request belongs to one panel. Another panel may have its own.
export function take(panel) {
  const pending = shared(KEY), request = pending?.[panel];
  if (!request) return null;
  const rest = { ...pending };
  delete rest[panel];
  setShared(KEY, Object.keys(rest).length ? rest : null);
  return Date.now() - request.at < FRESH ? request : null;
}

// What can be done with a container in a state: [op, label, the list's key for it]. The card of an
// unfolded container has the same as buttons.
export function actions(c) {
  const stopped = isStopped(c);
  return [
    ["logs", "Logs", "L"],
    c.state === "running" && ["shell", "Shell", "S"],
    stopped ? ["start", "Start"] : ["stop", "Stop"],
    !stopped && ["restart", "Restart"],
    stopped && ["remove", "Remove…"],
  ].filter(Boolean);
}

const PORTS = 5; // the most addresses in the menu: the card has them all

// Rows: { label, icon, key?, act(cx), rule? (a line above) } and { section } (a heading, not a
// choice). `away`: the panel does it, and gives the keyboard to the list or to what the choice opens.
export function rows(m) {
  if (!m?.id) return [];
  const ask = (op) => ({ away: true, act: () => request({ panel: m.panel, on: m.on, id: m.id, op, refocus: props()?.refocus === true }) });
  const all = actions(m).map(([op, label, key], k) => ({ label, icon: op, key, rule: op === "remove" || k > 0 && (op === "start" || op === "stop"), ...ask(op) }));
  const remove = all.at(-1).icon === "remove" ? [all.pop()] : [];
  return [
    { section: m.label },
    ...all,
    ...(m.ports ?? []).slice(0, PORTS).map((url, k) => ({ label: `Open ${url.replace(/^http:\/\//, "")}`, icon: "open", rule: k === 0, act: (cx) => cx.open_url(url) })),
    { label: "Copy name", icon: "copy", key: "C", rule: true, act: (cx) => cx.write_to_clipboard(m.name) },
    { label: "Copy ID", icon: "copy", act: (cx) => cx.write_to_clipboard(m.id) },
    ...remove,
  ];
}

export class Menu {
  init(cx) {
    this.at = 0;
    this.back = true; // whether the list takes the keyboard back when this closes
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  render() {
    const t = theme(), p = props() ?? {};
    const list = rows(p.menu), choices = list.filter((r) => r.act);
    const choose = (r, cx) => {
      this.back = !r.away;
      closeOverlay(p.overlay);
      // The browser may refuse an address: nothing more to do about it here.
      try { r.act(cx); } catch (e) { console.log(`containers: ${r.label} failed: ${e?.message ?? e}`); }
    };
    const draw = (r, k) => v_flex().flex_none()
      .when(Boolean(r.rule), (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
      .child(r.section !== undefined
        ? div().px(8).pt(3).pb(4).text_size(11).text_color(t.dim).truncate().child(r.section)
        : h_flex().id(`mi-${k}`).h(ROW).px(8).gap(9).rounded(7).items_center().text_color(t.foreground)
          .when(choices[this.at] === r, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => choose(r, cx))
          .child(svg(ICON[r.icon]).size(14).flex_none().text_color(t.muted))
          .child(div().flex_1().min_w(0).truncate().child(r.label))
          .when(Boolean(r.key), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(r.key))));
    return v_flex().id("menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      // A click beside the menu, which then closes: the keyboard is for what was clicked. Escape and
      // Cmd+W close it too, and Herdr tells the menu of neither. A press that closes the menu does so
      // at once. When the menu is still there a step later, the press was for something above it, such
      // as a notification.
      .on_mouse_down_out((_e, cx) => {
        this.back = false;
        cx.timer.after(0, () => { this.back = true; });
      })
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % choices.length;
        else if (e.key === "up") this.at = (this.at + choices.length - 1) % choices.length;
        else if (e.key === "enter") { if (choices[this.at]) choose(choices[this.at], cx); }
        else if (e.key === "escape") closeOverlay(p.overlay);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(list.map(draw));
  }
}

export class Confirm {
  init(cx) {
    this.back = true;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  render() {
    const t = theme(), p = props() ?? {}, c = p.remove;
    const close = () => closeOverlay(p.overlay);
    const yes = () => {
      this.back = false;
      close();
      request({ panel: c.panel, on: c.on, id: c.id, op: "removed", refocus: p.refocus === true });
    };
    return v_flex().id("remove").track_focus(this.handle).size_full().min_h(0).p(18).gap(12).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "enter" && !e.is_held) yes();
        else if (e.key === "escape") close();
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().text_color(t.foreground).child(`Remove ${c.label}?`))
        .child(C.esc(t, close)))
      .child(div().id("remove-text").flex_1().min_h(0).overflow_y_scroll().whitespace_normal().text_color(t.muted)
        .child(`${c.origin} What it wrote outside its volumes is lost, and so are its logs. Its volumes stay.`))
      .child(h_flex().justify_end().gap(8)
        .child(C.button(t, "no", "Cancel", close))
        .child(C.button(t, "yes", "Remove", yes, { kind: "red" })));
  }
}
