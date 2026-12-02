import { describe, it, expect } from "vitest";
import { changedNodeIds } from "../src/shared/diff.js";
import type { TuiNode, TuiSpec } from "../src/shared/spec.js";

function makeSpec(): TuiSpec {
  return {
    version: 1,
    term: { cols: 80, rows: 24 },
    root: {
      id: "root",
      kind: "root",
      rect: { x: 0, y: 0, w: 80, h: 24 },
      children: [
        {
          id: "box",
          kind: "panel",
          rect: { x: 0, y: 0, w: 40, h: 10 },
          title: " Box ",
          children: [
            { id: "inner", kind: "text", rect: { x: 2, y: 2, w: 10, h: 1 }, content: "hi" },
          ],
        },
        { id: "btn", kind: "button", rect: { x: 1, y: 12, w: 10, h: 1 }, title: "[ go ]" },
      ],
    },
  };
}

/** Deep copy, so each case can mutate `next` without touching `prev`. */
function clone(spec: TuiSpec): TuiSpec {
  return structuredClone(spec);
}

function find(spec: TuiSpec, id: string): TuiNode {
  const walk = (n: TuiNode): TuiNode | undefined => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) {
      const hit = walk(c);
      if (hit) return hit;
    }
    return undefined;
  };
  const node = walk(spec.root);
  if (!node) throw new Error(`no node ${id}`);
  return node;
}

const EMPTY = { added: [], changed: [], removed: [], specLevel: false };

