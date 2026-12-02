import type { TuiSpec } from "./spec.js";
import { renderToCells, type Cell, type ThemeColors } from "./cells.js";
import { themeByName } from "./themes.js";

export type { ThemeColors } from "./cells.js";

/**
 * Deterministic spec → SVG renderer, drawn from the cell grid
 * (shared/cells.ts) so it matches preview.txt exactly. Runs server-side with
 * no browser: used for the get_screenshot MCP tool (rasterized to PNG) and
 * the export bundle's preview.png.
 */

export const DEFAULT_THEME: ThemeColors = {
  bg: "#24283b",
  fg: "#c0caf5",
  border: "#414868",
  accent: "#7aa2f7",
  dim: "#565f89",
};

const CW = 10; // cell width, px
const CH = 18; // cell height, px
const FONT = "JetBrainsMono Nerd Font Mono, Menlo, Monaco, DejaVu Sans Mono, monospace";
const BASELINE = 13; // text baseline within a cell

function esc(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Escape for attribute context — colors come from the spec, so escape defensively (H2). */
function attr(s: string): string {
  return esc(s);
}

const sameText = (a: Cell, b: Cell) => a.fg === b.fg && a.bold === b.bold && a.dim === b.dim;

export function renderSpecToSvg(
  spec: TuiSpec,
  opts: { theme?: ThemeColors; scale?: number } = {},
): string {
  const theme = opts.theme ?? themeByName(spec.theme).colors;
  const scale = opts.scale ?? 2;
  const grid = renderToCells(spec, { theme });
  const w = grid.cols * CW;
  const h = grid.rows * CH;
  const bgs: string[] = [];
  const texts: string[] = [];

  for (let y = 0; y < grid.rows; y++) {
    const row = grid.cells.slice(y * grid.cols, (y + 1) * grid.cols);
    // background: one <rect> per horizontal run of equal bg (theme bg is the canvas)
    for (let x = 0; x < row.length; ) {
      let e = x + 1;
      while (e < row.length && row[e]!.bg === row[x]!.bg) e++;
      if (row[x]!.bg !== theme.bg) {
        bgs.push(`<rect x="${x * CW}" y="${y * CH}" width="${(e - x) * CW}" height="${CH}" fill="${attr(row[x]!.bg)}"/>`);
      }
      x = e;
    }
    // text: one <text> per contiguous same-style run, each glyph placed on its cell
    for (let x = 0; x < row.length; ) {
      let e = x + 1;
      while (e < row.length && sameText(row[e]!, row[x]!)) e++;
      let s = x;
      let t = e;
      while (s < t && row[s]!.ch === " ") s++;
      while (t > s && row[t - 1]!.ch === " ") t--;
      if (s < t) {
        const c = row[s]!;
        const xs = Array.from({ length: t - s }, (_, i) => (s + i) * CW).join(" ");
        const chars = row.slice(s, t).map((k) => k.ch).join("");
        texts.push(
          `<text xml:space="preserve" x="${xs}" y="${y * CH + BASELINE}" fill="${attr(c.fg)}" font-family="${FONT}" font-size="14"` +
            `${c.bold ? ' font-weight="700"' : ""}${c.dim ? ' fill-opacity="0.6"' : ""}>${esc(chars)}</text>`,
        );
      }
      x = e;
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w * scale}" height="${h * scale}" viewBox="0 0 ${w} ${h}">` +
    `<rect width="${w}" height="${h}" fill="${attr(theme.bg)}"/>` +
    bgs.join("") +
    texts.join("") +
    `</svg>`
  );
}
