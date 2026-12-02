# Changelog

Shipped work only. Planned work lives in `TODO.txt` until it ships.

## 2026-12-02

### Added
- `make measure`: prints the real size of the terminal you run it in (e.g. Moshi on iPad); `--watch` follows rotations/resizes; `--apply [design]` resizes the canvas to match (`f7c4390`).
- Terminal size presets (16: classic, splits, laptops, VT132, monitors up to 4K, phone, iPad/Moshi) with a toolbar size dropdown + custom size; shrinking that would cut elements is refused and names them; the agent is notified; the agent guide asks for the target size at project start (`758c8ac`).
- Size guides overlay: dashed outlines of smaller presets over the canvas (`5ee5f80`).
- Thread history replays on page load, reload and reconnect (`1c9705d`).
- Changed/added elements highlight on each revision; the thread shows `(+A ~C −R)` counts (`36c8cf4`, `f9b33b3`).
- Agent presence in the sidebar: listening / working · active Nm ago / no agent / disconnected (`00e98f6`).
- Revision timeline: History list, read-only preview, Restore (notifies the agent) (`06cebfd`).
- Linux support in the Makefile (systemd user service via `make install-service`); macOS launchd unchanged (`569bd46`).

### Fixed
- Region drag: starts anywhere on the canvas (designs tiled edge to edge had no empty space), and the trailing click no longer clears the new region (`5e4e22e`, `f9b33b3`).
- Design switcher shows the current design; region-only messages show their regions in the thread (`5e4e22e`).
- Failed sends keep the composer text and selection (`1c9705d`).
- Snapshot names follow the shared lowercase grammar; legacy invalid names are flagged in listings (`69ea874`).
- `saveDesign` creates the directory it writes to and cleans up its tmp file on failure (`69ea874`).
- A bad `spec.target` is reported once instead of once per node (`69ea874`).
- ratatui export splits grid columns evenly by the real column count (`69ea874`).
- Makefile no longer hardcodes a LAN IP; `URL` defaults to `127.0.0.1` (`569bd46`).
