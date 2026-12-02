import { describe, expect, it } from "vitest";
import { gridToAnsi, toRgb } from "../src/shared/ansi.js";
import type { Cell, CellGrid } from "../src/shared/cells.js";
import { gridToText, renderToCells } from "../src/shared/cells.js";
import { validateSpec } from "../src/server/validate.js";
import type { TuiSpec } from "../src/shared/spec.js";

const cell = (ch: string, o: Partial<Cell> = {}): Cell => ({
  ch, fg: "#ffffff", bg: "#000000", bold: false, dim: false, ...o,
});
const grid = (rows: Cell[][]): CellGrid => ({
  cols: rows[0]!.length,
  rows: rows.length,
  cells: rows.flat(),
  owner: rows.flat().map(() => null),
});
const E = "\x1b[";

describe("toRgb", () => {
  it("parses hex forms", () => {
    expect(toRgb("#fff")).toEqual([255, 255, 255]);
    expect(toRgb("#f00a")).toEqual([255, 0, 0]);
    expect(toRgb("#7aa2f7")).toEqual([122, 162, 247]);
    expect(toRgb("#7AA2F780")).toEqual([122, 162, 247]);
  });
  it("maps named colours; transparent/none → default", () => {
    expect(toRgb("red")).toEqual([255, 0, 0]);
    expect(toRgb("darkgreen")).toEqual([0, 100, 0]);
    expect(toRgb("lightgrey")).toEqual([211, 211, 211]);
    expect(toRgb("transparent")).toBeNull();
    expect(toRgb("none")).toBeNull();
  });
});

describe("gridToAnsi", () => {
  it("emits SGR only when style changes, with truecolor values", () => {
    const out = gridToAnsi(grid([[cell("a"), cell("b"), cell("c", { fg: "#102030" })]]), { home: false });
    expect(out).toBe(`${E}38;2;255;255;255;48;2;0;0;0mab${E}38;2;16;32;48mc${E}0m`);
  });
  it("turns bold/dim on, and resets before turning them off", () => {
    const out = gridToAnsi(
      grid([[cell("a"), cell("b", { bold: true }), cell("c", { bold: true, dim: true }), cell("d")]]),
      { home: false },
    );
    expect(out).toBe(
      `${E}38;2;255;255;255;48;2;0;0;0ma${E}1mb${E}2mc${E}0;38;2;255;255;255;48;2;0;0;0md${E}0m`,
    );
  });
  it("named and default colours", () => {
    const out = gridToAnsi(grid([[cell("x", { fg: "red", bg: "transparent" })]]), { home: false });
    expect(out).toBe(`${E}38;2;255;0;0;49mx${E}0m`);
    const out2 = gridToAnsi(grid([[cell("x", { fg: "none", bg: "navy" })]]), { home: false });
    expect(out2).toBe(`${E}39;48;2;0;0;128mx${E}0m`);
  });
  it("separates rows with reset + CRLF (none after the last) and homes by default", () => {
    const out = gridToAnsi(grid([[cell("a")], [cell("b")]]));
    const sgr = `${E}38;2;255;255;255;48;2;0;0;0m`;
    expect(out).toBe(`${E}H${sgr}a${E}0m\r\n${sgr}b${E}0m`);
  });
  it("writes supplementary-plane glyphs intact", () => {
    const g = "\u{F0001}";
    const out = gridToAnsi(grid([[cell(g), cell("z")]]), { home: false });
    expect(out).toContain(`${g}z`);
  });
});

describe("control characters are neutralised (D1)", () => {
  const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[mH]/g, "").replace(/\r\n/g, "");
  const evil = "a\x1b]52;c;aGk=\x07\u009b2J\r\t\x7fb";

  it("spec text with ESC/OSC/BEL/CSI/CR/TAB/DEL: validates, renders inert", () => {
    const s: TuiSpec = {
      version: 1,
      term: { cols: 20, rows: 2 },
      root: {
        id: "root", kind: "root", rect: { x: 0, y: 0, w: 20, h: 2 },
        children: [{ id: "t", kind: "text", rect: { x: 0, y: 0, w: 20, h: 2 }, content: evil + "\nx\ty" }],
      },
    };
    expect(validateSpec(s).errors).toEqual([]);
    const g = renderToCells(s);
    const row0 = Array.from({ length: g.cols }, (_, x) => g.cells[x]!.ch).join("");
    const F = "�";
    expect(row0.startsWith(`a${F}]52;c;aGk=${F}${F}2J${F} ${F}b`)).toBe(true);
    const lines = gridToText(g).split("\n");
    expect(lines[0]).toContain(F);
    expect(lines[1]!.startsWith("x y")).toBe(true); // newline still splits lines
    const out = strip(gridToAnsi(g));
    expect(out).not.toMatch(/[\x1b\x07\u009b\r]/);
  });

  it("hand-built grid with control chars is neutralised by gridToAnsi", () => {
    const out = gridToAnsi(grid([[cell("\x1b"), cell("\x07"), cell("\r"), cell("\u009b"), cell("\t")]]));
    expect(strip(out)).toBe("���� ");
  });
});
