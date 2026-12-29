// Mermaid diagrams in the Markdown preview. markdown-images.mjs cuts a closed top-level ```mermaid
// fence into a `{ type: "mermaid", source }` block; this module draws each source with pele
// (Obsidian's Mermaid renderer, pure JS: no browser, no Node), stages the SVG as the editor's SVG
// preview does (preview.js), and keeps the result per document until its sources change.
//
// pele's SVG styles everything through CSS custom properties (`var(--pele-fg, #1f1f1f)`), which
// Herdr's SVG renderer does not resolve: drawn as they come, every shape is black. `themed()`
// replaces each one with a theme color, so the diagram follows the theme and draws.
import { render } from "./pele.js";
import { discard, readTextPreview } from "./preview.js";

const documents = new WeakMap();
const MAX_DIAGRAMS = 32;

// pele's names, by the Herdr theme color each one takes.
const COLORS = {
  bg: "background", fg: "foreground", muted: "muted", line: "foreground",
  surface: "raised", "surface-alt": "hover", border: "border", accent: "accent",
};

// `#rrggbbaa` to `#rrggbb`: an SVG fill takes no alpha in its hex.
const opaque = color => typeof color === "string" && /^#[0-9a-f]{8}$/i.test(color) ? color.slice(0, 7) : color;

export function colorsOf(theme) {
  return Object.fromEntries(Object.entries(COLORS).map(([name, key]) => [name, opaque(theme?.[key])]).filter(([, c]) => c));
}

// The SVG with every var() replaced: pele's own properties by `colors` (else their fallback), the
// root's private ones (`--_fg: var(--pele-fg, …)`) by what they resolve to. The declarations go,
// and `rx` written as CSS becomes the attribute Herdr reads.
export function themed(svg, colors) {
  const root = /<svg\b[^>]*?\sstyle="([^"]*)"/.exec(svg)?.[1] ?? "";
  const own = {};
  for (const [, name, value] of root.matchAll(/(--[\w-]+):([^;]+)/g)) own[name] = value.trim();
  const VAR = /var\((--[\w-]+)(?:,([^()]*))?\)/g;
  const resolve = (text, depth = 0) => text.replace(VAR, (_, name, fallback) => {
    if (name.startsWith("--pele-")) return colors[name.slice(7)] ?? (fallback ?? "").trim();
    if (depth > 4 || !(name in own)) return (fallback ?? "").trim();
    return resolve(own[name], depth + 1);
  });
  return resolve(svg)
    .replace(/--[\w-]+:[^;"]+;?/g, "")
    .replace(/style="rx:([\d.]+)px"/g, 'rx="$1"');
}

function stateOf(doc) {
  let state = documents.get(doc);
  if (!state) documents.set(doc, state = { entries: new Map(), colors: null, running: false });
  return state;
}

// The diagrams the document shows now: a new source is drawn, one no longer there is dropped.
// `colors` from theme(): a change of theme draws them all again.
export function prepareDiagrams(doc, sources, colors, cx) {
  const state = stateOf(doc);
  const wanted = new Set(sources.slice(0, MAX_DIAGRAMS));
  const key = JSON.stringify(colors);
  const old = [];
  for (const [source, entry] of state.entries) {
    if (wanted.has(source) && state.colors === key) continue;
    if (entry.media?.dir) old.push(entry.media.dir);
    state.entries.delete(source);
  }
  state.colors = key;
  for (const source of wanted) if (!state.entries.has(source)) state.entries.set(source, { media: null, error: null });
  if (old.length) cx.spawn(async cx => { await cx.sleep(0); for (const dir of old) await discard(dir); }, { owner: null });
  pump(doc, state, colors, cx);
}

function pump(doc, state, colors, cx) {
  if (state.running) return;
  state.running = true;
  cx.spawn(async cx => {
    try {
      for (;;) {
        const next = [...state.entries].find(([, e]) => !e.media && !e.error && !e.busy);
        if (!next || documents.get(doc) !== state) return;
        const [source, entry] = next;
        entry.busy = true;
        // One diagram a step: Herdr stops a task step after 500 ms (the slowest real one took 21).
        await cx.sleep(0);
        try {
          const svg = themed(render(source, { fontFamily: "sans-serif" }).svg, colors);
          const media = await readTextPreview("svg", null, null, svg);
          if (state.entries.get(source) === entry && documents.get(doc) === state) entry.media = media;
          else await discard(media.dir);
        } catch (e) {
          entry.error = String(e?.message ?? e).split("\n")[0].slice(0, 200);
        }
        entry.busy = false;
        cx.notify();
      }
    } finally { state.running = false; }
  });
}

// What the preview draws for a source: `{ asset, width, height }`, `{ error }`, or null while it is
// being drawn (the fence shows as code meanwhile).
export function diagramFor(doc, source) {
  const entry = documents.get(doc)?.entries.get(source);
  if (!entry) return null;
  if (entry.error) return { error: entry.error };
  if (!entry.media) return null;
  const { asset, width, height } = entry.media;
  return { asset, width, height };
}

export async function closeDiagrams(doc) {
  const state = documents.get(doc);
  if (!state) return;
  documents.delete(doc);
  for (const entry of state.entries.values()) if (entry.media?.dir) await discard(entry.media.dir);
}
