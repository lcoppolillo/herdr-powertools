// node --test packages/file-editor/mods/file-editor/markdown-mermaid.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { render } from "./pele.js";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";

const { themed, colorsOf } = functionsFrom(new URL("./markdown-mermaid.js", import.meta.url), {}, ["themed", "colorsOf"]);

test("themed() leaves no var() in pele's SVG and paints it with the theme's colors", () => {
  const svg = render("flowchart LR\n  A[Start] --> B{Ok?}\n  B -->|yes| C[Done]").svg;
  assert.match(svg, /var\(--/);
  const out = themed(svg, { fg: "#d6d6d6", line: "#c8c8c8", surface: "#2b2d31", border: "#6b6f76" });
  assert.doesNotMatch(out, /var\(|--_|--pele-/);
  assert.match(out, /#d6d6d6/);
  assert.match(out, /#2b2d31/);
});

test("a color the theme lacks takes pele's own fallback", () => {
  const out = themed('<svg style="--_c:var(--pele-accent,#5b7bd5)" fill="var(--_c)"></svg>', {});
  assert.equal(out, '<svg style="" fill="#5b7bd5"></svg>');
});

test("theme colors map to pele's names, without alpha", () => {
  const colors = colorsOf({ background: "#1e1f22ff", foreground: "#ffffff", raised: "#2b2d31", hover: "#33363b", border: "#444444", accent: "#5b9bd5", muted: "#888888" });
  assert.deepEqual(JSON.parse(JSON.stringify(colors)), { bg: "#1e1f22", fg: "#ffffff", muted: "#888888", line: "#ffffff", surface: "#2b2d31", "surface-alt": "#33363b", border: "#444444", accent: "#5b9bd5" });
});
