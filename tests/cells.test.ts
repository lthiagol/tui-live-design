import { describe, expect, it } from "vitest";
import { cellAt, gridToText, mergeBox, renderToCells } from "../src/shared/cells.js";
import { renderSpecToSvg } from "../src/shared/svg.js";
import { renderSpecToText } from "../src/shared/text.js";
import { SAMPLE_SPEC } from "../src/shared/sample.js";
import { THEMES } from "../src/shared/themes.js";
import type { TuiNode, TuiSpec } from "../src/shared/spec.js";

const T = THEMES.tokyonight!.colors;

function spec(cols: number, rows: number, children: TuiNode[], extra: Partial<TuiSpec> = {}): TuiSpec {
  return {
    version: 1,
    term: { cols, rows },
    root: { id: "root", kind: "root", rect: { x: 0, y: 0, w: cols, h: rows }, children },
    ...extra,
  };
}
const text = (s: TuiSpec) => gridToText(renderToCells(s));

describe("renderToCells: golden text", () => {
  it("sample spec", () => {
    expect(text(SAMPLE_SPEC).split("\n")).toEqual([
      "  agent-harness v0.1                                          connected ● runni",
      "┌─ Sessions ─────────┐┌─ Run: fix-websocket-race ──────────────────────────────┐",
      "│▸ fix-websocket-race││                                                        │",
      "│  refactor-schema   ││                                                        │",
      "│  benchmark-logs    ││ step          status        duration      tokens       │",
      "│                    ││ ────────────────────────────────────────────────────── │",
      "│                    ││ plan          done          2.1s          1,204        │",
      "│                    ││ edit spec.ts  done          4.8s          3,911        │",
      "│                    ││ run tests     running       12.3s         8,450        │",
      "│                    ││ review diff   pending       -             -            │",
      "│                    ││                                                        │",
      "│                    ││                                                        │",
      "│                    ││                                                        │",
      "│                    ││┌─ log ────────────────────────────────────────────────┐│",
      "│                    │││ 12:03:11 ✓ tests 41/41 passed                        ││",
      "│                    │││ 12:03:12 → spawning reviewer agent…                  ││",
      "│                    │││ 12:03:14 ! flaky: ws-reconnect.test.ts (retry 1/2)   ││",
      "│                    │││                                                      ││",
      "│                    │││                                                      ││",
      "│                    ││└──────────────────────────────────────────────────────┘│",
      "│  [ new session ]   ││                                                        │",
      "│                    ││ [ approve ]     [ retry ]    > ▏                       │",
      "└────────────────────┘└────────────────────────────────────────────────────────┘",
      " ^N new  ^R retry  ^Q quit",
    ]);
  });

  it("renderSpecToText is gridToText(renderToCells)", () => {
    expect(renderSpecToText(SAMPLE_SPEC)).toBe(text(SAMPLE_SPEC));
  });

  it("panel with title on the top border", () => {
    expect(text(spec(8, 3, [{ id: "p", kind: "panel", rect: { x: 0, y: 0, w: 8, h: 3 }, title: "ab" }]))).toBe(
      "┌─ab───┐\n│      │\n└──────┘",
    );
  });

  it("button centred and bracketed (not double-bracketed)", () => {
    expect(text(spec(10, 1, [{ id: "b", kind: "button", rect: { x: 0, y: 0, w: 10, h: 1 }, title: "go" }]))).toBe("  [ go ]");
    expect(text(spec(10, 1, [{ id: "b", kind: "button", rect: { x: 0, y: 0, w: 10, h: 1 }, title: "[x]" }]))).toBe("   [x]");
  });

  it("input: boxed with title and caret, inline when h=1", () => {
    expect(text(spec(8, 3, [{ id: "i", kind: "input", rect: { x: 0, y: 0, w: 8, h: 3 }, title: "q", focused: true }]))).toBe(
      "┌─q────┐\n│ ▏    │\n└──────┘",
    );
    expect(text(spec(8, 1, [{ id: "i", kind: "input", rect: { x: 0, y: 0, w: 8, h: 1 }, focused: true }]))).toBe("> ▏");
    expect(text(spec(8, 1, [{ id: "i", kind: "input", rect: { x: 0, y: 0, w: 8, h: 1 } }]))).toBe(">");
  });

  it("grid: even columns, header, separator, rows", () => {
    const s = spec(10, 5, [{
      id: "g", kind: "grid", rect: { x: 0, y: 0, w: 10, h: 5 },
      data: { columns: ["a", "b"], rows: [["1", "2"], ["3", "4"]] },
    }]);
    expect(text(s)).toBe("\n a    b\n ────────\n 1    2\n 3    4");
    const g = renderToCells(s);
    expect(cellAt(g, 1, 1)).toMatchObject({ ch: "a", bold: true, fg: T.dim });
  });

  it("statusbar fills its rect with bg, content left-aligned", () => {
    const g = renderToCells(spec(6, 2, [{ id: "s", kind: "statusbar", rect: { x: 0, y: 1, w: 6, h: 1 }, content: "ok", style: { bg: "#111111" } }]));
    expect(gridToText(g)).toBe("\nok");
    for (let x = 0; x < 6; x++) expect(cellAt(g, x, 1)!.bg).toBe("#111111");
    expect(cellAt(g, 0, 0)!.bg).toBe(T.bg);
  });

  it("multi-line text", () => {
    expect(text(spec(5, 2, [{ id: "t", kind: "text", rect: { x: 1, y: 0, w: 4, h: 2 }, content: "ab\ncd" }]))).toBe(" ab\n cd");
  });
});