describe("changedNodeIds", () => {
  it("reports nothing for identical specs", () => {
    expect(changedNodeIds(makeSpec(), makeSpec())).toEqual(EMPTY);
  });

  it("reports nested nodes added to next", () => {
    const next = clone(makeSpec());
    find(next, "box").children!.push({ id: "new", kind: "text", rect: { x: 2, y: 4, w: 4, h: 1 } });
    const d = changedNodeIds(makeSpec(), next);
    expect(d.added).toEqual(["new"]);
    expect(d.removed).toEqual([]);
    // the parent gained a child; its own fields did not change
    expect(d.changed).toEqual([]);
  });

  it("reports nodes removed from prev", () => {
    const next = clone(makeSpec());
    next.root.children = next.root.children!.filter((n) => n.id !== "btn");
    const d = changedNodeIds(makeSpec(), next);
    expect(d.removed).toEqual(["btn"]);
    expect(d.added).toEqual([]);
    expect(d.changed).toEqual([]);
  });

  it("reports a removed child without marking its parent changed", () => {
    const next = clone(makeSpec());
    find(next, "box").children = [];
    const d = changedNodeIds(makeSpec(), next);
    expect(d.removed).toEqual(["inner"]);
    expect(d.changed).toEqual([]);
  });

  it.each<[string, (n: TuiNode) => void]>([
    ["kind", (n) => (n.kind = "button")],
    ["title", (n) => (n.title = " Other ")],
    ["content", (n) => (n.content = "bye")],
    ["data", (n) => (n.data = { columns: ["a"], rows: [["1"]] })],
    ["style", (n) => (n.style = { fg: "red" })],
    ["focused", (n) => (n.focused = true)],
    ["annotation", (n) => (n.annotation = "check spacing")],
  ])("reports a change to %s on the node itself", (_field, mutate) => {
    const next = clone(makeSpec());
    mutate(find(next, "inner"));
    const d = changedNodeIds(makeSpec(), next);
    expect(d.changed).toEqual(["inner"]);
    expect(d.added).toEqual([]);
    expect(d.removed).toEqual([]);
  });

  it("ignores customHtml now that the field is gone from the spec", () => {
    const next = clone(makeSpec());
    (find(next, "inner") as unknown as Record<string, unknown>).customHtml = "<b>x</b>";
    expect(changedNodeIds(makeSpec(), next).changed).toEqual([]);
  });

  it("reports a move (rect change) as changed", () => {
    const next = clone(makeSpec());
    find(next, "btn").rect = { x: 5, y: 12, w: 10, h: 1 };
    const d = changedNodeIds(makeSpec(), next);
    expect(d.changed).toEqual(["btn"]);
  });

  it("reports a rect size change as changed", () => {
    const next = clone(makeSpec());
    find(next, "btn").rect.w = 12;
    expect(changedNodeIds(makeSpec(), next).changed).toEqual(["btn"]);
  });

  it("treats equal style objects as unchanged, whatever the key order", () => {
    const prev = makeSpec();
    prev.root.children![1]!.style = { fg: "#fff", bold: true };
    const next = clone(prev);
    next.root.children![1]!.style = { bold: true, fg: "#fff" };
    expect(changedNodeIds(prev, next)).toEqual(EMPTY);
  });

  it("treats an undefined-valued key as absent", () => {
    const prev = makeSpec();
    prev.root.children![1]!.style = { fg: "#fff" };
    const next = clone(prev);
    find(next, "btn").style = { fg: "#fff", bold: undefined };
    find(next, "btn").focused = false;
    expect(changedNodeIds(prev, next)).toEqual(EMPTY);
  });

  it("treats a missing style and an empty style as the same", () => {
    const next = clone(makeSpec());
    find(next, "btn").style = {};
    expect(changedNodeIds(makeSpec(), next)).toEqual(EMPTY);
  });

  it("still detects a changed style value inside a same-shape object", () => {
    const prev = makeSpec();
    prev.root.children![1]!.style = { fg: "#fff" };
    const next = clone(prev);
    next.root.children![1]!.style = { fg: "#000" };
    expect(changedNodeIds(prev, next).changed).toEqual(["btn"]);
  });

  it("detects a changed grid row", () => {
    const prev = makeSpec();
    prev.root.children!.push({
      id: "grid",
      kind: "grid",
      rect: { x: 0, y: 14, w: 40, h: 4 },
      data: { columns: ["a", "b"], rows: [["1", "2"]] },
    });
    const next = clone(prev);
    next.root.children![2]!.data!.rows[0]![1] = "3";
    expect(changedNodeIds(prev, next).changed).toEqual(["grid"]);
  });

  it("ignores child reordering alone", () => {
    const prev = makeSpec();
    const next = clone(prev);
    next.root.children!.reverse();
    expect(changedNodeIds(prev, next)).toEqual(EMPTY);
  });

  it("treats a reparent with an unchanged rect as no change", () => {
    const prev = makeSpec();
    const next = clone(prev);
    const inner = find(next, "box").children!.pop()!;
    next.root.children!.push(inner);
    const d = changedNodeIds(prev, next);
    expect(d.added).toEqual([]);
    expect(d.removed).toEqual([]);
    expect(d.changed).toEqual([]);
  });

  it("flags specLevel on term size change", () => {
    const next = clone(makeSpec());
    next.term = { cols: 100, rows: 24 };
    expect(changedNodeIds(makeSpec(), next)).toEqual({ ...EMPTY, specLevel: true });
  });

  it("flags specLevel on a theme change", () => {
    const next = clone(makeSpec());
    next.theme = "nord";
    expect(changedNodeIds(makeSpec(), next).specLevel).toBe(true);
  });

  it("does not flag specLevel when theme is only spelled out", () => {
    const next = clone(makeSpec());
    next.theme = "tokyonight"; // undefined theme means tokyonight
    expect(changedNodeIds(makeSpec(), next)).toEqual(EMPTY);
  });

  it("flags specLevel on boxDrawing change, not on boxDrawing false vs unset", () => {
    const next = clone(makeSpec());
    next.boxDrawing = false;
    expect(changedNodeIds(makeSpec(), next).specLevel).toBe(false);
    next.boxDrawing = true;
    expect(changedNodeIds(makeSpec(), next).specLevel).toBe(true);
  });

  it("does not flag specLevel for target changes", () => {
    const next = clone(makeSpec());
    next.target = "ratatui";
    expect(changedNodeIds(makeSpec(), next)).toEqual(EMPTY);
  });
});
