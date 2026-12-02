import { describe, it, expect } from "vitest";
import { validateSpec, stripLegacyFields } from "../src/server/validate.js";
import { applyPatchOps } from "../src/shared/patch.js";
import { renderSpecToText } from "../src/shared/text.js";
import { renderSpecToSvg } from "../src/shared/svg.js";
import { exportRatatui } from "../src/server/export/ratatui.js";
import { isAuthorized, CSP } from "../src/server/auth.js";
import { saveDesign, loadDesign, listDesigns } from "../src/server/storage.js";
import { mkdtemp, readdir, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import type { TuiSpec } from "../src/shared/spec.js";

function makeSpec(): TuiSpec {
  return {
    version: 1,
    term: { cols: 80, rows: 24 },
    root: {
      id: "root", kind: "root", rect: { x: 0, y: 0, w: 80, h: 24 },
      children: [
        { id: "box", kind: "panel", rect: { x: 0, y: 0, w: 40, h: 3 }, title: " Box " },
        { id: "btn", kind: "button", rect: { x: 1, y: 1, w: 8, h: 1 }, title: "[ go ]" },
      ],
    },
  };
}

function reqWith(headers: Record<string, string>, url: string): IncomingMessage {
  return { headers, url } as unknown as IncomingMessage;
}

describe("validateSpec", () => {
  it("accepts a well-formed spec", () => {
    expect(validateSpec(makeSpec()).errors).toHaveLength(0);
  });

  it("rejects out-of-bounds nodes with actionable errors", () => {
    const s = makeSpec();
    s.root.children![0]!.rect = { x: 75, y: 0, w: 10, h: 1 };
    const v = validateSpec(s);
    expect(v.errors.some((e) => e.includes("extends beyond the terminal"))).toBe(true);
  });

  it("rejects children outside their parent", () => {
    const s = makeSpec();
    s.root.children = [{
      id: "panel", kind: "panel", rect: { x: 0, y: 0, w: 10, h: 5 },
      children: [{ id: "inner", kind: "text", rect: { x: 20, y: 1, w: 5, h: 1 } }],
    }];
    expect(validateSpec(s).errors.some((e) => e.includes("outside its parent"))).toBe(true);
  });

  it("reports a bad spec.target once, not once per node", () => {
    const s = makeSpec();
    s.target = 42 as unknown as string;
    const targetErrors = validateSpec(s).errors.filter((e) => e.includes("spec.target"));
    expect(targetErrors).toHaveLength(1);
  });

  it("rejects duplicate ids", () => {
    const s = makeSpec();
    s.root.children!.push({ ...s.root.children![0]! });
    expect(validateSpec(s).errors.some((e) => e.includes("duplicate"))).toBe(true);
  });

  it("rejects hostile colors (H2)", () => {
    const s = makeSpec();
    s.root.children![0]!.style = { fg: 'red"><script>' };
    const v = validateSpec(s);
    expect(v.errors.some((e) => e.includes("not a valid color"))).toBe(true);
    // known-good forms pass
    s.root.children![0]!.style = { fg: "#a6e3a1", bg: "blue" };
    expect(validateSpec(s).errors).toHaveLength(0);
  });

  it("enforces size caps (M3/M5)", () => {
    const s = makeSpec();
    s.root.children![0]!.content = "x".repeat(3000);
    expect(validateSpec(s).errors.some((e) => e.includes("content too long"))).toBe(true);

    const big = makeSpec();
    big.root.children = Array.from({ length: 150 }, (_, i) => ({
      id: `n${i}`, kind: "text" as const, rect: { x: 0, y: 0, w: 1, h: 1 },
    }));
    expect(validateSpec(big).errors.some((e) => e.includes("too many children"))).toBe(true);
  });

  it("type-checks renderable fields (L12)", () => {
    const s = makeSpec();
    (s.root.children![0] as unknown as Record<string, unknown>).title = 42;
    expect(validateSpec(s).errors.some((e) => e.includes("title must be a string"))).toBe(true);
  });
});

describe("customHtml removal and nerdFont flag", () => {
  it("rejects customHtml on any node with an actionable error", () => {
    const s = makeSpec();
    (s.root.children![0] as unknown as Record<string, unknown>).customHtml = "<b>x</b>";
    const v = validateSpec(s);
    expect(v.errors).toContain(
      `node "box": customHtml is no longer supported — terminals can't render HTML; use text/panel nodes`,
    );
  });

  it("stripLegacyFields removes customHtml from nested nodes in place and counts them", () => {
    const s = makeSpec();
    (s.root as unknown as Record<string, unknown>).customHtml = "<i>root</i>";
    (s.root.children![0] as unknown as Record<string, unknown>).customHtml = "<b>x</b>";
    s.root.children![0]!.children = [
      { id: "inner", kind: "text", rect: { x: 1, y: 1, w: 4, h: 1 }, content: "hi" },
    ];
    (s.root.children![0]!.children![0] as unknown as Record<string, unknown>).customHtml = "<u>y</u>";
    expect(stripLegacyFields(s)).toBe(3);
    expect(JSON.stringify(s)).not.toContain("customHtml");
    expect(validateSpec(s).errors).toHaveLength(0);
  });

  it("stripLegacyFields is a no-op on a clean or non-object spec", () => {
    expect(stripLegacyFields(makeSpec())).toBe(0);
    expect(stripLegacyFields(null)).toBe(0);
    expect(stripLegacyFields("nope")).toBe(0);
  });

  it("rejects a non-boolean nerdFont", () => {
    const s = makeSpec();
    (s as unknown as Record<string, unknown>).nerdFont = "yes";
    expect(validateSpec(s).errors.some((e) => e.includes("spec.nerdFont must be a boolean"))).toBe(true);
  });

  it("warns once per node when Nerd Font glyphs appear and nerdFont is unset", () => {
    const s = makeSpec();
    s.root.children![0]!.title = " \uF07C src \uE0A0 ";
    s.root.children![0]!.content = "\uF121";
    const v = validateSpec(s);
    expect(v.errors).toHaveLength(0);
    const warns = v.warnings.filter((w) => w.includes("Nerd Font"));
    expect(warns).toEqual([
      `node "box": uses Nerd Font icon(s) but spec.nerdFont is not set — users without a Nerd Font will see boxes`,
    ]);
  });

  it("warns on Nerd Font glyphs in grid cells and in supplementary private-use planes", () => {
    const s = makeSpec();
    s.root.children!.push({
      id: "tbl", kind: "grid", rect: { x: 0, y: 4, w: 20, h: 3 },
      data: { columns: ["name"], rows: [["\u{F0001}"]] },
    });
    expect(validateSpec(s).warnings.some((w) => w.startsWith('node "tbl": uses Nerd Font'))).toBe(true);
  });

  it("does not warn when nerdFont is true", () => {
    const s = makeSpec();
    s.nerdFont = true;
    s.root.children![0]!.title = "\uF07C src";
    expect(validateSpec(s).warnings.some((w) => w.includes("Nerd Font"))).toBe(false);
  });

  it("does not warn on plain BMP box-drawing characters", () => {
    const s = makeSpec();
    s.root.children![0]!.title = "┌─ box │ ┘";
    s.root.children![0]!.content = "─│┌┐└┘";
    expect(validateSpec(s).warnings.some((w) => w.includes("Nerd Font"))).toBe(false);
  });
});

describe("patch ops", () => {
  it("move/resize/set_text/set_style/focus/annotate/delete/add all work", () => {
    const spec = makeSpec();
    const r = applyPatchOps(spec, [
      { op: "move", id: "btn", x: 2, y: 2 },
      { op: "resize", id: "btn", w: 12, h: 1 },
      { op: "set_text", id: "btn", title: "[ run ]" },
      { op: "set_style", id: "btn", style: { fg: "#ff0000" } },
      { op: "focus", id: "btn" },
      { op: "annotate", id: "btn", text: "the go button" },
      { op: "add", parent: "root", node: { id: "extra", kind: "text", rect: { x: 0, y: 5, w: 5, h: 1 } } },
    ]);
    expect(r.ok).toBe(true);
    const btn = r.spec!.root.children![1]!; // index 1: [box, btn]
    expect(btn.rect).toEqual({ x: 2, y: 2, w: 12, h: 1 });
    expect(btn.title).toBe("[ run ]");
    expect(btn.style?.fg).toBe("#ff0000");
    expect(btn.focused).toBe(true);
    expect(btn.annotation).toBe("the go button");
    expect(r.spec!.root.children!.some((c) => c.id === "extra")).toBe(true);

    const del = applyPatchOps(r.spec!, [{ op: "delete", id: "extra" }]);
    expect(del.ok).toBe(true);
    expect(del.spec!.root.children!.some((c) => c.id === "extra")).toBe(false);
  });

  it("fails cleanly on unknown ids and root protection", () => {
    expect(applyPatchOps(makeSpec(), [{ op: "move", id: "ghost", x: 0, y: 0 }]).ok).toBe(false);
    expect(applyPatchOps(makeSpec(), [{ op: "delete", id: "root" }]).error).toContain("root");
    expect(applyPatchOps(makeSpec(), [{ op: "add", parent: "ghost", node: { id: "x", kind: "text", rect: { x: 0, y: 0, w: 1, h: 1 } } }]).error).toContain("not found");
  });
});

describe("renderers", () => {
  it("text renderer draws panels, buttons and content on the grid", () => {
    const txt = renderSpecToText(makeSpec());
    expect(txt).toContain("┌");
    expect(txt).toContain("[ go ]");
    const lines = txt.split("\n");
    expect(lines).toHaveLength(24);
    expect(lines.every((l) => l.length <= 80)).toBe(true);
  });

  it("svg renderer emits escaped, clipped output", () => {
    const s = makeSpec();
    s.root.children![1]!.style = { fg: "#ff0000" };
    s.root.children!.push({
      id: "txt", kind: "text", rect: { x: 0, y: 5, w: 10, h: 1 }, content: "a<b & c",
    });
    const svg = renderSpecToSvg(s, { scale: 2 });
    expect(svg).toContain("&lt;"); // < escaped
    expect(svg).toContain("&amp;"); // & escaped
    expect(svg).not.toContain("<b>"); // no raw injected tag
    expect(svg).toContain("clip-path=");
    expect(svg).toContain("<defs>");
  });

  it("ratatui export: unique, keyword-safe, prefixed identifiers (L1)", () => {
    const s = makeSpec();
    s.root.children!.push(
      { id: "type", kind: "text", rect: { x: 0, y: 5, w: 5, h: 1 }, content: "kw" },
      { id: "a-b", kind: "text", rect: { x: 0, y: 6, w: 5, h: 1 }, content: "one" },
      { id: "a_b", kind: "text", rect: { x: 0, y: 7, w: 5, h: 1 }, content: "two" },
    );
    const code = exportRatatui(s);
    const vars = [...code.matchAll(/let (n_[a-zA-Z0-9_]+)/g)].map((m) => m[1]!);
    expect(new Set(vars).size).toBe(vars.length);
    expect(vars).toContain("n_type");
    expect(vars).toContain("n_a_b");
    expect(vars).toContain("n_a_b_2");
  });

  it("ratatui export: grid columns split evenly by the actual column count", () => {
    const s = makeSpec();
    s.root.children!.push({
      id: "g", kind: "grid", rect: { x: 0, y: 5, w: 30, h: 5 },
      data: { columns: ["a", "b", "c"], rows: [["1", "2", "3"]] },
    });
    const code = exportRatatui(s);
    expect(code).toContain("vec![Constraint::Ratio(1, 3), Constraint::Ratio(1, 3), Constraint::Ratio(1, 3)]");
    expect(code).not.toContain("Percentage");
    expect(code).toContain("columns split evenly (1/3 each)");
  });
});

describe("auth (C1)", () => {
  const token = "secret-token-123";
  it("CSP allows no frames: the canvas never embeds HTML", () => {
    expect(CSP).toContain("frame-src 'none'");
    expect(CSP).not.toContain("about:");
  });

  it("accepts bearer, header and query; rejects the rest", () => {
    expect(isAuthorized(reqWith({ authorization: `Bearer ${token}` }, "/api/spec"), new URL("http://x/api/spec"), token)).toBe(true);
    expect(isAuthorized(reqWith({ "x-tui-token": token }, "/api/spec"), new URL("http://x/api/spec"), token)).toBe(true);
    expect(isAuthorized(reqWith({}, "/api/spec?token=" + token), new URL("http://x/api/spec?token=" + token), token)).toBe(true);
    expect(isAuthorized(reqWith({}, "/api/spec"), new URL("http://x/api/spec"), token)).toBe(false);
    expect(isAuthorized(reqWith({ authorization: "Bearer wrong" }, "/api/spec"), new URL("http://x/api/spec"), token)).toBe(false);
    expect(isAuthorized(reqWith({ authorization: `Bearer ${token}-x` }, "/api/spec"), new URL("http://x/api/spec"), token)).toBe(false);
  });
});

describe("storage (L4)", () => {
  it("atomic save → load round trip; list reads metadata; bad names rejected", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "tui-test-"));
    const spec = makeSpec();
    await saveDesign(spec, 7, "demo", dir);
    const loaded = await loadDesign("demo", dir);
    expect(loaded.rev).toBe(7);
    expect(loaded.spec).toEqual(spec);
    const listed = await listDesigns(dir);
    expect(listed).toEqual([{ name: "demo", savedAt: expect.any(String), rev: 7 }]);
    await expect(saveDesign(spec, 1, "../evil", dir)).rejects.toThrow(/invalid design name/);
  });

  it("design names are lowercase-only (APFS aliasing, R3-M6)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "tui-test-"));
    const spec = makeSpec();
    await expect(saveDesign(spec, 1, "Demo", dir)).rejects.toThrow(/invalid design name/);
    await saveDesign(spec, 1, "demo", dir);
    await expect(loadDesign("Demo", dir)).rejects.toThrow(/invalid design name/);
  });

  it("listDesigns flags a legacy uppercase snapshot instead of advertising it (D1)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "tui-test-"));
    // a file saved before the lowercase grammar: valid content, invalid name
    await saveDesign(makeSpec(), 7, "legacy", dir);
    await rename(path.join(dir, "legacy.json"), path.join(dir, "Foo.json"));
    const listed = await listDesigns(dir);
    expect(listed).toEqual([
      { name: "Foo", savedAt: expect.stringContaining("rename file to lowercase"), rev: -1 },
    ]);
    await expect(loadDesign("Foo", dir)).rejects.toThrow(/invalid design name/);
  });

  it("loadDesign strips legacy customHtml so old saved designs still load", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "tui-test-"));
    const spec = makeSpec();
    (spec.root.children![0] as unknown as Record<string, unknown>).customHtml = "<b>old</b>";
    await writeFile(path.join(dir, "old.json"), JSON.stringify({ savedAt: "x", rev: 4, spec }));
    const loaded = await loadDesign("old", dir);
    expect(loaded.rev).toBe(4);
    expect("customHtml" in loaded.spec.root.children![0]!).toBe(false);
    expect(validateSpec(loaded.spec).errors).toHaveLength(0);
  });

  it("saveDesign creates a fresh nested target directory", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "tui-test-"));
    const dir = path.join(base, "nested", "designs");
    await saveDesign(makeSpec(), 3, "fresh", dir);
    expect((await loadDesign("fresh", dir)).rev).toBe(3);
  });

  it("saveDesign leaves no tmp file behind when the write fails", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "tui-test-"));
    // BigInt makes JSON.stringify throw after the tmp file is already open
    const bad = { ...makeSpec(), bigint: 1n } as unknown as TuiSpec;
    await expect(saveDesign(bad, 1, "boom", dir)).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });
});
