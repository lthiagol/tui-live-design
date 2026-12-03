# tui-live-design

Design terminal UIs **live, with an AI agent, in your browser**.

A web canvas renders mock TUIs from a JSON **spec** (cell-coordinate grid —
the single source of truth). Coding agents (Cursor, opencode, pi — anything
that speaks MCP) edit the spec through a tool surface; you click elements on
the canvas, write feedback, and hit Send. The agent sees exactly what you
pointed at, answers in a shared thread, and pushes revisions that re-render
instantly.

```
browser canvas ◀── WebSocket ──▶ design server ◀── MCP ──▶ any agent harness
   (click/select/send)              (spec, sessions,         (get/update design,
                                     validation, history)     wait_for_feedback…)
```

## Quick start

```bash
npm install --legacy-peer-deps
make install-service  # Linux only, once: write the systemd --user unit
make restart          # build + (re)start the canvas service
make url              # print browser URLs (tokened)
make check            # typecheck + tests
```

macOS runs the launchd agent `com.tui-live-design.canvas`; Linux runs the
systemd user unit `tui-live-design.service` (logs via `make logs`, journald).
Without systemd `--user`, `make serve` runs the server in the foreground.

Open the URL, then point your agent at the MCP endpoint
(`http://<lan-ip>:7422/mcp`, `Authorization: Bearer <token>` header) —
per-harness config in [`AGENTS-USING.md`](AGENTS-USING.md).

### Design at your real terminal size

Run `make measure` in the terminal you'll actually use (e.g. Moshi on an iPad)
to print its cols×rows and matching preset. `make measure ARGS="--watch --apply mydesign"`
keeps reprinting on every resize and resizes that canvas design to match
(a shrink that would cut elements is refused, with the element ids listed).

### See a design in your terminal

`make preview ARGS=mydesign` streams the design into the terminal you run it in,
drawn with the same renderer as the canvas, and redraws it on every revision
and on terminal resize. `q` or Ctrl+C quits and restores the terminal.
`make preview ARGS="mydesign --once"` prints one frame and exits; piping
stdout does the same. The design is clipped to the terminal, with a status line.

## The workflow

1. The agent asks which runtime your real TUI will target (Textual, ratatui,
   bubbletea…) and records it in the spec
2. The agent designs; you react: click/select elements, drag regions, type
   feedback, **Send**
3. The agent explains in the thread and edits the canvas live
4. `make bundle NAME=my-design` → the deliverable:
   - `design.json` — **the specification** (implement the real TUI from this)
   - `preview.txt` / `preview.png` — readable + pixel renders
   - `notes.md` — annotations, revision history, thread digest

## What's in the box

- **13 MCP tools**: get/update design (validated, revisioned, optimistic
  concurrency), wait_for_feedback (blocking, per-request liveness), screenshots,
  annotations, session list, save/load, ratatui export, deliverable bundle
- **Named design sessions** — `/design/<name>` URLs, one canvas per project,
  autosaved with thread history
- **Token auth** on everything (the canvas can inject context into coding
  agents — it is deliberately not anonymous)
- **Validation with actionable errors** — agents self-correct in one round trip
- **39-test invariant suite** (`make test`), three completed agent-run review
  rounds (`.review/`)

## Docs

- [`AGENTS.md`](AGENTS.md) — agent entry point (routes to the right doc)
- [`AGENTS-USING.md`](AGENTS-USING.md) — using the canvas as a design tool
- [`AGENTS-DEVELOPING.md`](AGENTS-DEVELOPING.md) — working on this codebase
