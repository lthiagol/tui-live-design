import type { CellGrid } from "./cells.js";
import type { SpecDiff } from "./diff.js";
import type { CellRect, TuiNode } from "./spec.js";

/**
 * Pure geometry + lookup helpers for the browser canvas (xterm.js screen with
 * an overlay layer on top). No DOM: everything here is unit-tested.
 */

export interface CellSize {
  w: number;
  h: number;
}

/** element id owning cell (x, y) of the grid on screen; null for empty
 * space (root) and for any cell outside the grid */
export function ownerAt(grid: CellGrid, x: number, y: number): string | null {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (x < 0 || y < 0 || x >= grid.cols || y >= grid.rows) return null;
  return grid.owner[y * grid.cols + x] ?? null;
}

export function findNode(root: TuiNode, id: string): TuiNode | null {
  if (root.id === id) return root;
  for (const child of root.children ?? []) {
    const hit = findNode(child, id);
    if (hit) return hit;
  }
  return null;
}

/** the rect of node `id`, or null when it is not in the tree */
export function nodeRect(root: TuiNode, id: string): CellRect | null {
  return findNode(root, id)?.rect ?? null;
}

/** pointer offset (visual px from the screen's top-left, post-transform) →
 * cell, dividing by the SCALED cell size; clamped into [0, cols-1]×[0, rows-1] */
export function cellFromPoint(
  offX: number,
  offY: number,
  cell: CellSize,
  scale: number,
  cols: number,
  rows: number,
): { cx: number; cy: number } {
  const clamp = (v: number, max: number) => (Number.isFinite(v) ? Math.min(Math.max(0, v), Math.max(0, max - 1)) : 0);
  return {
    cx: clamp(Math.floor(offX / (cell.w * scale)), cols),
    cy: clamp(Math.floor(offY / (cell.h * scale)), rows),
  };
}

/** numbered selection outlines, in pick order; ids missing from the tree are
 * skipped, and the others keep their pick-order number (matching the chips) */
export function selectionBadges(root: TuiNode, ids: string[]): { id: string; n: number; rect: CellRect }[] {
  return ids.flatMap((id, i) => {
    const rect = nodeRect(root, id);
    return rect ? [{ id, n: i + 1, rect }] : [];
  });
}

/** rects to flash for a revision diff: added wins over changed */
export function flashRects(root: TuiNode, diff: Pick<SpecDiff, "added" | "changed">): { id: string; cls: "flash-added" | "flash-changed"; rect: CellRect }[] {
  const kind = new Map<string, "flash-added" | "flash-changed">();
  for (const id of diff.changed) kind.set(id, "flash-changed");
  for (const id of diff.added) kind.set(id, "flash-added");
  return [...kind].flatMap(([id, cls]) => {
    const rect = nodeRect(root, id);
    return rect ? [{ id, cls, rect }] : [];
  });
}

/** one pin per annotated node (root included), at its top-right cell */
export function annotationPins(root: TuiNode): { id: string; note: string; x: number; y: number }[] {
  const out: { id: string; note: string; x: number; y: number }[] = [];
  const walk = (n: TuiNode) => {
    if (n.annotation) {
      out.push({ id: n.id, note: n.annotation, x: n.rect.x + Math.max(0, n.rect.w - 1), y: n.rect.y });
    }
    for (const c of n.children ?? []) walk(c);
  };
  walk(root);
  return out;
}

/** hover tooltip for the element under the pointer: its own annotation, or
 * root's when the pointer is over empty space (owner null) */
export function hoverNote(root: TuiNode, owner: string | null): string {
  if (owner === null) return root.annotation ?? "";
  return findNode(root, owner)?.annotation ?? "";
}

/** cell rect → CSS absolute-position declarations at the given cell size */
export function cssRect(r: CellRect, cell: CellSize): string {
  const px = (n: number) => Math.round(n * 100) / 100;
  return `left:${px(r.x * cell.w)}px;top:${px(r.y * cell.h)}px;width:${px(r.w * cell.w)}px;height:${px(r.h * cell.h)}px`;
}
