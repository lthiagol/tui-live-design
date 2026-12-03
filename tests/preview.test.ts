import { describe, it, expect, vi } from "vitest";
import { renderToCells } from "../src/shared/cells.js";
import type { TuiSpec } from "../src/shared/spec.js";
import {
  ENTER_ALT_SCREEN,
  RESTORE_TERMINAL,
  composeFrame,
  fitStatus,
  isCanvasUrl,
  listsDesign,
  makeRestore,
  parseArgs,
} from "../scripts/preview.js";

function spec(cols: number, rows: number): TuiSpec {
  return {
    version: 1,
    term: { cols, rows },
    root: {
      id: "root",
      kind: "root",
      rect: { x: 0, y: 0, w: cols, h: rows },
      children: [{ id: "box", kind: "panel", rect: { x: 0, y: 0, w: cols, h: rows } }],
    },
  };
}

/** a frame split into its rows: the text each absolute cursor move paints, SGR stripped */
function frameRows(frame: string): string[] {
  const parts = frame.split(/\x1b\[\d+;1H/);
  expect(parts[0]).toBe("\x1b[H");
  return parts.slice(1).map((p) => p.replace(/\x1b\[[0-9;]*m/g, ""));
}

describe("parseArgs (make preview)", () => {
  it("defaults to the default design, live", () => {
    expect(parseArgs([])).toEqual({ design: "default", once: false, help: false });
  });

  it("takes the design as a positional name and --once as a flag", () => {
    expect(parseArgs(["mydesign", "--once"])).toEqual({ design: "mydesign", once: true, help: false });
    expect(parseArgs(["--once", "mydesign"]).design).toBe("mydesign");
  });

  it("--url takes a value and must be a URL", () => {
    expect(parseArgs(["--url", "http://10.0.0.2:7422"]).url).toBe("http://10.0.0.2:7422");
    expect(() => parseArgs(["--url"])).toThrow(/needs a value/);
    expect(() => parseArgs(["--url", "--once"])).toThrow(/needs a value/);
    expect(() => parseArgs(["--url", "not a url"])).toThrow(/invalid --url/);
  });

  it("--url must be http or https: \"host:port\" parses as a URL with another scheme", () => {
    expect(() => parseArgs(["--url", "localhost:7422"])).toThrow(/invalid --url/);
    expect(() => parseArgs(["--url", "ws://127.0.0.1:7422"])).toThrow(/invalid --url/);
  });

  it("rejects a design name outside the shared grammar", () => {
    expect(() => parseArgs(["My Design"])).toThrow(/invalid design name/);
    expect(() => parseArgs(["Upper"])).toThrow(/invalid design name/);
  });

  it("rejects a second positional and unknown flags, accepts --help", () => {
    expect(() => parseArgs(["a", "b"])).toThrow(/unexpected argument/);
    expect(() => parseArgs(["--watch"])).toThrow(/unknown argument/);
    expect(parseArgs(["-h"]).help).toBe(true);
  });
});

describe("isCanvasUrl", () => {
  it("accepts http and https base URLs only", () => {
    expect(isCanvasUrl("http://127.0.0.1:7422")).toBe(true);
    expect(isCanvasUrl("https://canvas.example.com")).toBe(true);
    expect(isCanvasUrl("localhost:7422")).toBe(false);
    expect(isCanvasUrl("ftp://127.0.0.1")).toBe(false);
    expect(isCanvasUrl("")).toBe(false);
  });
});

describe("listsDesign", () => {
  const body = [{ name: "default", rev: 1 }, { name: "mydesign", rev: 4 }];

  it("is true only for a design the canvas lists", () => {
    expect(listsDesign(body, "mydesign")).toBe(true);
    expect(listsDesign(body, "default")).toBe(true);
    expect(listsDesign(body, "mydesig")).toBe(false);
  });

  it("is false for a body that is not a session list", () => {
    expect(listsDesign({ name: "default" }, "default")).toBe(false);
    expect(listsDesign([null, "default"], "default")).toBe(false);
    expect(listsDesign(undefined, "default")).toBe(false);
  });
});

describe("fitStatus", () => {
  const parts = [
    { text: "default", rank: 0 },
    { text: "rev 2", rank: 4 },
    { text: "100×30", rank: 5 },
    { text: "q quits", rank: 3 },
    { text: "clipped to 60×20", rank: 2 },
    { text: "disconnected — retrying", rank: 1 },
  ];

  it("joins the non-empty parts in the order given when they fit", () => {
    expect(fitStatus(parts.slice(0, 4), 80)).toBe("default · rev 2 · 100×30 · q quits");
    expect(fitStatus([{ text: "a", rank: 0 }, { text: "", rank: 1 }, { text: "b", rank: 2 }], 80)).toBe("a · b");
  });

  it("drops the least important parts first so the disconnected note survives a narrow terminal", () => {
    expect(fitStatus(parts, 60)).toBe("default · clipped to 60×20 · disconnected — retrying");
  });

  it("never drops the design name, even when it alone is too wide", () => {
    expect(fitStatus(parts, 4)).toBe("default");
  });
});

describe("composeFrame", () => {
  it("paints the design's top-left part and never a cell beyond the terminal", () => {
    const grid = renderToCells(spec(40, 12));
    const frame = composeFrame(grid, 10, 5, "status");
    const rows = frameRows(frame);
    expect(rows).toHaveLength(5);
    for (const row of rows) expect([...row]).toHaveLength(10);
    expect(rows[0]).toBe("┌─────────");
    expect(rows[1]).toBe("│         ");
  });

  it("clips a design narrower than the terminal to its own size and pads the rest", () => {
    const grid = renderToCells(spec(4, 2));
    const rows = frameRows(composeFrame(grid, 8, 4, ""));
    expect(rows).toHaveLength(4);
    for (const row of rows) expect([...row]).toHaveLength(8);
    expect(rows[0]).toBe("┌──┐    ");
    expect(rows[2]).toBe("        ");
  });

  it("puts the status on the row right below a design that leaves a spare row", () => {
    const grid = renderToCells(spec(10, 3));
    const rows = frameRows(composeFrame(grid, 20, 10, "demo · rev 2"));
    expect(rows[3]!.trimEnd()).toBe("demo · rev 2");
    expect(rows[2]!.trimEnd()).toBe("└────────┘");
  });

  it("overwrites the last terminal row with the status when the design fills the terminal", () => {
    const grid = renderToCells(spec(10, 4));
    const rows = frameRows(composeFrame(grid, 10, 4, "demo"));
    expect(rows).toHaveLength(4);
    expect(rows[3]!.trimEnd()).toBe("demo");
    expect(rows[2]).toBe("│        │");
  });

  it("clips the status text to the terminal width", () => {
    const grid = renderToCells(spec(10, 3));
    const rows = frameRows(composeFrame(grid, 6, 5, "a long status line"));
    expect(rows[3]).toBe("a long");
    for (const row of rows) expect([...row]).toHaveLength(6);
  });

  it("emits no wrap, screen clear or alt-screen sequences of its own", () => {
    const frame = composeFrame(renderToCells(spec(10, 3)), 10, 4, "s");
    expect(frame).not.toMatch(/\x1b\[2J|\x1b\[\?/);
    expect(frame).not.toContain("\n");
  });
});

describe("terminal restore", () => {
  it("enters the alt screen with cursor hidden and autowrap off", () => {
    expect(ENTER_ALT_SCREEN).toContain("\x1b[?1049h");
    expect(ENTER_ALT_SCREEN).toContain("\x1b[?25l");
    expect(ENTER_ALT_SCREEN).toContain("\x1b[?7l");
  });

  it("restores attributes, autowrap, cursor and the main screen", () => {
    expect(RESTORE_TERMINAL).toBe("\x1b[0m\x1b[?7h\x1b[?25h\x1b[?1049l");
  });

  it("restores exactly once, however many exit paths fire", () => {
    const write = vi.fn();
    const setRaw = vi.fn();
    const restore = makeRestore(write, setRaw);
    restore();
    restore();
    restore();
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(RESTORE_TERMINAL);
    expect(setRaw).toHaveBeenCalledTimes(1);
    expect(setRaw).toHaveBeenCalledWith(false);
  });
});
