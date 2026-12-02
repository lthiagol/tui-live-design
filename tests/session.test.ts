import { describe, it, expect, vi } from "vitest";
import { Session } from "../src/server/session.js";
import { MAX_DIM, validateSpec } from "../src/server/validate.js";
import { TERMINAL_PRESETS, presetFor } from "../src/shared/terminals.js";
import { applyPatchOps } from "../src/shared/patch.js";
import type { TuiSpec } from "../src/shared/spec.js";

/** A minimal valid spec for mutation tests. */
function makeSpec(): TuiSpec {
  return {
    version: 1,
    term: { cols: 80, rows: 24 },
    root: {
      id: "root",
      kind: "root",
      rect: { x: 0, y: 0, w: 80, h: 24 },
      children: [
        { id: "box", kind: "panel", rect: { x: 0, y: 0, w: 80, h: 3 }, title: " Box " },
        { id: "btn", kind: "button", rect: { x: 1, y: 1, w: 10, h: 1 }, title: "[ go ]" },
      ],
    },
  };
}

function sessionWith(spec: TuiSpec): Session {
  const s = new Session("test");
  const r = s.applyAgentUpdate({ spec, note: "seed" });
  if (!r.ok) throw new Error(r.error);
  return s;
}

describe("applyAgentUpdate (the single mutation funnel)", () => {
  it("applies a full spec and bumps the revision", () => {
    const s = sessionWith(makeSpec());
    const before = s.rev;
    const r = s.applyAgentUpdate({ spec: makeSpec(), note: "noop replace" });
    expect(r.ok).toBe(true);
    expect(s.rev).toBe(before + 1);
  });

  it("applies patch ops against the current spec", () => {
    const s = sessionWith(makeSpec());
    const r = s.applyAgentUpdate({ ops: [{ op: "move", id: "btn", x: 5, y: 2 }] });
    expect(r.ok).toBe(true);
    const btn = s.spec.root.children![1]!;
    expect(btn.rect.x).toBe(5);
    expect(btn.rect.y).toBe(2);
  });

  it("rejects when baseRev is stale (H4: no lost updates)", () => {
    const s = sessionWith(makeSpec());
    const r = s.applyAgentUpdate({ spec: makeSpec(), baseRev: 0 });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("stale base");
  });

  it("accepts when baseRev matches", () => {
    const s = sessionWith(makeSpec());
    expect(s.applyAgentUpdate({ spec: makeSpec(), baseRev: s.rev }).ok).toBe(true);
  });

  it("runs validateSpec on every path — invalid specs are rejected with details", () => {
    const s = sessionWith(makeSpec());
    const bad = makeSpec();
    bad.root.children![1]!.rect = { x: 0, y: 0, w: 999, h: 1 };
    const r = s.applyAgentUpdate({ spec: bad });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("extends beyond the terminal");
  });

  it("returns validation warnings on success", () => {
    const s = sessionWith(makeSpec());
    const gridOnly = makeSpec();
    gridOnly.root.children!.push({
      id: "g", kind: "grid", rect: { x: 0, y: 5, w: 10, h: 5 },
    });
    const r = s.applyAgentUpdate({ spec: gridOnly });
    expect(r.ok).toBe(true);
    expect(r.warnings?.some((w) => w.includes("grid without data"))).toBe(true);
  });

  it("truncates over-long notes (R2-L9)", () => {
    const s = sessionWith(makeSpec());
    s.applyAgentUpdate({ spec: makeSpec(), note: "x".repeat(5000) });
    expect(s.revisions.at(-1)!.note.length).toBeLessThanOrEqual(200);
  });

  it("caps the revision ring at 100 (M2)", () => {
    const s = sessionWith(makeSpec());
    for (let i = 0; i < 120; i++) s.applyAgentUpdate({ spec: makeSpec(), note: `r${i}` });
    expect(s.revisions.length).toBeLessThanOrEqual(100);
  });

  it("keeps thread history bounded (200 entries)", () => {
    const s = sessionWith(makeSpec());
    for (let i = 0; i < 250; i++) s.addAgentMessage(`msg ${i}`, "note");
    expect(s.threadHistory.length).toBeLessThanOrEqual(200);
  });
});

