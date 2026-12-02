/**
 * Structural diff between two specs, keyed by node id. The client uses it to
 * highlight what a revision touched. Pure: no DOM, no server state.
 */

import type { TuiNode, TuiSpec } from "./spec.js";
import { themeByName } from "./themes.js";

export interface SpecDiff {
  /** ids present only in `next` */
  added: string[];
  /** ids in both whose own fields differ (children are compared separately) */
  changed: string[];
  /** ids present only in `prev` */
  removed: string[];
  /** term size, theme or boxDrawing differ */
  specLevel: boolean;
}

export function changedNodeIds(prev: TuiSpec, next: TuiSpec): SpecDiff {
  const before = indexNodes(prev.root);
  const after = indexNodes(next.root);
  const diff: SpecDiff = {
    added: [],
    changed: [],
    removed: [],
    specLevel: specLevelChanged(prev, next),
  };
  for (const [id, node] of after) {
    const old = before.get(id);
    if (!old) diff.added.push(id);
    else if (nodeChanged(old, node)) diff.changed.push(id);
  }
  for (const id of before.keys()) {
    if (!after.has(id)) diff.removed.push(id);
  }
  return diff;
}

function indexNodes(root: TuiNode): Map<string, TuiNode> {
  const out = new Map<string, TuiNode>();
  const walk = (node: TuiNode) => {
    out.set(node.id, node);
    for (const child of node.children ?? []) walk(child);
  };
  walk(root);
  return out;
}

/** Own fields only: a child's add/remove/change is reported on the child itself. */
function nodeChanged(a: TuiNode, b: TuiNode): boolean {
  return (
    a.kind !== b.kind ||
    a.title !== b.title ||
    a.content !== b.content ||
    !!a.focused !== !!b.focused ||
    a.annotation !== b.annotation ||
    a.customHtml !== b.customHtml ||
    !sameValue(a.rect, b.rect) ||
    !sameValue(a.data, b.data) ||
    !sameValue(a.style ?? {}, b.style ?? {})
  );
}

function specLevelChanged(a: TuiSpec, b: TuiSpec): boolean {
  return (
    a.term.cols !== b.term.cols ||
    a.term.rows !== b.term.rows ||
    themeByName(a.theme) !== themeByName(b.theme) ||
    (a.boxDrawing === true) !== (b.boxDrawing === true)
  );
}

/** Deep equality for plain JSON-like values; keys with undefined values count as absent. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const keysA = Object.keys(ra).filter((k) => ra[k] !== undefined);
  const keysB = Object.keys(rb).filter((k) => rb[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => sameValue(ra[k], rb[k]));
}