describe("renderToCells: clipping", () => {
  it("text longer than its rect is clipped", () => {
    expect(text(spec(10, 2, [{ id: "t", kind: "text", rect: { x: 0, y: 0, w: 3, h: 1 }, content: "abcdef\nxyz" }]))).toBe("abc\n");
  });

  it("child clipped to a smaller parent", () => {
    const s = spec(10, 3, [{
      id: "p", kind: "panel", rect: { x: 0, y: 0, w: 4, h: 3 },
      children: [{ id: "t", kind: "text", rect: { x: 1, y: 1, w: 8, h: 1 }, content: "abcdefgh" }],
    }]);
    expect(text(s)).toBe("┌──┐\n│abc\n└──┘");
  });
});

describe("renderToCells: styles", () => {
  it("theme defaults and inheritance", () => {
    const s = spec(6, 2, [{
      id: "p", kind: "panel", rect: { x: 0, y: 0, w: 6, h: 2 }, style: { fg: "#ff0000", bg: "#000000", bold: true },
      children: [{ id: "t", kind: "text", rect: { x: 1, y: 0, w: 4, h: 1 }, content: "ab", style: { dim: true } }],
    }]);
    const g = renderToCells(s);
    expect(cellAt(g, 1, 0)).toEqual({ ch: "a", fg: "#ff0000", bg: "#000000", bold: true, dim: true });
    expect(cellAt(g, 0, 1)).toMatchObject({ ch: "└", fg: T.border, bg: "#000000" });
    const plain = renderToCells(spec(2, 1, [{ id: "t", kind: "text", rect: { x: 0, y: 0, w: 2, h: 1 }, content: "x" }]));
    expect(cellAt(plain, 0, 0)).toEqual({ ch: "x", fg: T.fg, bg: T.bg, bold: false, dim: false });
    const nord = renderToCells(spec(1, 1, []), { theme: THEMES.nord!.colors });
    expect(cellAt(nord, 0, 0)!.bg).toBe(THEMES.nord!.colors.bg);
  });

  it("spec.theme picks the theme", () => {
    expect(cellAt(renderToCells(spec(1, 1, [], { theme: "gruvbox" })), 0, 0)!.bg).toBe(THEMES.gruvbox!.colors.bg);
  });
});