describe("annotation carry-over on full-spec replacement (ISSUE-4)", () => {
  it("carries annotations onto stable ids and drops vanished ones", () => {
    const s = sessionWith(makeSpec());
    expect(s.applyAgentUpdate({ ops: [{ op: "annotate", id: "btn", text: "keep me" }] }).ok).toBe(true);
    expect(s.applyAgentUpdate({ ops: [{ op: "annotate", id: "box", text: "doomed" }] }).ok).toBe(true);
    // replacement keeps "btn" but removes "box" entirely
    const replaced = makeSpec();
    replaced.root.children!.splice(0, 1);
    const r = s.applyAgentUpdate({ spec: replaced, carryAnnotations: true });
    expect(r.ok).toBe(true);
    expect(s.spec.root.children!).toHaveLength(1);
    expect(s.spec.root.children![0]!.id).toBe("btn");
    expect(s.spec.root.children![0]!.annotation).toBe("keep me"); // carried over
  });

  it("an explicit annotation in the replacement wins over the carried one", () => {
    const s = sessionWith(makeSpec());
    expect(s.applyAgentUpdate({ ops: [{ op: "annotate", id: "btn", text: "old" }] }).ok).toBe(true);
    const replaced = makeSpec();
    replaced.root.children![1]!.annotation = "new";
    expect(s.applyAgentUpdate({ spec: replaced, carryAnnotations: true }).ok).toBe(true);
    expect(s.spec.root.children![1]!.annotation).toBe("new");
  });

  it("without the flag, replacement behaves exactly as before (load_design path)", () => {
    const s = sessionWith(makeSpec());
    expect(s.applyAgentUpdate({ ops: [{ op: "annotate", id: "btn", text: "gone" }] }).ok).toBe(true);
    expect(s.applyAgentUpdate({ spec: makeSpec(), note: "load" }).ok).toBe(true);
    expect(s.spec.root.children![1]!.annotation).toBeUndefined();
  });

  it("annotate ops still set and remove annotations directly", () => {
    const s = sessionWith(makeSpec());
    expect(s.applyAgentUpdate({ ops: [{ op: "annotate", id: "btn", text: "note" }] }).ok).toBe(true);
    expect(s.spec.root.children![1]!.annotation).toBe("note");
    expect(s.applyAgentUpdate({ ops: [{ op: "annotate", id: "btn", text: null }] }).ok).toBe(true);
    expect(s.spec.root.children![1]!.annotation).toBeUndefined();
  });
});

