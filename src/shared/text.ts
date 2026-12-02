import type { TuiSpec } from "./spec.js";
import { gridToText, renderToCells } from "./cells.js";

/**
 * Plain-text renderer: the cell grid (shared/cells.ts) without colours — the
 * "what it looks like" artifact for PRs/READMEs (preview.txt). Lossy by
 * design: the spec (design.json) remains the source of truth.
 */
export function renderSpecToText(spec: TuiSpec): string {
  return gridToText(renderToCells(spec));
}
