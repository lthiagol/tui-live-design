import { describe, it, expect } from "vitest";
import { guideBoxes } from "../src/shared/terminals.js";

describe("guideBoxes (size guides)", () => {
  it("at 80x24 draws only the smaller presets, clipped, largest first", () => {
    expect(guideBoxes(80, 24)).toEqual([
      { cols: 60, rows: 20, labels: ["60×20"] },
      { cols: 45, rows: 24, labels: ["45×30"] }, // phone portrait: clipped in rows
      { cols: 40, rows: 15, labels: ["40×15"] },
    ]);
  });

  it("skips the current size and presets equal or larger in both dimensions", () => {
    const labels = guideBoxes(80, 24).flatMap((b) => b.labels);
    expect(labels).not.toContain("80×24");
    // 80x25 (rows larger), 90x24 (cols larger), 100x30 (both larger) are not drawn
    for (const l of ["80×25", "90×24", "100×30"]) expect(labels).not.toContain(l);
  });

  it("returns nothing when the terminal is the smallest preset", () => {
    expect(guideBoxes(40, 15)).toEqual([]);
  });

  it("merges presets that clip to the same box into one entry", () => {
    // 200x60 and 100x60 both clip to 100x60 in a 100x70 terminal
    const boxes = guideBoxes(100, 70);
    const merged = boxes.filter((b) => b.cols === 100 && b.rows === 60);
    expect(merged).toEqual([{ cols: 100, rows: 60, labels: ["200×60", "100×60"] }]);
    const keys = boxes.map((b) => `${b.cols}x${b.rows}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("never returns a box larger than the terminal", () => {
    for (const [cols, rows] of [
      [80, 24],
      [100, 70],
      [150, 50],
      [200, 60],
    ]) {
      for (const b of guideBoxes(cols, rows)) {
        expect(b.cols).toBeLessThanOrEqual(cols);
        expect(b.rows).toBeLessThanOrEqual(rows);
        expect(b.cols >= 1 && b.rows >= 1).toBe(true);
      }
    }
  });
});