describe("wait_for_feedback queue (H1/R2-H1)", () => {
  it("delivers the whole pending batch atomically to exactly one waiter (FIFO)", async () => {
    const s = sessionWith(makeSpec());
    const p1 = s.waitForFeedback(1000);
    const p2 = s.waitForFeedback(1000);
    s.handleUserMessage({ selection: [], text: "batch" });
    const r1 = await p1;
    const r2 = await p2;
    expect(r1.timedOut).toBe(false);
    expect(r1.messages).toHaveLength(1);
    expect(r2.timedOut).toBe(true); // second waiter waits its turn
  });

  it("a timing-out waiter leaves the queue without draining messages", async () => {
    const s = sessionWith(makeSpec());
    const p1 = s.waitForFeedback(30); // will time out first
    await new Promise((r) => setTimeout(r, 50));
    const p2 = s.waitForFeedback(2000);
    s.handleUserMessage({ selection: [], text: "for the live waiter" });
    expect((await p1).timedOut).toBe(true);
    const r2 = await p2;
    expect(r2.messages.map((m) => m.text)).toEqual(["for the live waiter"]);
  });

  it("cancelling (agent death) removes the waiter before it can eat a batch", async () => {
    const s = sessionWith(makeSpec());
    const ac = new AbortController();
    const p1 = s.waitForFeedback(10_000, ac.signal);
    ac.abort();
    const r1 = await p1;
    expect(r1.timedOut).toBe(true);
    // the cancelled waiter must NOT consume the next batch
    const p2 = s.waitForFeedback(2000);
    s.handleUserMessage({ selection: [], text: "not lost" });
    expect((await p2).messages).toHaveLength(1);
  });

  it("liveness polling cancels a waiter whose request socket died", async () => {
    const s = sessionWith(makeSpec());
    let alive = true;
    const p = s.waitForFeedback(10_000, undefined, () => alive, 20);
    alive = false; // simulate connection death
    const r = await p;
    expect(r.timedOut).toBe(true);
  });

  it("queued feedback persists through serialize/restore (R3-L8)", () => {
    const s = sessionWith(makeSpec());
    s.handleUserMessage({ selection: [], text: "queued for later" });
    const state = s.serialize();
    const s2 = new Session("test");
    s2.restore(state);
    return s2.waitForFeedback(100).then((r) => {
      expect(r.messages.map((m) => m.text)).toEqual(["queued for later"]);
    });
  });

  it("messages accumulate when no agent is waiting — nothing is lost", async () => {
    const s = sessionWith(makeSpec());
    s.handleUserMessage({ selection: [], text: "queued 1" });
    s.handleUserMessage({ selection: [], text: "queued 2" });
    const r = await s.waitForFeedback(100);
    expect(r.messages.map((m) => m.text)).toEqual(["queued 1", "queued 2"]);
  });

  it("queue cap: rejects beyond 50 pending (R2-M4)", () => {
    const s = sessionWith(makeSpec());
    for (let i = 0; i < 50; i++) s.handleUserMessage({ selection: [], text: `m${i}` });
    expect(() => s.handleUserMessage({ selection: [], text: "one too many" })).toThrow(/queue full/);
  });

  it("validates message shape and caps (H5/M6)", () => {
    const s = sessionWith(makeSpec());
    expect(() => s.handleUserMessage({ text: "hi" })).toThrow(); // no selection
    expect(() => s.handleUserMessage({ selection: "nope", text: "hi" })).toThrow();
    expect(() => s.handleUserMessage({ selection: [], text: "x".repeat(9000) })).toThrow(/too long/);
    // junk entries are DROPPED, not crashed on: bad rects and rect-less ids
    const ok = s.handleUserMessage({
      selection: [{ elementId: "a", rect: { x: "NaN", y: 0, w: 1, h: 1 } }, { elementId: "b" }],
      text: "hi",
    });
    expect(ok.selection).toHaveLength(0);
  });
});

describe("thread replay snapshot (u2-history)", () => {
  it("returns the thread in order with who/kind/text/at", () => {
    const s = sessionWith(makeSpec());
    s.addAgentMessage("hello", "question");
    s.addAgentMessage("second", "summary");
    const snap = s.threadSnapshot();
    expect(snap.map((e) => [e.who, e.kind, e.text])).toEqual([
      ["agent", "question", "hello"],
      ["agent", "summary", "second"],
    ]);
  });

  it("is a copy: mutating it leaves the live thread untouched", () => {
    const s = sessionWith(makeSpec());
    s.addAgentMessage("keep", "note");
    const snap = s.threadSnapshot();
    snap[0]!.text = "tampered";
    snap.push({ who: "agent", text: "extra", at: "x" });
    expect(s.threadHistory.map((e) => e.text)).toEqual(["keep"]);
  });

  it("is bounded to the last 200 entries", () => {
    const s = sessionWith(makeSpec());
    for (let i = 0; i < 250; i++) s.addAgentMessage(`msg ${i}`, "note");
    const snap = s.threadSnapshot();
    expect(snap).toHaveLength(200);
    expect(snap[0]!.text).toBe("msg 50");
    expect(snap.at(-1)!.text).toBe("msg 249");
  });
});

