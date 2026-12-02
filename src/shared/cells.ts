import type { CellRect, TuiNode, TuiSpec } from "./spec.js";
import { themeByName } from "./themes.js";

/**
 * Cell-buffer renderer: the spec painted onto a terminal grid — characters,
 * colours and attributes per cell, plus a hit map (cell → owning element id).
 * Every server-side picture (preview.txt, the PNG screenshot) is derived from
 * this one grid, so they cannot drift apart.
 *
 * Width: each code point occupies exactly one cell (Nerd Font Mono glyphs and
 * box-drawing are single width). Known limitation: East-Asian wide chars and
 * emoji are also rendered as one cell, unlike a real terminal.
 */

export interface ThemeColors {
  bg: string;
  fg: string;
  border: string;
  accent: string;
  dim: string;
}

export interface Cell {
  /** exactly one code point */
  ch: string;
  fg: string;
  bg: string;
  bold: boolean;
  dim: boolean;
}

export interface CellGrid {
  cols: number;
  rows: number;
  /** row-major, length cols*rows */
  cells: Cell[];
  /** element id per cell (deepest node whose rect contains it); root → null */
  owner: (string | null)[];
}

interface Resolved {
  fg: string;
  bg: string;
  bold: boolean;
  dim: boolean;
}

interface Clip {
  x0: number;
  y0: number;
  x1: number; // exclusive
  y1: number; // exclusive
}

// --- box-drawing junctions (table-driven) ---------------------------------
/**
 * Neutralise control characters before they reach a cell: TAB → space, any
 * other C0 (U+0000–U+001F), DEL or C1 (U+007F–U+009F) → U+FFFD. Keeps
 * ESC/CSI/OSC etc. out of every grid consumer (canvas, PNG, preview, ANSI).
 */
export function safeGlyph(ch: string): string {
  if (ch === "\t") return " ";
  return /^[\x00-\x1f\x7f-\x9f]$/u.test(ch) ? "\uFFFD" : ch;
}

// Each box char = a set of arms (U, D, L, R) and a weight. Drawing a border
// char over an existing one of the same weight unions the arms; mixed
// weights fall back to the newer char.

const U = 1, D = 2, L = 4, R = 8;
const SINGLE: Record<number, string> = {
  [L | R]: "─", [U | D]: "│", [R | D]: "┌", [L | D]: "┐", [U | R]: "└", [U | L]: "┘",
  [U | D | R]: "├", [U | D | L]: "┤", [L | R | D]: "┬", [L | R | U]: "┴", [U | D | L | R]: "┼",
};
const DOUBLE: Record<number, string> = {
  [L | R]: "═", [U | D]: "║", [R | D]: "╔", [L | D]: "╗", [U | R]: "╚", [U | L]: "╝",
  [U | D | R]: "╠", [U | D | L]: "╣", [L | R | D]: "╦", [L | R | U]: "╩", [U | D | L | R]: "╬",
};
const ARMS = new Map<string, { arms: number; double: boolean }>();
for (const [k, ch] of Object.entries(SINGLE)) ARMS.set(ch, { arms: Number(k), double: false });
for (const [k, ch] of Object.entries(DOUBLE)) ARMS.set(ch, { arms: Number(k), double: true });

/** Merge a box char drawn over an existing char into the proper junction. */
export function mergeBox(existing: string, incoming: string): string {
  const a = ARMS.get(existing);
  const b = ARMS.get(incoming);
  if (!a || !b || a.double !== b.double) return incoming;
  return (b.double ? DOUBLE : SINGLE)[a.arms | b.arms] ?? incoming;
}

// --- renderer --------------------------------------------------------------

