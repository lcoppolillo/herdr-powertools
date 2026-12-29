// Run the Containers panel under node: its own modules, with stand-ins for Herdr's and for Docker.
// The window, folder, layout and containers are the test's (`app`). No container is read or touched.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const mod = new URL("../../packages/containers/mods/containers/", import.meta.url);
const app = globalThis.containersApp = {};
export { app };

const element = globalThis.containersElement = () => {
  const el = new Proxy(function () {}, {
    get: (_t, k) => k === Symbol.toPrimitive ? () => "" : (...a) => {
      if (k === "id") el[Symbol.for("id")] = app.last = a[0];
      if (k === "child" && typeof a[0] === "string") app.texts.push(a[0]);
      if (k === "tooltip") app.texts.push(a[0]);
      if (k === "accessibility_label") app.texts.push(a[0]);
      if (k === "when" && a[0]) a[1](el);
      return el;
    },
    apply: () => element(),
  });
  return el;
};

globalThis.localStorage = { data: new Map(), getItem(k) { return this.data.get(k) ?? null; }, setItem(k, v) { this.data.set(k, v); } };
export const stored = globalThis.localStorage;

const dir = mkdtempSync(join(tmpdir(), "containers-"));
writeFileSync(join(dir, "herdr.mjs"), `
const a = globalThis.containersApp;
export const run = (...args) => { a.commands.push(args); }, openOverlay = spec => { a.commands.push(["overlay", spec]); }, closeOverlay = id => { a.commands.push(["close", id]); };
export const spaces = () => [{ id: "s1", active: true, folder: a.folder, machine: a.machine, tabs: a.tabs }], panes = () => [], focused = () => null;
export const exec = (...args) => a.exec(...args), hc = async args => { a.commands.push(["hc", args]); return a.hc(args); }, notify = spec => { a.commands.push(["notify", spec]); };
export const shared = name => a.shared[name], setShared = (name, value) => { a.shared[name] = value; }, layoutOptions = () => ({});
export const theme = () => new Proxy({}, { get: () => "#000000" }), props = () => a.props, keys = () => [];
export const window = () => ({ visible: a.visible, active: a.active, platform: a.platform }), layout = () => a.layout, checking = () => false;
export const nextCommand = () => new Promise(done => { a.command = done; });
`);
writeFileSync(join(dir, "kit.mjs"), `
export class View {}
const e = globalThis.containersElement;
export const div = e, svg = e, v_flex = e, h_flex = e, Scrollbar = { vertical: e }, Input = e(), Textarea = e();
const control = { new: () => e() };
export const Button = control, Checkbox = control, Radio = control, ScrollHandle = { new: e };
export const InputState = { new: () => { let value = ""; const on = {}; return { value: () => value, set_value(v) { value = v; }, on(name, f) { on[name] = f; }, focus() {}, blur() {}, is_focused: () => false, release() {} }; } };
`);
const files = ["data.js", "alias.js", "controls.js", "menu.js", "main.js"];
for (const name of files) {
  let text = readFileSync(new URL(name, mod), "utf8").replace('from "herdr"', 'from "./herdr.mjs"').replace(/from "gpui-(kit|base)"/g, 'from "./kit.mjs"');
  for (const other of files) text = text.replace(`"./${other}"`, `"./${other.replace(".js", ".mjs")}"`);
  writeFileSync(join(dir, name.replace(".js", ".mjs")), text);
}
export const menu = await import(pathToFileURL(join(dir, "menu.mjs")));
const { default: Containers } = await import(pathToFileURL(join(dir, "main.mjs")));
rmSync(dir, { recursive: true, force: true });

export const settle = async () => { for (let k = 0; k < 6; k++) await new Promise((r) => setTimeout(r, 0)); };
export const id = (n) => String(n).padStart(64, "0");

// The right panel's part of a layout, in the sheet.
export const tree = ({ hidden = false, active = "containers" } = {}) => ({ type: "row", children: [{ id: "sheet", type: "row", children: [
  { id: "panel", type: "column", hidden, children: [{ id: "panel-body", type: "stack", active, children: [
    { id: "files", type: "block" }, { id: "containers", type: "block", content: { mod: "containers" } }] }] }] }] });

// A container as `docker ps` answers it: running, in no stack, unless said.
export const box = (n, name, more = {}) => ({ id: id(n), name, image: "redis:7", state: "running", status: "Up 3 minutes", ports: "", stack: "", folder: "", service: "", tc: "", session: "", ...more });

// A panel in a fresh window. `app.boxes` are the machine's containers, `app.fail(args)` a failure's
// stderr or null, and `app.hold` a promise every command waits for. `ran()` lists the Docker
// commands since it was last asked, `draw()` renders and gives every text drawn, `tick()` is the
// panel's timer.
export async function open(state = {}) {
  stored.data.clear();
  Object.assign(app, { folder: "/w/shop", machine: null, tabs: [], visible: true, active: true, platform: "linux", layout: tree(), shared: {}, props: null, boxes: [],
    commands: [], programs: [], texts: [], urls: [], copied: null, fail: () => null, hold: null, hcFails: null, focus: null, draws: 0 }, state);
  app.exec = async (cmd, args, { on } = {}) => {
    app.programs.push([cmd, args[0], ...(args[0] === "ps" ? [] : args.slice(1))].join(" ") + (on ? ` @${on}` : ""));
    const boxes = app.boxes, error = app.fail(args);
    await app.hold;
    if (error instanceof Error) throw error;
    return error ? { code: 1, stdout: "", stderr: error } : { code: 0, stdout: args[0] === "ps" ? boxes.map((b) => JSON.stringify(b)).join("\n") : args.at(-1), stderr: "" };
  };
  // Herdr sees the new terminal and makes its tab, with the machine's name before the id.
  app.hc = (args) => {
    if (app.hcFails) return { code: 1, stdout: "", stderr: app.hcFails };
    const tab = args.find((a) => a.startsWith("herdr.tab=")).slice(10);
    app.tabs = [...app.tabs, { id: app.machine ? `${app.machine}/${tab}` : tab, name: String(app.tabs.length + 1) }];
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const cx = app.cx = { notify() { app.draws++; }, bind_keys() {}, open_url(url) { app.urls.push(url); }, write_to_clipboard(text) { app.copied = text; }, stop_propagation() {},
    sleep: async () => {}, spawn(f) { f(cx); },
    focus_handle: () => { const h = { focus() { app.focus = h; }, is_focused: () => app.focus === h }; return h; },
    timer: { every(_ms, f) { app.tick = () => f(cx); }, after() {} } };
  const panel = new Containers();
  panel.init({}, cx);
  const draw = async () => { app.texts = []; panel.render(cx); const texts = app.texts; await settle(); return texts; };
  await draw(); await settle();
  return { panel, cx, draw, ran: () => app.programs.splice(0), tick: async () => { app.tick(); await settle(); },
    // Choose something in the menu or in the question before Remove, as menu.js leaves it.
    ask: async (n, op, on = app.machine) => { menu.request({ panel: panel.panelId, on, id: id(n), op, refocus: false }); await draw(); await settle(); },
    key: (name) => panel.listKey({ key: name, modifiers: {} }, cx) };
}
