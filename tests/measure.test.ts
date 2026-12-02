import { describe, it, expect } from "vitest";
import { parseArgs, loadToken, failureLine } from "../scripts/measure.js";

describe("parseArgs (make measure)", () => {
  it("defaults to a one-shot print", () => {
    expect(parseArgs([])).toEqual({ watch: false, help: false });
  });

  it("--apply without a name targets the default design", () => {
    expect(parseArgs(["--apply"]).apply).toBe("default");
    expect(parseArgs(["--apply", "--watch"])).toEqual({ watch: true, help: false, apply: "default" });
  });

  it("--apply takes the following argument as the design name", () => {
    expect(parseArgs(["--watch", "--apply", "mydesign"])).toEqual({ watch: true, help: false, apply: "mydesign" });
  });

  it("rejects a design name outside the shared grammar", () => {
    expect(() => parseArgs(["--apply", "My Design"])).toThrow(/invalid design name/);
    expect(() => parseArgs(["--apply", ""])).toThrow(/invalid design name/);
  });

  it("--url takes a value and must be a URL", () => {
    expect(parseArgs(["--url", "http://10.0.0.2:7422"]).url).toBe("http://10.0.0.2:7422");
    expect(() => parseArgs(["--url"])).toThrow(/needs a value/);
    expect(() => parseArgs(["--url", "--watch"])).toThrow(/needs a value/);
    expect(() => parseArgs(["--url", "not a url"])).toThrow(/invalid --url/);
  });

  it("rejects unknown arguments and accepts --help", () => {
    expect(() => parseArgs(["--frobnicate"])).toThrow(/unknown argument/);
    expect(() => parseArgs(["stray"])).toThrow(/unknown argument/);
    expect(parseArgs(["--help"]).help).toBe(true);
  });
});

describe("failureLine (make measure)", () => {
  const url = "http://127.0.0.1:7422";

  it("keeps the network error code that fetch hides in err.cause", () => {
    const err = new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
    expect(failureLine(err, url)).toBe(
      `apply failed: fetch failed (ECONNREFUSED) (is the canvas running at ${url}?)`,
    );
  });

  it("falls back to the cause message when there is no code", () => {
    const err = new TypeError("fetch failed", { cause: new Error("getaddrinfo") });
    expect(failureLine(err, url)).toContain("(getaddrinfo)");
  });

  it("omits the detail when there is no cause", () => {
    expect(failureLine(new Error("boom"), url)).toBe(`apply failed: boom (is the canvas running at ${url}?)`);
    expect(failureLine("boom", url)).toBe(`apply failed: boom (is the canvas running at ${url}?)`);
  });
});

describe("loadToken (make measure)", () => {
  it("prefers TUI_LIVE_TOKEN over the token file", () => {
    expect(loadToken({ TUI_LIVE_TOKEN: " env-token " }, "/nonexistent")).toBe("env-token");
  });

  it("fails with a hint when neither source exists", () => {
    expect(() => loadToken({}, "/nonexistent")).toThrow(/no auth token/);
  });
});