describe("agent presence (u6)", () => {
  /** capture presence frames emitted by a session */
  function track(s: Session): Array<{ waiting: number; lastAgentAt: string | null }> {
    const seen: Array<{ waiting: number; lastAgentAt: string | null }> = [];
    s.onEmit = (msg) => {
      if (msg.type === "presence") seen.push({ waiting: msg.waiting, lastAgentAt: msg.lastAgentAt });
    };
    return seen;
  }

  it("emits on waiter add and deliver with the right counts", async () => {
    const s = sessionWith(makeSpec());
    const seen = track(s);
    const p1 = s.waitForFeedback(1000);
    const p2 = s.waitForFeedback(1000);
    expect(seen.map((p) => p.waiting)).toEqual([1, 2]);
    expect(s.waiting).toBe(2);
    s.handleUserMessage({ selection: [], text: "hi" });
    await p1;
    expect(seen.map((p) => p.waiting)).toEqual([1, 2, 1]);
    await p2; // times out
    expect(seen.map((p) => p.waiting)).toEqual([1, 2, 1, 0]);
  });

  it("emits on timeout and on cancel", async () => {
    const s = sessionWith(makeSpec());
    const seen = track(s);
    await s.waitForFeedback(20);
    expect(seen.map((p) => p.waiting)).toEqual([1, 0]);
    const ac = new AbortController();
    const p = s.waitForFeedback(10_000, ac.signal);
    ac.abort();
    await p;
    expect(seen.map((p) => p.waiting)).toEqual([1, 0, 1, 0]);
    expect(s.waiting).toBe(0);
  });

  it("does not emit when a pre-aborted or immediately-satisfied wait never queues", async () => {
    const s = sessionWith(makeSpec());
    const seen = track(s);
    const ac = new AbortController();
    ac.abort();
    await s.waitForFeedback(1000, ac.signal);
    s.handleUserMessage({ selection: [], text: "queued" });
    await s.waitForFeedback(1000);
    expect(seen).toEqual([]);
  });

  it("touchAgent records activity and throttles emits to one per 5s", () => {
    const s = sessionWith(makeSpec());
    const seen = track(s);
    const t0 = 1_000_000_000_000;
    s.touchAgent(t0);
    s.touchAgent(t0 + 1_000);
    s.touchAgent(t0 + 4_999);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.lastAgentAt).toBe(new Date(t0).toISOString());
    expect(s.lastAgentActivity).toBe(t0 + 4_999);
    s.touchAgent(t0 + 5_000);
    expect(seen).toHaveLength(2);
    expect(seen[1]!.lastAgentAt).toBe(new Date(t0 + 5_000).toISOString());
    expect(s.presence()).toMatchObject({ type: "presence", waiting: 0, lastAgentAt: new Date(t0 + 5_000).toISOString() });
  });

  it("presence carries the server's current time (D3)", () => {
    const s = sessionWith(makeSpec());
    const before = Date.now();
    const p = s.presence();
    const now = Date.parse(p.now);
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
  });

  it("delivery and timeout stamp agent activity; cancel does not (D1)", async () => {
    vi.useFakeTimers();
    try {
      const s = sessionWith(makeSpec());
      const seen = track(s);
      const t0 = Date.now();
      const p = s.waitForFeedback(120_000);
      vi.advanceTimersByTime(90_000);
      s.handleUserMessage({ selection: [], text: "late" });
      await p;
      expect(seen.at(-1)).toEqual({ waiting: 0, lastAgentAt: new Date(t0 + 90_000).toISOString() });
      const p2 = s.waitForFeedback(120_000);
      vi.advanceTimersByTime(120_000);
      await p2;
      expect(s.lastAgentActivity).toBe(t0 + 210_000);
      const ac = new AbortController();
      const p3 = s.waitForFeedback(120_000, ac.signal);
      vi.advanceTimersByTime(30_000);
      ac.abort();
      await p3;
      expect(s.lastAgentActivity).toBe(t0 + 210_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a throwing onEmit never breaks the waiter queue (D4)", async () => {
    const s = sessionWith(makeSpec());
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      s.onEmit = (msg) => {
        if (msg.type === "presence") throw new Error("boom");
      };
      const p1 = s.waitForFeedback(1000);
      expect(s.waiting).toBe(1);
      expect(() => s.handleUserMessage({ selection: [], text: "first" })).not.toThrow();
      expect((await p1).messages.map((m) => m.text)).toEqual(["first"]);
      const p2 = s.waitForFeedback(1000);
      s.handleUserMessage({ selection: [], text: "second" });
      const r2 = await p2;
      expect(r2.timedOut).toBe(false);
      expect(r2.messages.map((m) => m.text)).toEqual(["second"]);
      expect(s.waiting).toBe(0);
    } finally {
      err.mockRestore();
    }
  });
});

