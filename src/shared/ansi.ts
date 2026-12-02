import { safeGlyph, type Cell, type CellGrid } from "./cells.js";

/**
 * CellGrid → the escape stream a real TUI would write to its terminal:
 * truecolor SGR, emitted only when the style changes. Pure; used for
 * terminal-faithful previews.
 */

/** CSS rgb values for the validator's named colours (validate.ts COLOR_NAMES). */
const NAMED: Record<string, [number, number, number]> = {
  black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], green: [0, 128, 0],
  blue: [0, 0, 255], yellow: [255, 255, 0], orange: [255, 165, 0], purple: [128, 0, 128],
  pink: [255, 192, 203], brown: [165, 42, 42], gray: [128, 128, 128], grey: [128, 128, 128],
  cyan: [0, 255, 255], magenta: [255, 0, 255], silver: [192, 192, 192], gold: [255, 215, 0],
  teal: [0, 128, 128], navy: [0, 0, 128], maroon: [128, 0, 0], olive: [128, 128, 0],
  lime: [0, 255, 0], aqua: [0, 255, 255], fuchsia: [255, 0, 255],
  lightgray: [211, 211, 211], lightgrey: [211, 211, 211], darkgray: [169, 169, 169],
  darkgrey: [169, 169, 169], lightblue: [173, 216, 230], darkred: [139, 0, 0],
  darkgreen: [0, 100, 0],
};

/**
 * Colour → [r,g,b], or null for the terminal default (`transparent`, `none`,
 * or anything unrecognised). Hex may be #rgb, #rgba, #rrggbb or #rrggbbaa
 * (alpha ignored).
 */
export function toRgb(colour: string): [number, number, number] | null {
  const c = colour.trim().toLowerCase();
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(c);
  if (m) {
    const h = m[1]!;
    if (h.length <= 4) return [0, 1, 2].map((i) => parseInt(h[i]! + h[i]!, 16)) as [number, number, number];
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
  }
  return NAMED[c] ?? null;
}

function colourCode(colour: string, fg: boolean): string {
  const rgb = toRgb(colour);
  if (!rgb) return fg ? "39" : "49";
  return `${fg ? 38 : 48};2;${rgb.join(";")}`;
}

interface Pen {
  fg: string;
  bg: string;
  bold: boolean;
  dim: boolean;
}

export function gridToAnsi(grid: CellGrid, opts: { home?: boolean } = {}): string {
  let out = (opts.home ?? true) ? "\x1b[H" : "";
  for (let y = 0; y < grid.rows; y++) {
    let pen: Pen | null = null; // unknown at row start
    for (let x = 0; x < grid.cols; x++) {
      const c: Cell = grid.cells[y * grid.cols + x]!;
      const codes: string[] = [];
      if (pen && ((pen.bold && !c.bold) || (pen.dim && !c.dim))) {
        // switching an attribute off: reset, then re-establish everything
        codes.push("0");
        pen = null;
      }
      if (!pen) {
        if (c.bold) codes.push("1");
        if (c.dim) codes.push("2");
        codes.push(colourCode(c.fg, true), colourCode(c.bg, false));
      } else {
        if (c.bold && !pen.bold) codes.push("1");
        if (c.dim && !pen.dim) codes.push("2");
        if (c.fg !== pen.fg) codes.push(colourCode(c.fg, true));
        if (c.bg !== pen.bg) codes.push(colourCode(c.bg, false));
      }
      if (codes.length) out += `\x1b[${codes.join(";")}m`;
      pen = { fg: c.fg, bg: c.bg, bold: c.bold, dim: c.dim };
      out += safeGlyph(c.ch); // defense in depth: hand-built grids too
    }
    out += "\x1b[0m";
    if (y < grid.rows - 1) out += "\r\n";
  }
  return out;
}
