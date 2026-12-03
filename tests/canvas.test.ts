import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  annotationPins,
  cellFromPoint,
  cssRect,
  findNode,
  flashRects,
  hoverNote,
  nodeRect,
  ownerAt,
  selectionBadges,
} from "../src/shared/canvas.js";
import { renderToCells } from "../src/shared/cells.js";
import type { TuiNode, TuiSpec } from "../src/shared/spec.js";

const root: TuiNode = {
  id: "root",
  kind: "root",
  rect: { x: 0, y: 0, w: 20, h: 6 },
  children: [
    {
      id: "panel",
      kind: "panel",
      rect: { x: 0, y: 0, w: 10, h: 6 },
      annotation: "main list",
      children: [{ id: "btn", kind: "button", title: "ok", rect: { x: 2, y: 2, w: 6, h: 1 }, annotation: "primary" }],
    },
    { id: "status", kind: "statusbar", content: "hi", rect: { x: 10, y: 5, w: 10, h: 1 } },
  ],
};
const spec: TuiSpec = { version: 1, term: { cols: 20, rows: 6 }, root };

describe("ownerAt (hit test on the grid on screen)", () => {
  const grid = renderToCells(spec);
  it("returns the deepest owner", () => {
    expect(ownerAt(grid, 3, 2)).toBe("btn");
    expect(ownerAt(grid, 0, 0)).toBe("panel");
    expect(ownerAt(grid, 12, 5)).toBe("status");
  });
  it("empty space (root) → null", () => {
    expect(ownerAt(grid, 15, 1)).toBeNull();
  });
  it("out of range → null", () => {
    expect(ownerAt(grid, -1, 0)).toBeNull();
    expect(ownerAt(grid, 0, -1)).toBeNull();
    expect(ownerAt(grid, 20, 0)).toBeNull();
    expect(ownerAt(grid, 0, 6)).toBeNull();
    expect(ownerAt(grid, 1.5, 0)).toBeNull();
    expect(ownerAt(grid, Number.NaN, 0)).toBeNull();
  });
});

describe("node lookup", () => {
  it("finds nested nodes and their rects", () => {
    expect(findNode(root, "btn")?.title).toBe("ok");
    expect(nodeRect(root, "status")).toEqual({ x: 10, y: 5, w: 10, h: 1 });
    expect(nodeRect(root, "nope")).toBeNull();
  });
});

describe("selectionBadges", () => {
  it("numbers in pick order and skips missing ids without renumbering", () => {
    expect(selectionBadges(root, ["status", "gone", "btn"])).toEqual([
      { id: "status", n: 1, rect: { x: 10, y: 5, w: 10, h: 1 } },
      { id: "btn", n: 3, rect: { x: 2, y: 2, w: 6, h: 1 } },
    ]);
  });
});

describe("flashRects", () => {
  it("added wins over changed; missing ids dropped", () => {
    const out = flashRects(root, { added: ["btn"], changed: ["btn", "panel", "gone"] });
    expect(out).toEqual([
      { id: "btn", cls: "flash-added", rect: { x: 2, y: 2, w: 6, h: 1 } },
      { id: "panel", cls: "flash-changed", rect: { x: 0, y: 0, w: 10, h: 6 } },
    ]);
  });
});

describe("annotationPins", () => {
  it("one pin per annotated node, at its top-right cell", () => {
    expect(annotationPins(root)).toEqual([
      { id: "panel", note: "main list", x: 9, y: 0 },
      { id: "btn", note: "primary", x: 7, y: 2 },
    ]);
  });
  it("root gets a pin at the terminal's top-right corner", () => {
    const withRootNote = { ...root, annotation: "overall" };
    expect(annotationPins(withRootNote)).toEqual([
      { id: "root", note: "overall", x: 19, y: 0 },
      { id: "panel", note: "main list", x: 9, y: 0 },
      { id: "btn", note: "primary", x: 7, y: 2 },
    ]);
  });
});

describe("hoverNote", () => {
  const withRootNote = { ...root, annotation: "overall" };
  it("owner's annotation, root's on empty space", () => {
    expect(hoverNote(withRootNote, "btn")).toBe("primary");
    expect(hoverNote(withRootNote, null)).toBe("overall");
    expect(hoverNote(withRootNote, "status")).toBe("");
    expect(hoverNote(root, null)).toBe("");
    expect(hoverNote(root, "gone")).toBe("");
  });
});

describe("cellFromPoint", () => {
  const cell = { w: 10, h: 20 };
  it("divides by the scaled cell size", () => {
    expect(cellFromPoint(25, 45, cell, 1, 80, 24)).toEqual({ cx: 2, cy: 2 });
    expect(cellFromPoint(25, 45, cell, 0.5, 80, 24)).toEqual({ cx: 5, cy: 4 });
  });
  it("clamps into the grid", () => {
    expect(cellFromPoint(-3, -1, cell, 1, 80, 24)).toEqual({ cx: 0, cy: 0 });
    expect(cellFromPoint(800, 480, cell, 1, 80, 24)).toEqual({ cx: 79, cy: 23 });
  });
  it("degenerate input never yields NaN", () => {
    expect(cellFromPoint(5, 5, { w: 0, h: 0 }, 1, 80, 24)).toEqual({ cx: 0, cy: 0 });
    expect(cellFromPoint(Number.NaN, 5, cell, 1, 80, 24).cx).toBe(0);
  });
});

describe("cssRect", () => {
  it("positions in px at the cell size, rounded to 0.01", () => {
    expect(cssRect({ x: 1, y: 2, w: 3, h: 1 }, { w: 9.6012, h: 19 })).toBe(
      "left:9.6px;top:38px;width:28.8px;height:19px",
    );
  });
});

describe("annotation pin CSS", () => {
  // the star must stay inside its cell: #term has overflow: hidden, so an
  // outward offset clips it (review2 D5)
  const css = readFileSync(path.join(process.cwd(), "public/style.css"), "utf8");
  const rule = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    expect(start).toBeGreaterThanOrEqual(0);
    return css.slice(start, css.indexOf("}", start));
  };
  it("the star has no outward offset from its cell", () => {
    const star = rule(".annotation-pin::after");
    expect(star).not.toMatch(/(top|right|bottom|left):\s*-/);
    expect(star).toMatch(/inset:\s*0/);
  });
  it("the pin sizes its star from the cell", () => {
    expect(rule(".annotation-pin")).toMatch(/container-type:\s*size/);
    expect(rule(".annotation-pin::after")).toMatch(/font-size:\s*80cqmin/);
  });
});