describe("revision timeline restore (u7)", () => {
  function twoRevs(): { s: Session; rev1: number } {
    const s = sessionWith(makeSpec());
    const rev1 = s.rev;
    const r = s.applyAgentUpdate({ ops: [{ op: "move", id: "btn", x: 5, y: 2 }] });
    if (!r.ok) throw new Error(r.error);
    return { s, rev1 };
  }

  it("lists revisions newest first with hasSpec; notes-only entries report false", () => {
    const { s, rev1 } = twoRevs();
    const list = s.listRevisions();
    expect(list.map((r) => r.rev)).toEqual([rev1 + 1, rev1, 0]);
    expect(list.every((r) => r.hasSpec)).toBe(true);
    const restored = new Session("t2");
    restored.restore(s.serialize());
    expect(restored.listRevisions().map((r) => r.hasSpec)).toEqual([true, false, false]);
    expect(restored.revisionSpec(rev1)).toBeNull();
  });

  it("creates a new revision equal to the snapshot, through the funnel", () => {
    const { s, rev1 } = twoRevs();
    const snapshot = s.revisionSpec(rev1)!;
    const emitted: string[] = [];
    s.onEmit = (m) => emitted.push(m.type);
    const before = s.rev;
    const r = s.restoreRevision(rev1);
    expect(r.ok).toBe(true);
    expect(s.rev).toBe(before + 1);
    expect(s.spec).toEqual(snapshot);
    expect(s.revisions.at(-1)!.note).toBe(`user restored rev ${rev1}`);
    expect(emitted).toContain("spec");
    expect(emitted).toContain("user_message_echo");
  });

  it("restores the snapshot's annotations, not the current ones", () => {
    const { s, rev1 } = twoRevs();
    s.applyAgentUpdate({ ops: [{ op: "annotate", id: "btn", text: "later note" }] });
    s.restoreRevision(rev1);
    expect(s.spec.root.children![1]!.annotation).toBeUndefined();
  });

  it("a snapshot failing current validation is rejected cleanly", () => {
    const { s, rev1 } = twoRevs();
    s.revisions.find((r) => r.rev === rev1)!.spec!.root.children![1]!.rect.w = 999;
    const rev = s.rev;
    const spec = structuredClone(s.spec);
    expect(() => s.restoreRevision(rev1)).toThrow(/rejected/);
    expect(s.rev).toBe(rev);
    expect(s.spec).toEqual(spec);
    expect(s.pendingMessages).toHaveLength(0);
  });

  it("errors on a missing snapshot or a bad rev", () => {
    const { s } = twoRevs();
    expect(() => s.restoreRevision(999)).toThrow(/not kept/);
    expect(() => s.restoreRevision("1")).toThrow(/integer/);
  });

  it("wakes a waiting agent and records the message in the thread", async () => {
    const { s, rev1 } = twoRevs();
    const wait = s.waitForFeedback(1000);
    const r = s.restoreRevision(rev1);
    const got = await wait;
    expect(got.timedOut).toBe(false);
    expect(got.messages).toHaveLength(1);
    expect(got.messages[0]!.selection).toEqual([]);
    expect(got.messages[0]!.text).toBe(
      `[canvas] I restored the design to rev ${rev1} (now rev ${r.rev}). Re-read it with get_design before your next edit.`,
    );
    expect(s.threadHistory.at(-1)).toMatchObject({ who: "user", text: got.messages[0]!.text });
  });

  it("is routed from a client restore frame", () => {
    const { s, rev1 } = twoRevs();
    s.handleClientMessage({ type: "restore", rev: rev1 });
    expect(s.pendingMessages).toHaveLength(1);
  });

  it("respects the queue cap without mutating the design", () => {
    const { s, rev1 } = twoRevs();
    for (let i = 0; i < 50; i++) s.handleUserMessage({ selection: [], text: `m${i}` });
    const rev = s.rev;
    expect(() => s.restoreRevision(rev1)).toThrow(/queue full/);
    expect(s.rev).toBe(rev);
    expect(s.pendingMessages).toHaveLength(50);
  });
});