export function renderToCells(spec: TuiSpec, opts: { theme?: ThemeColors } = {}): CellGrid {
  const theme = opts.theme ?? themeByName(spec.theme).colors;
  const { cols, rows } = spec.term;
  const cells: Cell[] = Array.from({ length: cols * rows }, () => ({
    ch: " ", fg: theme.fg, bg: theme.bg, bold: false, dim: false,
  }));
  const owner: (string | null)[] = Array(cols * rows).fill(null);
  const box = spec.boxDrawing ? DOUBLE : SINGLE;

  const inClip = (c: Clip, x: number, y: number) => x >= c.x0 && x < c.x1 && y >= c.y0 && y < c.y1;

  /** write a string, one code point per cell, clipped */
  const put = (c: Clip, x: number, y: number, s: string, st: Omit<Resolved, "bg">) => {
    let gx = x;
    for (const ch of s) {
      if (inClip(c, gx, y)) {
        const cell = cells[y * cols + gx]!;
        cell.ch = safeGlyph(ch);
        cell.fg = st.fg;
        cell.bold = st.bold;
        cell.dim = st.dim;
      }
      gx++;
    }
  };

  /** write a border char, merging junctions with existing border chars */
  const putBox = (c: Clip, x: number, y: number, ch: string, fg: string) => {
    if (!inClip(c, x, y)) return;
    const cell = cells[y * cols + x]!;
    cell.ch = safeGlyph(mergeBox(cell.ch, ch));
    cell.fg = fg;
    cell.bold = false;
    cell.dim = false;
  };

  const drawBox = (c: Clip, r: CellRect, fg: string) => {
    const { x, y, w, h } = r;
    if (w < 2 || h < 2) return false;
    const hz = box[L | R]!, vt = box[U | D]!;
    putBox(c, x, y, box[R | D]!, fg);
    putBox(c, x + w - 1, y, box[L | D]!, fg);
    putBox(c, x, y + h - 1, box[U | R]!, fg);
    putBox(c, x + w - 1, y + h - 1, box[U | L]!, fg);
    for (let i = 1; i < w - 1; i++) {
      putBox(c, x + i, y, hz, fg);
      putBox(c, x + i, y + h - 1, hz, fg);
    }
    for (let j = 1; j < h - 1; j++) {
      putBox(c, x, y + j, vt, fg);
      putBox(c, x + w - 1, y + j, vt, fg);
    }
    return true;
  };

  /** `ring`: a boxed node's own rect; its border ring keeps existing chars so junctions still merge */
  const fill = (c: Clip, bg: string, id: string | null, ring: CellRect | null) => {
    for (let y = c.y0; y < c.y1; y++) {
      for (let x = c.x0; x < c.x1; x++) {
        const cell = cells[y * cols + x]!;
        if (bg !== "") {
          const onRing = ring !== null && (x === ring.x || x === ring.x + ring.w - 1 || y === ring.y || y === ring.y + ring.h - 1);
          if (!onRing) cell.ch = " ";
          cell.bg = bg;
        }
        owner[y * cols + x] = id;
      }
    }
  };

  const len = (s: string) => Array.from(s).length;

  const drawNode = (node: TuiNode, parent: Resolved, pclip: Clip) => {
    const st: Resolved = {
      fg: node.style?.fg ?? parent.fg,
      bg: node.style?.bg ?? parent.bg,
      bold: node.style?.bold ?? parent.bold,
      dim: node.style?.dim ?? parent.dim,
    };
    let clip = pclip;
    if (node.kind !== "root") {
      const { x, y, w, h } = node.rect;
      clip = {
        x0: Math.max(pclip.x0, x),
        y0: Math.max(pclip.y0, y),
        x1: Math.min(pclip.x1, x + w),
        y1: Math.min(pclip.y1, y + h),
      };
      // statusbar always fills; others only when they set their own bg
      // the ring is only kept when drawBox will actually draw a border
      const boxed = (node.kind === "panel" || (node.kind === "input" && h > 1)) && w >= 2 && h >= 2;
      fill(clip, node.style?.bg !== undefined || node.kind === "statusbar" ? st.bg : "", node.id, boxed ? node.rect : null);

      switch (node.kind) {
        case "panel":
          if (drawBox(clip, node.rect, theme.border) && node.title) {
            put(clip, x + 2, y, node.title, { fg: theme.accent, bold: st.bold, dim: st.dim });
          }
          break;
        case "button": {
          const label = node.title ?? node.content ?? "";
          // don't double-bracket labels that already carry their own brackets
          const inner = label.startsWith("[") || label.endsWith("]") ? label : `[ ${label} ]`;
          const sx = x + Math.max(0, Math.floor((w - len(inner)) / 2));
          const sy = y + Math.floor((h - 1) / 2);
          put(clip, sx, sy, inner, { fg: node.style?.fg ?? theme.accent, bold: true, dim: st.dim });
          break;
        }
        case "input": {
          const title = node.title ?? ">";
          const caret = { fg: st.fg, bold: false, dim: false };
          if (h === 1) {
            put(clip, x, y, title, { fg: theme.accent, bold: st.bold, dim: st.dim });
            if (node.focused) put(clip, x + len(title) + 1, y, "▏", caret);
          } else if (drawBox(clip, node.rect, theme.dim)) {
            put(clip, x + 2, y, title, { fg: theme.accent, bold: st.bold, dim: st.dim });
            if (node.focused) put(clip, x + 2, y + Math.min(h - 1, Math.max(1, Math.floor((h - 1) / 2))), "▏", caret);
          }
          break;
        }
        case "grid": {
          const colsData = node.data?.columns ?? [];
          const rowsData = node.data?.rows ?? [];
          if (colsData.length > 0) {
            const colX = (ci: number) => x + Math.floor((w * ci) / colsData.length);
            colsData.forEach((c, ci) => put(clip, colX(ci) + 1, y + 1, c, { fg: theme.dim, bold: true, dim: false }));
            for (let i = 1; i < w - 1; i++) put(clip, x + i, y + 2, box[L | R]!, { fg: theme.border, bold: false, dim: false });
            rowsData.forEach((row, ri) => {
              row.forEach((cell, ci) => put(clip, colX(ci) + 1, y + 3 + ri, cell, st));
            });
          }
          break;
        }
        default:
          // text, statusbar: content lines left-aligned, clipped, no wrapping
          if (node.content) {
            node.content.split("\n").forEach((line, li) => put(clip, x, y + li, line, st));
          }
      }
    }
    for (const child of node.children ?? []) drawNode(child, st, clip);
  };

  drawNode(
    spec.root,
    { fg: theme.fg, bg: theme.bg, bold: false, dim: false },
    { x0: 0, y0: 0, x1: cols, y1: rows },
  );
  return { cols, rows, cells, owner };
}

export function cellAt(grid: CellGrid, x: number, y: number): Cell | undefined {
  if (x < 0 || y < 0 || x >= grid.cols || y >= grid.rows) return undefined;
  return grid.cells[y * grid.cols + x];
}

/** Rows joined by \n, trailing spaces trimmed per row. */
export function gridToText(grid: CellGrid): string {
  const out: string[] = [];
  for (let y = 0; y < grid.rows; y++) {
    let row = "";
    for (let x = 0; x < grid.cols; x++) row += grid.cells[y * grid.cols + x]!.ch;
    out.push(row.trimEnd());
  }
  return out.join("\n");
}
