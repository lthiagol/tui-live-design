import { describe, it, expect } from "vitest";
import { AGENT_GUIDE } from "../src/server/agent-guide.js";
import { TERMINAL_PRESETS } from "../src/shared/terminals.js";

describe("agent guide terminal size", () => {
  it("asks for the terminal size together with the runtime in step 0", () => {
    const step0 = AGENT_GUIDE.slice(AGENT_GUIDE.indexOf("0. **Before"), AGENT_GUIDE.indexOf("1. `get_design`"));
    expect(step0).toMatch(/runtime/);
    expect(step0).toMatch(/terminal size/);
    expect(step0).toMatch(/spec\.term/);
  });

  it("tells the agent to design for spec.term, not a fixed 80x24", () => {
    expect(AGENT_GUIDE).toContain("Design for `spec.term` (default 80x24)");
    expect(AGENT_GUIDE).not.toContain("Default terminal is 80x24");
  });

  it("lists every terminal preset", () => {
    for (const t of TERMINAL_PRESETS) {
      expect(AGENT_GUIDE).toContain(`- ${t.cols}x${t.rows} — ${t.label}`);
    }
  });

  it("documents the nerdFont flag and no longer mentions customHtml", () => {
    expect(AGENT_GUIDE).toContain("## Icons");
    expect(AGENT_GUIDE).toContain("`nerdFont: true`");
    expect(AGENT_GUIDE).not.toContain("customHtml");
  });

  it("calls only the iPad portrait size an estimate, not the measured landscape sizes", () => {
    expect(AGENT_GUIDE).toContain("The iPad portrait size is an estimate");
    expect(AGENT_GUIDE).not.toContain("iPad sizes are approximate");
  });
});