describe("terminal resize (u9)", () => {
  it("grows: new rev, term + root rect updated, annotations kept", () => {
    const s = sessionWith(makeSpec());
    s.applyAgentUpdate({ ops: [{ op: "annotate", id: "btn", text: "note" }] });
    const before = s.rev;
    const r = s.resizeTerm(120, 40);
    expect(r.ok).toBe(true);
    expect(s.rev).toBe(before + 1);
    expect(s.spec.term).toEqual({ cols: 120, rows: 40 });
    expect(s.spec.root.rect).toEqual({ x: 0, y: 0, w: 120, h: 40 });
    expect(s.spec.root.children![1]!.annotation).toBe("note");
    expect(s.revisions.at(-1)!.note).toBe("user resized terminal to 120x40");
  });

  it("refuses a shrink, listing exactly the offending ids, state unchanged", () => {
    const s = sessionWith(makeSpec());
    const rev = s.rev;
    const spec = structuredClone(s.spec);
    expect(() => s.resizeTerm(60, 20)).toThrow(
      "can't shrink to 60x20 — these elements would fall outside: box",
    );
    expect(s.rev).toBe(rev);
    expect(s.spec).toEqual(spec);
    expect(s.pendingMessages).toHaveLength(0);
  });

  it("rejects same size and out-of-range / non-integer sizes", () => {
    const s = sessionWith(makeSpec());
    expect(() => s.resizeTerm(80, 24)).toThrow("already 80x24");
    expect(() => s.resizeTerm(0, 24)).toThrow(/invalid resize/);
    expect(() => s.resizeTerm(80, MAX_DIM + 1)).toThrow(/invalid resize/);
    expect(() => s.resizeTerm(80.5, 24)).toThrow(/invalid resize/);
    expect(() => s.resizeTerm("80", 24)).toThrow(/invalid resize/);
  });

  it("checks queue room before mutating", () => {
    const s = sessionWith(makeSpec());
    for (let i = 0; i < 50; i++) s.handleUserMessage({ selection: [], text: `m${i}` });
    const rev = s.rev;
    expect(() => s.resizeTerm(100, 30)).toThrow(/queue full/);
    expect(s.rev).toBe(rev);
    expect(s.spec.term).toEqual({ cols: 80, rows: 24 });
  });

  it("wakes a waiting agent and records the message in the thread", async () => {
    const s = sessionWith(makeSpec());
    const wait = s.waitForFeedback(1000);
    const r = s.resizeTerm(100, 30);
    const got = await wait;
    expect(got.messages).toHaveLength(1);
    expect(got.messages[0]!.text).toBe(
      `[canvas] I resized the terminal to 100x30 (laptop) — now rev ${r.rev}. Re-read it with get_design before your next edit.`,
    );
    expect(s.threadHistory.at(-1)).toMatchObject({ who: "user", text: got.messages[0]!.text });
  });

  it("omits the label for a custom size", () => {
    const s = sessionWith(makeSpec());
    s.resizeTerm(81, 24);
    expect(s.pendingMessages[0]!.text).toContain("resized the terminal to 81x24 — now rev");
  });

  it("is routed from a client resize frame", () => {
    const s = sessionWith(makeSpec());
    s.handleClientMessage({ type: "resize", cols: 100, rows: 30 });
    expect(s.spec.term).toEqual({ cols: 100, rows: 30 });
    expect(s.pendingMessages).toHaveLength(1);
  });
});

describe("terminal presets (u9)", () => {
  it("are within MAX_DIM with unique ids, and presetFor finds them", () => {
    const ids = new Set(TERMINAL_PRESETS.map((t) => t.id));
    expect(ids.size).toBe(TERMINAL_PRESETS.length);
    for (const t of TERMINAL_PRESETS) {
      expect(Number.isInteger(t.cols) && t.cols >= 1 && t.cols <= MAX_DIM).toBe(true);
      expect(Number.isInteger(t.rows) && t.rows >= 1 && t.rows <= MAX_DIM).toBe(true);
      expect(presetFor(t.cols, t.rows)).toBe(t);
    }
    expect(TERMINAL_PRESETS).toHaveLength(16);
    expect(presetFor(81, 24)).toBeUndefined();
  });
});
