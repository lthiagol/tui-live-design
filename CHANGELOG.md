# Changelog

Shipped work only. Planned work lives in `TODO.txt` until it ships.

## 2026-12-03

### Added
- `make preview ARGS="[design] [--once]"`: shows a design live in the terminal you run it in (e.g. Moshi on iPad), same renderer as the canvas; redraws on every revision and resize, clips to small terminals, reconnects, and always restores the terminal on exit. Completes real terminal emulation (`6a266ac`).

### Changed
- Docs no longer point at the untracked `.review/` folder; history is git + CHANGELOG, and AGENTS.md's repo map lists `scripts/`, `TODO.txt` and `CHANGELOG.md`.
- All commits now carry the same author identity (history rewritten once; hashes in this file updated).

## 2026-12-02

### Added
- The canvas is a real terminal (xterm.js) drawn from the shared cell buffer, with the bundled Nerd Font; click selection, region drag, highlights, guides, pins and history preview work through a hit layer and overlays (`2a76e8c`).
- `make measure`: prints the real size of the terminal you run it in (e.g. Moshi on iPad); `--watch` follows rotations/resizes; `--apply [design]` resizes the canvas to match (`c9a6d14`).
- Terminal size presets (16: classic, splits, laptops, VT132, monitors up to 4K, phone, iPad/Moshi) with a toolbar size dropdown + custom size; shrinking that would cut elements is refused and names them; the agent is notified; the agent guide asks for the target size at project start (`59a2938`).
- Size guides overlay: dashed outlines of smaller presets over the canvas (`bb42da7`).
- Thread history replays on page load, reload and reconnect (`29652df`).
- Changed/added elements highlight on each revision; the thread shows `(+A ~C −R)` counts (`555c88c`, `145b196`).
- Agent presence in the sidebar: listening / working · active Nm ago / no agent / disconnected (`843be0d`).
- Revision timeline: History list, read-only preview, Restore (notifies the agent) (`499394c`).
- Linux support in the Makefile (systemd user service via `make install-service`); macOS launchd unchanged (`bd6a63f`).

### Fixed
- Region drag: starts anywhere on the canvas (designs tiled edge to edge had no empty space), and the trailing click no longer clears the new region (`1a764cb`, `145b196`).
- Design switcher shows the current design; region-only messages show their regions in the thread (`1a764cb`).
- Failed sends keep the composer text and selection (`29652df`).
- Snapshot names follow the shared lowercase grammar; legacy invalid names are flagged in listings (`eb764af`).
- `saveDesign` creates the directory it writes to and cleans up its tmp file on failure (`eb764af`).
- A bad `spec.target` is reported once instead of once per node (`eb764af`).
- ratatui export splits grid columns evenly by the real column count (`eb764af`).
- Makefile no longer hardcodes a LAN IP; `URL` defaults to `127.0.0.1` (`bd6a63f`).
