import { describe, it, expect } from "vitest";
import { describeSize, guideBoxes } from "../src/shared/terminals.js";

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
    // 195x67 and 159x67 both clip to 100x67 in a 100x70 terminal
    const boxes = guideBoxes(100, 70);
    const merged = boxes.filter((b) => b.cols === 100 && b.rows === 67);
    expect(merged).toEqual([{ cols: 100, rows: 67, labels: ["195×67", "159×67"] }]);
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

describe("describeSize (make measure)", () => {
  it("names the matching preset for an exact size", () => {
    expect(describeSize(80, 24)).toBe("80×24  (= VT100 (default))");
    expect(describeSize(195, 67)).toBe("195×67  (= iPad landscape (Moshi))");
  });

  it("falls back to the nearest preset by |dcols| + |drows|", () => {
    // 142x47 is 10 cols + 4 rows (14) from the 132x43 VT preset, nearer than any other
    expect(describeSize(142, 47)).toBe("142×47  (no preset; nearest: VT 132-col 132×43)");
  });

  it("breaks nearest-preset ties by preset order", () => {
    // 68x24 is 12 away from both 60x20 and 80x24: the earlier preset wins
    expect(describeSize(68, 24)).toBe("68×24  (no preset; nearest: small split 60×20)");
    // 80x26 is 1 away from 80x25 and 2 from 80x24: no tie
    expect(describeSize(80, 26)).toBe("80×26  (no preset; nearest: console 80×25)");
  });
});