describe("renderToCells: box drawing", () => {
  it("boxDrawing uses double lines", () => {
    expect(text(spec(4, 3, [{ id: "p", kind: "panel", rect: { x: 0, y: 0, w: 4, h: 3 } }], { boxDrawing: true }))).toBe(
      "╔══╗\n║  ║\n╚══╝",
    );
  });

  it("adjacent panels sharing an edge merge into junctions", () => {
    const s = spec(7, 3, [
      { id: "a", kind: "panel", rect: { x: 0, y: 0, w: 4, h: 3 } },
      { id: "b", kind: "panel", rect: { x: 3, y: 0, w: 4, h: 3 } },
    ]);
    expect(text(s)).toBe("┌──┬──┐\n│  │  │\n└──┴──┘");
    const d = spec(7, 3, s.root.children!, { boxDrawing: true });
    expect(text(d)).toBe("╔══╦══╗\n║  ║  ║\n╚══╩══╝");
  });

  it("a panel or boxed input with its own bg still merges junctions with an earlier border", () => {
    const a: TuiNode = { id: "a", kind: "panel", rect: { x: 0, y: 0, w: 4, h: 3 } };
    const plain = spec(7, 3, [a, { id: "b", kind: "panel", rect: { x: 3, y: 0, w: 4, h: 3 } }]);
    const tinted = spec(7, 3, [a, { id: "b", kind: "panel", rect: { x: 3, y: 0, w: 4, h: 3 }, style: { bg: "#111111" } }]);
    expect(text(tinted)).toBe("┌──┬──┐\n│  │  │\n└──┴──┘");
    expect(text(tinted)).toBe(text(plain));
    const g = renderToCells(tinted);
    expect(cellAt(g, 3, 0)).toMatchObject({ ch: "┬", bg: "#111111" });
    expect(cellAt(g, 4, 1)).toMatchObject({ ch: " ", bg: "#111111" });
    const input = spec(7, 3, [a, { id: "i", kind: "input", rect: { x: 3, y: 0, w: 4, h: 3 }, title: "", style: { bg: "#111111" } }]);
    expect(text(input)).toBe("┌──┬──┐\n│  │  │\n└──┴──┘");
  });

  it("a 1-row panel with its own bg clears the text beneath it (no border is drawn)", () => {
    const under: TuiNode = { id: "t", kind: "text", rect: { x: 0, y: 0, w: 6, h: 1 }, content: "hello" };
    const panel: TuiNode = { id: "p", kind: "panel", rect: { x: 0, y: 0, w: 6, h: 1 }, style: { bg: "#111111" } };
    const g = renderToCells(spec(6, 1, [under, panel]));
    expect(gridToText(g)).toBe("");
    expect(cellAt(g, 0, 0)).toMatchObject({ ch: " ", bg: "#111111" });
    expect(cellAt(g, 5, 0)).toMatchObject({ ch: " ", bg: "#111111" });
    expect(g.owner[2]).toBe("p");
  });

  it("T and cross junctions", () => {
    const s = spec(5, 5, [
      { id: "a", kind: "panel", rect: { x: 0, y: 0, w: 5, h: 5 } },
      { id: "b", kind: "panel", rect: { x: 0, y: 2, w: 5, h: 3 } },
      { id: "c", kind: "panel", rect: { x: 2, y: 2, w: 3, h: 3 } },
    ]);
    expect(text(s)).toBe("┌───┐\n│   │\n├─┬─┤\n│ │ │\n└─┴─┘");
  });

  it("merge table", () => {
    expect(mergeBox("─", "│")).toBe("┼");
    expect(mergeBox("┐", "┌")).toBe("┬");
    expect(mergeBox("│", "├")).toBe("├");
    expect(mergeBox("═", "║")).toBe("╬");
    expect(mergeBox("╝", "╚")).toBe("╩");
    expect(mergeBox("─", "║")).toBe("║"); // mixed: newer wins
    expect(mergeBox("x", "┌")).toBe("┌");
  });
});

describe("renderToCells: hit map", () => {
  const s = spec(10, 5, [
    {
      id: "p", kind: "panel", rect: { x: 0, y: 0, w: 6, h: 5 },
      children: [{ id: "t", kind: "text", rect: { x: 1, y: 1, w: 3, h: 1 }, content: "a" }],
    },
    { id: "late", kind: "text", rect: { x: 5, y: 2, w: 3, h: 1 } },
  ]);
  const g = renderToCells(s);
  const own = (x: number, y: number) => g.owner[y * g.cols + x];

  it("border cell → panel, inner cell → deepest child (even unpainted), root → null", () => {
    expect(own(0, 0)).toBe("p");
    expect(own(3, 1)).toBe("t");
    expect(own(2, 3)).toBe("p");
    expect(own(9, 4)).toBe(null);
  });

  it("later sibling wins", () => {
    expect(own(5, 2)).toBe("late");
    expect(own(5, 1)).toBe("p");
  });
});

describe("renderToCells: width", () => {
  it("a Nerd Font glyph occupies one cell", () => {
    const g = renderToCells(spec(5, 1, [{ id: "t", kind: "text", rect: { x: 0, y: 0, w: 5, h: 1 }, content: "\u{f0e7}x\u{f023}" }]));
    expect(cellAt(g, 0, 0)!.ch).toBe("\u{f0e7}");
    expect(cellAt(g, 1, 0)!.ch).toBe("x");
    const g2 = renderToCells(spec(5, 1, [{ id: "t", kind: "text", rect: { x: 0, y: 0, w: 5, h: 1 }, content: "\u{f0001}y" }]));
    expect(cellAt(g2, 0, 0)!.ch).toBe("\u{f0001}");
    expect(cellAt(g2, 1, 0)!.ch).toBe("y");
  });
});

describe("svg from cells", () => {
  it("escapes content: no raw '<' from content", () => {
    const svg = renderSpecToSvg(spec(12, 1, [{ id: "t", kind: "text", rect: { x: 0, y: 0, w: 12, h: 1 }, content: "a<b & </svg>" }]));
    const bodies = [...svg.matchAll(/<text[^>]*>([^]*?)<\/text>/g)].map((m) => m[1]!);
    expect(bodies.join("")).toBe("a&lt;b &amp; &lt;/svg&gt;");
    expect(svg).not.toContain("<b");
  });

  it("one text run per contiguous same-style span", () => {
    const svg = renderSpecToSvg(spec(10, 1, [
      { id: "a", kind: "text", rect: { x: 0, y: 0, w: 3, h: 1 }, content: "abc" },
      { id: "b", kind: "text", rect: { x: 3, y: 0, w: 3, h: 1 }, content: "def" },
      { id: "c", kind: "text", rect: { x: 6, y: 0, w: 3, h: 1 }, content: "ghi", style: { bold: true } },
    ]));
    const runs = [...svg.matchAll(/<text[^>]*>([^]*?)<\/text>/g)].map((m) => m[1]);
    expect(runs).toEqual(["abcdef", "ghi"]);
    expect(svg).toContain('x="0 10 20 30 40 50"');
    expect(svg).toContain('xml:space="preserve"');
  });

  it("merges equal-bg runs into one rect", () => {
    const svg = renderSpecToSvg(spec(10, 1, [{ id: "s", kind: "statusbar", rect: { x: 2, y: 0, w: 5, h: 1 }, style: { bg: "#123456" } }]));
    expect(svg.match(/fill="#123456"/g)).toHaveLength(1);
    expect(svg).toContain('<rect x="20" y="0" width="50" height="18" fill="#123456"/>');
  });
});
