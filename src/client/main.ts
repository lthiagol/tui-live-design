import type {
  AgentMessage,
  CellRect,
  ClientMessage,
  RevisionInfo,
  SelectionRef,
  ServerMessage,
  ThreadEntry,
  TuiSpec,
  UserMessage,
} from "../shared/spec.js";
import { Terminal } from "@xterm/xterm";
import { changedNodeIds, type SpecDiff } from "../shared/diff.js";
import { renderToCells, type CellGrid } from "../shared/cells.js";
import { gridToAnsi } from "../shared/ansi.js";
import {
  annotationPins,
  hoverNote,
  cellFromPoint,
  cssRect,
  findNode,
  flashRects,
  ownerAt,
  selectionBadges,
  type CellSize,
} from "../shared/canvas.js";
import { themeByName } from "../shared/themes.js";
import { isValidDesignName, DESIGN_PATH_RE } from "../shared/names.js";
import { TERMINAL_PRESETS, guideBoxes, presetFor } from "../shared/terminals.js";

// ---------------------------------------------------------------- cell grid

// M9-lite: the design is addressed by path — /design/<name> (lowercase names)
const DESIGN = DESIGN_PATH_RE.exec(location.pathname)?.[1] ?? "default";

// R2-M2: capture the token from the URL once, keep it in sessionStorage for
// reloads, and strip it from the address bar so it doesn't linger in history.
const TOKEN =
  new URLSearchParams(location.search).get("token") ??
  sessionStorage.getItem("tui-token") ??
  "";
if (TOKEN) {
  try {
    sessionStorage.setItem("tui-token", TOKEN);
    if (new URLSearchParams(location.search).get("token")) {
      // R3-M3: strip ONLY the token — keep /design/<name>, or a reload
      // would silently drop the user back onto the default design
      history.replaceState({}, "", location.pathname);
    }
  } catch {
    // storage unavailable — keep working without persistence
  }
}

// e3b: the canvas IS a terminal. xterm.js draws gridToAnsi(renderToCells(spec));
// an overlay layer (pointer-events: none) draws selection/regions/flash/pins/
// guides/cell grid in cell coordinates, and a transparent interaction layer on
// top receives every pointer event — xterm itself never sees them.

const FONT_FAMILY = "'JetBrainsMono Nerd Font Mono', monospace";
const FONT_SIZE = 16;

/** cell size in unscaled CSS px, measured from the rendered xterm screen */
const CELL: CellSize = { w: FONT_SIZE * 0.6, h: FONT_SIZE };

function px(n: number): number {
  return Math.round(n * 100) / 100;
}

function rectCss(r: CellRect): string {
  return cssRect(r, CELL);
}

// ---------------------------------------------------------------- renderer

const termEl = document.getElementById("term") as HTMLElement;
const stageEl = document.getElementById("stage") as HTMLElement;
const scalerEl = document.getElementById("term-scaler") as HTMLElement;

/** xterm mounts here (bottom layer; the theme bg is painted on #term behind it) */
const xtermHost = document.createElement("div");
xtermHost.className = "xterm-host";
/** everything drawn over the text; pointer-events: none */
const overlayEl = document.createElement("div");
overlayEl.className = "canvas-overlay";
/** transparent, topmost: receives all pointer events */
const hitEl = document.createElement("div");
hitEl.className = "hit-layer";
termEl.append(xtermHost, overlayEl, hitEl);

let term: Terminal | null = null;
/** the grid currently on screen (live or preview) — the hit map */
let shownGrid: CellGrid | null = null;

/** CELL from the xterm screen: its unscaled size divided by cols/rows.
 * getBoundingClientRect is post-transform, so divide the scale back out.
 * Returns true when CELL changed. */
function measureCell(): boolean {
  if (!term) return false;
  const screen = xtermHost.querySelector<HTMLElement>(".xterm-screen");
  if (!screen) return false;
  const r = screen.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0 || scale <= 0) return false;
  const w = r.width / scale / term.cols;
  const h = r.height / scale / term.rows;
  if (Math.abs(w - CELL.w) < 0.01 && Math.abs(h - CELL.h) < 0.01) return false;
  CELL.w = w;
  CELL.h = h;
  return true;
}

/** fonts (both weights) must be loaded before xterm opens: it measures glyphs at open */
const fontsLoaded: Promise<unknown> = document.fonts
  ? Promise.all([
      document.fonts.load(`400 ${FONT_SIZE}px ${FONT_FAMILY}`),
      document.fonts.load(`700 ${FONT_SIZE}px ${FONT_FAMILY}`),
    ]).catch(() => undefined)
  : Promise.resolve();

void fontsLoaded.then(() => {
  const themeFg = themeByName(shownSpec()?.theme).colors.fg;
  term = new Terminal({
    cols: 80,
    rows: 24,
    fontFamily: FONT_FAMILY,
    fontSize: FONT_SIZE,
    lineHeight: 1,
    letterSpacing: 0,
    cursorBlink: false,
    disableStdin: true,
    scrollback: 0,
    allowTransparency: true,
    theme: { background: "rgba(0,0,0,0)", foreground: themeFg },
  });
  term.open(xtermHost);
  // display only: keep xterm's helper textarea out of tab order/a11y, and let
  // every key propagate to the page (Esc etc.) instead of being cancelled
  xtermHost.inert = true;
  term.attachCustomKeyEventHandler(() => false);
  term.write("\x1b[?25l");
  // the screen element is resized by xterm (possibly async): re-fit on every change
  const screen = xtermHost.querySelector<HTMLElement>(".xterm-screen");
  if (screen && typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => {
      if (measureCell()) layout();
    }).observe(screen);
  }
  const shown = shownSpec();
  if (shown) render(shown);
  measureCell();
  layout();
});

function render(spec: TuiSpec) {
  flashEl.replaceChildren(); // flashes belong to the previously shown spec
  applyTheme(spec);
  shownGrid = renderToCells(spec);
  if (term) {
    const t = themeByName(spec.theme).colors;
    if (term.options.theme?.foreground !== t.fg) {
      term.options.theme = { background: "rgba(0,0,0,0)", foreground: t.fg };
    }
    if (term.cols !== spec.term.cols || term.rows !== spec.term.rows) {
      term.resize(spec.term.cols, spec.term.rows);
    }
    // autowrap off: an over-wide row (wide chars) clips in place, never wraps/scrolls
    term.write("\x1b[?7l\x1b[?25l" + gridToAnsi(shownGrid));
    measureCell();
  }
  // spec may have changed under our selection — prune ids that no longer exist
  for (const id of [...selected]) {
    if (!currentSpec || !findNode(currentSpec.root, id)) {
      selected.delete(id);
    }
  }
  layout();
  renderChips();
}

/** size #term to the shown spec and redraw every overlay at the current CELL */
function layout() {
  const spec = shownSpec();
  if (!spec) return;
  termEl.style.width = `${px(spec.term.cols * CELL.w)}px`;
  termEl.style.height = `${px(spec.term.rows * CELL.h)}px`;
  const tile = `${px(CELL.w)}px ${px(CELL.h)}px`;
  gridEl.style.backgroundSize = `${tile}, ${tile}, 100% 100%, 100% 100%`;
  renderGuides(spec);
  renderPins(spec);
  syncSelectionOverlays();
  applyScale(); // spec dims or CELL size may have changed — recompute fit
}

/** Push theme preset colors into the CSS custom properties. */
function applyTheme(spec: TuiSpec) {
  const t = themeByName(spec.theme).colors;
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty("--term-bg", t.bg);
  rootStyle.setProperty("--fg", t.fg);
  rootStyle.setProperty("--accent", t.accent);
  rootStyle.setProperty("--dim", t.dim);
  rootStyle.setProperty("--border", t.border);
  rootStyle.setProperty("--select", t.selection);
}

// -------------------------------------------------- fit-to-viewport scaling

// ISSUE-6: shrink-to-fit. `scale` is the CURRENT transform on #term; all
// pointer→cell math divides by CELL * scale (see cellFromEvent). Fit never
// upscales — scale is clamped to <= 1.
const FIT_KEY = "tui-fit";
/** floor for the fit computation: never scale to (or toward) zero — a
 * degenerate zero-content #stage would otherwise yield 0/Infinity and poison
 * every pointer→cell coordinate derived from the transform */
const MIN_FIT_SCALE = 0.05;
let fitMode = true;
let scale = 1;
try {
  fitMode = localStorage.getItem(FIT_KEY) !== "off";
} catch {
  // storage unavailable — default on, no persistence
}

const fitToggle = document.getElementById("toggle-fit") as HTMLButtonElement;

function applyFitUi() {
  fitToggle.textContent = fitMode ? "Fit" : "100%";
  fitToggle.setAttribute("aria-pressed", String(fitMode));
  fitToggle.classList.toggle("active", fitMode);
  fitToggle.title = fitMode
    ? "fit-to-viewport scaling is ON — click for 100%"
    : "canvas at 100% — click for fit-to-viewport";
}

/** Largest scale <= 1 that fits the current spec into #stage's content box
 * (1 when it already fits). Measures with scrollbars suppressed so a stale
 * scrollbar from a previous 100% layout can't skew the computation. */
function fitScaleFor(needW: number, needH: number): number {
  stageEl.style.overflow = "hidden";
  const cs = getComputedStyle(stageEl);
  const availW = Math.max(0, stageEl.clientWidth - (parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)));
  const availH = Math.max(0, stageEl.clientHeight - (parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)));
  stageEl.style.overflow = "";
  return Math.min(1, availW / needW, availH / needH);
}

/** The spec on the canvas: the previewed revision while previewing, else the live spec. */
function shownSpec(): TuiSpec | null {
  return previewRev !== null ? previewSpec : currentSpec;
}

/** Apply the current mode to #term + #term-scaler. Called from layout() (spec
 * or CELL size may have changed), on window resize, and on mode toggle. */
function applyScale() {
  // D1: scale the spec that is actually drawn, not the live one, while previewing
  const spec = shownSpec();
  if (!spec) return;
  const needW = spec.term.cols * CELL.w;
  const needH = spec.term.rows * CELL.h;
  scale = fitMode ? fitScaleFor(needW, needH) : 1;
  // degenerate zero-content #stage (avail 0) would compute 0/Infinity — a
  // zero/negative scale poisons every pointer→cell coordinate downstream
  scale = Math.max(scale, MIN_FIT_SCALE);
  termEl.style.transform = `scale(${scale})`;
  // wrapper reserves the SCALED size — transform alone would leave dead
  // scroll space at the unscaled layout size
  scalerEl.style.width = `${px(needW * scale)}px`;
  scalerEl.style.height = `${px(needH * scale)}px`;
}

fitToggle.addEventListener("click", () => {
  fitMode = !fitMode;
  try {
    localStorage.setItem(FIT_KEY, fitMode ? "on" : "off");
  } catch {
    // storage unavailable — toggle still works for this page load
  }
  applyFitUi();
  applyScale();
});
applyFitUi();

window.addEventListener("resize", () => {
  if (measureCell()) layout();
  else if (fitMode) applyScale();
});

// ------------------------------------------------------- cell-grid overlay

/** faint cell-matrix overlay, drawn ABOVE the text at low alpha (every cell
 *  carries an opaque truecolor bg in the ANSI stream, so a layer behind the
 *  transparent terminal would be hidden). Inside #term, so the fit transform
 *  scales it for free. */
const gridEl = document.createElement("div");
gridEl.className = "cell-grid";

const GRID_KEY = "tui-grid";
let gridOn = true;
try {
  gridOn = localStorage.getItem(GRID_KEY) !== "off";
} catch {
  // storage unavailable — default on, no persistence
}

const gridToggle = document.getElementById("toggle-grid") as HTMLButtonElement;

function applyGrid() {
  gridEl.style.display = gridOn ? "block" : "none";
  gridToggle.setAttribute("aria-pressed", String(gridOn));
  gridToggle.classList.toggle("active", gridOn);
}

gridToggle.addEventListener("click", () => {
  gridOn = !gridOn;
  try {
    localStorage.setItem(GRID_KEY, gridOn ? "on" : "off");
  } catch {
    // storage unavailable — toggle still works for this page load
  }
  applyGrid();
});
applyGrid();

// ------------------------------------------------------- size-guides overlay

/** dashed outlines of the presets a smaller terminal would cut (guideBoxes);
 *  rebuilt on every layout so spec size and CELL changes are picked up. */
const guidesEl = document.createElement("div");
guidesEl.className = "size-guides";

const GUIDES_KEY = "tui-guides";
let guidesOn = false;
try {
  guidesOn = localStorage.getItem(GUIDES_KEY) === "on";
} catch {
  // storage unavailable — default off, no persistence
}

const guidesToggle = document.getElementById("toggle-guides") as HTMLButtonElement;

function applyGuidesUi() {
  guidesToggle.setAttribute("aria-pressed", String(guidesOn));
  guidesToggle.classList.toggle("active", guidesOn);
}

function renderGuides(spec: TuiSpec) {
  guidesEl.replaceChildren();
  if (!guidesOn) return;
  for (const g of guideBoxes(spec.term.cols, spec.term.rows)) {
    const box = document.createElement("div");
    box.className = "size-guide";
    box.style.width = `${px(g.cols * CELL.w)}px`;
    box.style.height = `${px(g.rows * CELL.h)}px`;
    const label = document.createElement("span");
    label.className = "size-guide-label";
    label.textContent = g.labels.join(" · ");
    box.appendChild(label);
    guidesEl.appendChild(box);
  }
}

guidesToggle.addEventListener("click", () => {
  guidesOn = !guidesOn;
  try {
    localStorage.setItem(GUIDES_KEY, guidesOn ? "on" : "off");
  } catch {
    // storage unavailable — toggle still works for this page load
  }
  applyGuidesUi();
  const shown = shownSpec();
  if (shown) renderGuides(shown);
});
applyGuidesUi();

// ------------------------------------------------------- other overlays

/** annotation pins (top-right cell of each annotated element) */
const pinsEl = document.createElement("div");
pinsEl.className = "pins";
/** selection outlines + numbered badges */
const selEl = document.createElement("div");
selEl.className = "selection";
/** committed regions */
const regionsEl = document.createElement("div");
regionsEl.className = "regions";
/** dashed outline of the element under the pointer */
const hoverEl = document.createElement("div");
hoverEl.className = "hover-outline";
hoverEl.style.display = "none";
/** change flashes (removed when their animation ends) */
const flashEl = document.createElement("div");
flashEl.className = "flashes";
/** the in-progress drag */
const dragEl = document.createElement("div");
dragEl.className = "region-drag";
dragEl.style.display = "none";

// paint order: grid, guides, hover, flashes, pins, selection, regions, drag
overlayEl.append(gridEl, guidesEl, hoverEl, flashEl, pinsEl, selEl, regionsEl, dragEl);

function renderPins(spec: TuiSpec) {
  pinsEl.replaceChildren(
    ...annotationPins(spec.root).map((p) => {
      const el = document.createElement("div");
      el.className = "annotation-pin";
      el.style.cssText = rectCss({ x: p.x, y: p.y, w: 1, h: 1 });
      return el;
    }),
  );
}

/** Glow the nodes a revision added or changed (CSS fades them out). */
function flashChanges(diff: SpecDiff) {
  const spec = shownSpec();
  if (!spec) return;
  for (const f of flashRects(spec.root, diff)) {
    const el = document.createElement("div");
    el.className = `flash ${f.cls}`;
    el.style.cssText = rectCss(f.rect);
    el.addEventListener("animationend", () => el.remove());
    // fallback: animation-less environments never fire animationend
    setTimeout(() => el.remove(), 3000);
    flashEl.appendChild(el);
  }
}

// ---------------------------------------------------------------- selection

/** multi-select, in pick order */
const selected = new Set<string>();
/** dragged regions, in draw order */
const regions: CellRect[] = [];

/** Reflect the selected set onto the canvas (badges) and composer (chips). */
function syncSelection() {
  syncSelectionOverlays();
  renderChips();
}

/** selection outlines + committed region overlays, at the current CELL */
function syncSelectionOverlays() {
  const spec = shownSpec();
  selEl.replaceChildren(
    ...(spec ? selectionBadges(spec.root, [...selected]) : []).map((b) => {
      const el = document.createElement("div");
      el.className = "sel-outline";
      el.style.cssText = rectCss(b.rect);
      el.dataset.sel = String(b.n);
      return el;
    }),
  );
  regionsEl.replaceChildren(
    ...regions.map((r, i) => {
      const el = document.createElement("div");
      el.className = "region-overlay";
      el.style.cssText = rectCss(r);
      el.dataset.region = String(i + 1);
      return el;
    }),
  );
  if (lastDragRect) dragEl.style.cssText = `${rectCss(lastDragRect)};display:block`;
}

function renderChips() {
  const chips = document.getElementById("chips")!;
  chips.replaceChildren();
  const ids = [...selected];
  if (ids.length === 0 && regions.length === 0) {
    const hint = document.createElement("span");
    hint.className = "chips-hint";
    hint.textContent = "click elements, or drag on empty space for a region";
    chips.appendChild(hint);
    return;
  }
  ids.forEach((id, i) => {
    const chip = document.createElement("span");
    chip.className = "chip";
    const num = document.createElement("b");
    num.textContent = String(i + 1);
    const label = document.createElement("span");
    const node = currentSpec ? findNode(currentSpec.root, id) : null;
    label.textContent = node?.title?.trim() || id;
    chip.append(num, label);
    const x = document.createElement("button");
    x.type = "button";
    x.textContent = "×";
    x.title = "remove from selection";
    x.addEventListener("click", () => {
      selected.delete(id);
      syncSelection();
    });
    chip.appendChild(x);
    chips.appendChild(chip);
  });
  regions.forEach((r, i) => {
    const chip = document.createElement("span");
    chip.className = "chip chip-region";
    const num = document.createElement("b");
    num.textContent = `R${i + 1}`;
    const label = document.createElement("span");
    label.textContent = `${r.w}×${r.h} @${r.x},${r.y}`;
    chip.append(num, label);
    const x = document.createElement("button");
    x.type = "button";
    x.textContent = "×";
    x.title = "remove region";
    x.addEventListener("click", () => {
      regions.splice(i, 1);
      syncSelection();
    });
    chip.appendChild(x);
    chips.appendChild(chip);
  });
}

function cellFromEvent(ev: MouseEvent): { cx: number; cy: number } {
  // getBoundingClientRect is POST-transform: frame is the VISUAL (scaled)
  // rect, so pointer offsets are visual px — divide by the SCALED cell size.
  const frame = hitEl.getBoundingClientRect();
  const spec = shownSpec();
  return cellFromPoint(
    ev.clientX - frame.left,
    ev.clientY - frame.top,
    CELL,
    scale,
    spec?.term.cols ?? Number.MAX_SAFE_INTEGER,
    spec?.term.rows ?? Number.MAX_SAFE_INTEGER,
  );
}

/** the element id under a pointer event (hit map of the grid on screen), or
 * null for empty space — root owns no cells */
function hitId(ev: MouseEvent): string | null {
  if (!shownGrid) return null;
  const { cx, cy } = cellFromEvent(ev);
  return ownerAt(shownGrid, cx, cy);
}

hitEl.addEventListener("click", (ev) => {
  // the browser fires click after the mouseup that ended a region drag —
  // that click must not wipe the region just committed
  if (suppressNextClick) {
    suppressNextClick = false;
    return;
  }
  if (!currentSpec || previewRev !== null) return;
  const id = hitId(ev);
  if (!id) {
    clearSelection();
    return;
  }
  if (selected.has(id)) selected.delete(id);
  else selected.add(id);
  syncSelection();
});

function clearSelection() {
  selected.clear();
  regions.length = 0;
  syncSelection();
}

document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape") clearSelection();
});

// region drag: a press anywhere on the canvas records its start cell; once the
// pointer reaches a different cell it is a cell-rect drag (elements are not hit-tested
// here, so panels that tile the whole canvas can still be dragged across)
let dragStart: { cx: number; cy: number } | null = null;
let lastDragRect: CellRect | null = null;
/** set by mouseup when it commits a region; consumed by the click that follows */
let suppressNextClick = false;

/** drops the gesture without committing: used when no mouseup will arrive
 * (window lost focus, button released outside the window) */
function cancelDrag() {
  dragEl.style.display = "none";
  termEl.classList.remove("region-dragging");
  dragStart = null;
  lastDragRect = null;
}

hitEl.addEventListener("mousedown", (ev) => {
  // every press starts a fresh gesture: a stale flag from an earlier drag
  // whose click never fired must not swallow this one's click
  suppressNextClick = false;
  if (ev.button !== 0 || !currentSpec || previewRev !== null) return;
  // a stale rect from a gesture whose mouseup never arrived must not commit
  cancelDrag();
  // not prevented: a press that never leaves its cell stays a plain click
  // (the click handler selects/deselects the element as before)
  dragStart = cellFromEvent(ev);
});

/** hover: outline + annotation tooltip of the element under the pointer */
function updateHover(ev: MouseEvent) {
  const id = dragStart ? null : hitId(ev);
  const spec = shownSpec();
  const node = id && spec ? findNode(spec.root, id) : null;
  hitEl.title = spec && !dragStart ? hoverNote(spec.root, id) : "";
  hitEl.classList.toggle("over-node", node !== null);
  if (node) hoverEl.style.cssText = `${rectCss(node.rect)};display:block`;
  else hoverEl.style.display = "none";
}

hitEl.addEventListener("mouseleave", () => {
  hitEl.title = "";
  hitEl.classList.remove("over-node");
  hoverEl.style.display = "none";
});

hitEl.addEventListener("mousemove", (ev) => {
  updateHover(ev);
  if (!dragStart) return;
  // the button is no longer held: its mouseup was missed, so end the gesture
  if ((ev.buttons & 1) === 0) {
    cancelDrag();
    return;
  }
  const { cx, cy } = cellFromEvent(ev);
  if (!lastDragRect) {
    // not a region drag until the pointer reaches a different cell
    if (cx === dragStart.cx && cy === dragStart.cy) return;
    // a real drag: keep native text selection off the canvas
    window.getSelection()?.removeAllRanges();
    termEl.classList.add("region-dragging");
  }
  lastDragRect = {
    x: Math.min(dragStart.cx, cx),
    y: Math.min(dragStart.cy, cy),
    w: Math.abs(cx - dragStart.cx) + 1,
    h: Math.abs(cy - dragStart.cy) + 1,
  };
  dragEl.style.cssText = `${rectCss(lastDragRect)};display:block`;
  dragEl.dataset.label = `${lastDragRect.w}×${lastDragRect.h}`;
});

window.addEventListener("mouseup", () => {
  if (!dragStart) return;
  const rect = lastDragRect;
  cancelDrag();
  // a press that never left its cell is a plain click (clears selection), not a region
  if (rect && (rect.w > 1 || rect.h > 1)) {
    regions.push({ ...rect });
    suppressNextClick = true;
    syncSelection();
  }
});

window.addEventListener("blur", cancelDrag);


// ---------------------------------------------------------------- composer

function buildSelectionRefs(): SelectionRef[] {
  const at = new Date().toISOString();
  return [...selected].flatMap((id) => {
    const node = currentSpec ? findNode(currentSpec.root, id) : null;
    if (!node) return [];
    return [{
      elementId: id,
      kind: node.kind,
      title: node.title,
      text: (node.content ?? "").slice(0, 80) || undefined,
      rect: node.rect,
      annotation: node.annotation,
      at,
    }];
  });
}

function send() {
  if (previewRev !== null) return; // read-only while previewing an old revision
  const input = document.getElementById("composer-input") as HTMLTextAreaElement;
  const text = input.value.trim();
  const selection = buildSelectionRefs();
  const hasRegions = regions.length > 0;
  if (!text && selection.length === 0 && !hasRegions) return;
  const sent = wsSend({
    type: "user_message",
    message: { selection, regions: hasRegions ? [...regions] : undefined, text },
  });
  if (!sent) return;
  input.value = "";
  clearSelection();
}

document.getElementById("composer")!.addEventListener("submit", (ev) => {
  ev.preventDefault();
  send();
});

document.getElementById("composer-input")!.addEventListener("keydown", (ev) => {
  const e = ev as KeyboardEvent;
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    send();
  }
});

document.getElementById("clear-selection")!.addEventListener("click", clearSelection);

// ---------------------------------------------------------------- thread

const threadEl = document.getElementById("thread") as HTMLElement;

// M9-lite discovery: design switcher (recommended flow — tool + API + sidebar)
document.getElementById("design-label")!.textContent = DESIGN;

async function refreshSessionList() {
  try {
    const res = await fetch("/api/sessions", {
      headers: TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {},
    });
    const sessions = (await res.json()) as Array<{ name: string }>;
    const select = document.getElementById("design-select") as HTMLSelectElement;
    select.replaceChildren(
      ...sessions.map((s) => {
        const opt = document.createElement("option");
        opt.value = s.name;
        opt.textContent = s.name;
        return opt;
      }),
      ...sessions.some((s) => s.name === DESIGN) ? [] : [(() => {
        const opt = document.createElement("option");
        opt.value = DESIGN;
        opt.textContent = DESIGN;
        return opt;
      })()],
    );
    select.value = DESIGN; // the page's own design, always listed above
  } catch {
    // unauthenticated or offline — switcher stays empty
  }
}

document.getElementById("design-select")!.addEventListener("change", (ev) => {
  const name = (ev.target as HTMLSelectElement).value;
  if (name && name !== DESIGN) location.href = `/design/${name}${TOKEN ? `?token=${TOKEN}` : ""}`;
});

document.getElementById("design-new")!.addEventListener("click", () => {
  const name = prompt("New design name (lowercase letters, digits, - and _):");
  if (name && isValidDesignName(name.toLowerCase()) && name === name.toLowerCase()) {
    location.href = `/design/${name}${TOKEN ? `?token=${TOKEN}` : ""}`;
  }
});

refreshSessionList();

function scrollThreadIfNearBottom() {
  const nearBottom =
    threadEl.scrollHeight - threadEl.scrollTop - threadEl.clientHeight < 80;
  if (nearBottom) threadEl.scrollTop = threadEl.scrollHeight;
}

function addThreadEl(el: HTMLElement) {
  const stick = threadEl.scrollHeight - threadEl.scrollTop - threadEl.clientHeight < 80;
  threadEl.appendChild(el);
  if (stick) threadEl.scrollTop = threadEl.scrollHeight;
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString();
}

function detailList(msg: UserMessage): HTMLElement {
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  const bits: string[] = [];
  if (msg.selection.length) bits.push(`${msg.selection.length} element${msg.selection.length === 1 ? "" : "s"}`);
  if (msg.regions?.length) bits.push(`${msg.regions.length} region${msg.regions.length === 1 ? "" : "s"}`);
  summary.textContent = bits.join(" + ") || "context";
  details.appendChild(summary);
  const ul = document.createElement("ul");
  for (const ref of msg.selection) {
    const li = document.createElement("li");
    const what = ref.title?.trim() || ref.text?.trim() || ref.kind;
    li.textContent = `${ref.elementId} (${ref.kind}) — ${what} @ ${ref.rect.x},${ref.rect.y} ${ref.rect.w}x${ref.rect.h}${ref.annotation ? ` ★ "${ref.annotation}"` : ""}`;
    ul.appendChild(li);
  }
  for (const [i, r] of (msg.regions ?? []).entries()) {
    const li = document.createElement("li");
    li.textContent = `region R${i + 1} @ ${r.x},${r.y} ${r.w}x${r.h} (empty space)`;
    ul.appendChild(li);
  }
  details.appendChild(ul);
  return details;
}

/** `detail` carries selection/regions for live messages; replayed ones have none. */
function userMessageEl(text: string, at: string, detail?: UserMessage): HTMLElement {
  const div = document.createElement("div");
  div.className = "msg msg-user";
  const head = document.createElement("div");
  head.className = "msg-head";
  head.textContent = `you · ${timeOf(at)}`;
  div.appendChild(head);
  if (text) {
    const body = document.createElement("div");
    body.className = "msg-body";
    body.textContent = text;
    div.appendChild(body);
  }
  if (detail && (detail.selection.length > 0 || (detail.regions?.length ?? 0) > 0)) {
    div.appendChild(detailList(detail));
  }
  return div;
}

function agentMessageEl(kind: string, text: string, at: string): HTMLElement {
  const div = document.createElement("div");
  div.className = `msg msg-agent msg-${kind}`;
  const head = document.createElement("div");
  head.className = "msg-head";
  head.textContent = `agent · ${kind} · ${timeOf(at)}`;
  const body = document.createElement("div");
  body.className = "msg-body";
  body.textContent = text;
  div.append(head, body);
  return div;
}

function renderUserMessage(msg: UserMessage) {
  addThreadEl(userMessageEl(msg.text, msg.at, msg));
}

function renderAgentMessage(msg: AgentMessage) {
  addThreadEl(agentMessageEl(msg.kind, msg.text, msg.at));
}

/** Replaces the whole thread with the server's persisted record (no duplicates on reconnect). */
function renderHistory(entries: ThreadEntry[]) {
  threadEl.replaceChildren(
    ...entries.map((e) =>
      e.who === "user"
        ? userMessageEl(e.text, e.at)
        : agentMessageEl(e.kind ?? "note", e.text, e.at),
    ),
  );
  threadEl.scrollTop = threadEl.scrollHeight;
}

function renderSystem(text: string, at: string) {
  const div = document.createElement("div");
  div.className = "msg msg-system";
  div.textContent = `${text} · ${timeOf(at)}`;
  addThreadEl(div);
}

// ---------------------------------------------------------------- websocket

let currentSpec: TuiSpec | null = null;
// the spec the next revision is diffed against; null until the first spec after (re)connect
let diffBase: TuiSpec | null = null;
// diff of the latest revision, consumed by its "rev N applied" system line
let pendingDiff: SpecDiff | null = null;

/** Appends "(+added ~changed −removed)" to the "rev N applied" line when counts are non-zero. */
function withDiffSummary(text: string): string {
  const diff = pendingDiff;
  if (!diff || !/^rev \d+ applied/.test(text)) return text;
  pendingDiff = null;
  const added = diff.added.length;
  const changed = diff.changed.length;
  const removed = diff.removed.length;
  if (added + changed + removed === 0) return text;
  return `${text} (+${added} ~${changed} −${removed})`;
}

const wsProtocol = location.protocol === "https:" ? "wss" : "ws";
let ws: WebSocket;
let reconnectDelay = 1000;

/** Returns false when the socket is down; the caller keeps the composer intact. */
function wsSend(msg: ClientMessage): boolean {
  if (ws.readyState !== WebSocket.OPEN) {
    renderSystem("not connected — message not sent (reconnecting…)", new Date().toISOString());
    return false;
  }
  ws.send(JSON.stringify(msg));
  return true;
}

// M8: reconnect with backoff; the server resyncs us on open (spec, then thread history)
function connect() {
  const qs = `?s=${encodeURIComponent(DESIGN)}${TOKEN ? `&token=${encodeURIComponent(TOKEN)}` : ""}`;
  ws = new WebSocket(`${wsProtocol}://${location.host}${qs}`);

  ws.addEventListener("message", (ev) => {
    let msg: ServerMessage;
    try {
      msg = JSON.parse(String(ev.data)) as ServerMessage;
    } catch {
      console.error("unparseable frame from server");
      return;
    }
    switch (msg.type) {
      case "spec": {
        const diff = diffBase ? changedNodeIds(diffBase, msg.spec) : null;
        diffBase = msg.spec;
        pendingDiff = diff;
        currentSpec = msg.spec;
        liveRev = msg.rev;
        document.getElementById("rev-num")!.textContent = String(msg.rev);
        syncSizeSelect();
        void refreshHistory();
        // previewing: keep the stored live spec current, but don't replace the preview
        if (previewRev !== null) break;
        render(msg.spec);
        if (diff) flashChanges(diff);
        break;
      }
      case "history":
        renderHistory(msg.entries);
        break;
      case "user_message_echo":
        renderUserMessage(msg.message);
        break;
      case "agent_message":
        renderAgentMessage(msg.message);
        break;
      case "system":
        renderSystem(withDiffSummary(msg.text), msg.at);
        break;
      case "presence":
        presence = { waiting: msg.waiting, lastAgentAt: msg.lastAgentAt };
        // server-minus-client clock offset: ages are computed on the server's clock (no skew)
        clockOffset = Number.isFinite(Date.parse(msg.now)) ? Date.parse(msg.now) - Date.now() : 0;
        renderPresence();
        break;
      case "error":
        renderSystem(`error: ${msg.message}`, new Date().toISOString());
        console.error("[server]", msg.message);
        break;
    }
  });

  ws.addEventListener("open", () => {
    console.log("connected to design server");
    reconnectDelay = 1000;
    // the server resyncs with a spec on open: nothing to diff against, nothing to highlight
    diffBase = null;
    pendingDiff = null;
  });

  ws.addEventListener("close", () => {
    console.log(`disconnected — retrying in ${reconnectDelay}ms`);
    // waiters die with the connection/server: show disconnected until the next presence frame
    presence = null;
    renderPresence();
    setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 15_000);
  });
}

// ---------------------------------------------------------------- revision timeline

/** rev being previewed read-only, or null when showing the live spec */
let previewRev: number | null = null;
/** the spec drawn while previewing (null when showing live) */
let previewSpec: TuiSpec | null = null;
/** bumped on every enterPreview/exitPreview; a fetch whose seq is stale is dropped (D2) */
let previewSeq = 0;
let liveRev: number | null = null;
const historyEl = document.getElementById("history") as HTMLElement;
const historyBtn = document.getElementById("toggle-history") as HTMLButtonElement;

function authHeaders(): Record<string, string> {
  return TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {};
}

async function refreshHistory(): Promise<void> {
  if (historyEl.hidden) return;
  try {
    const res = await fetch(`/api/revisions?design=${encodeURIComponent(DESIGN)}`, { headers: authHeaders() });
    if (!res.ok) return;
    const rows = (await res.json()) as RevisionInfo[];
    historyEl.replaceChildren(
      ...rows.map((r) => {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "rev-row";
        if (r.rev === liveRev) row.classList.add("live");
        if (r.rev === previewRev) row.classList.add("previewing");
        row.textContent = `rev ${r.rev} · ${timeOf(r.at)} · ${r.note}${r.hasSpec ? "" : " (not kept)"}`;
        row.title = row.textContent;
        row.disabled = !r.hasSpec;
        row.addEventListener("click", () => {
          if (r.rev === liveRev) exitPreview();
          else void enterPreview(r.rev);
        });
        return row;
      }),
    );
  } catch {
    // offline — keep the last list
  }
}

function setPreviewUi(): void {
  const on = previewRev !== null;
  document.getElementById("preview-banner")!.hidden = !on;
  document.getElementById("preview-rev")!.textContent = on ? String(previewRev) : "";
  const input = document.getElementById("composer-input") as HTMLTextAreaElement;
  input.disabled = on;
  input.placeholder = on ? `previewing rev ${previewRev}` : "ask about the selection, or request changes…";
  (document.getElementById("send-btn") as HTMLButtonElement).disabled = on;
  termEl.classList.toggle("previewing", on);
  sizeSelect.disabled = on;
}

// ---- terminal size dropdown (u9): presets + custom; the server refuses bad shrinks
const sizeSelect = document.getElementById("size-select") as HTMLSelectElement;

function syncSizeSelect(): void {
  sizeSelect.replaceChildren();
  const term = currentSpec?.term;
  const preset = term ? presetFor(term.cols, term.rows) : undefined;
  if (term && !preset) {
    sizeSelect.append(new Option(`custom ${term.cols}×${term.rows}`, "current"));
  }
  for (const t of TERMINAL_PRESETS) sizeSelect.append(new Option(`${t.cols}×${t.rows} · ${t.label}`, t.id));
  sizeSelect.append(new Option("custom…", "custom"));
  sizeSelect.value = preset ? preset.id : "current";
}

sizeSelect.addEventListener("change", () => {
  const choice = sizeSelect.value;
  let cols: number, rows: number;
  if (choice === "custom") {
    const raw = prompt("terminal size as cols x rows (e.g. 100x30)", "");
    const m = raw?.trim().match(/^(\d+)\s*[x×]\s*(\d+)$/i);
    if (!m) {
      if (raw) renderSystem(`invalid size "${raw}" — use cols x rows, e.g. 100x30`, new Date().toISOString());
      syncSizeSelect();
      return;
    }
    cols = Number(m[1]);
    rows = Number(m[2]);
  } else {
    const t = TERMINAL_PRESETS.find((p) => p.id === choice);
    if (!t) return;
    ({ cols, rows } = t);
  }
  syncSizeSelect(); // show the live size until the server confirms with a spec frame
  if (previewRev !== null) return;
  wsSend({ type: "resize", cols, rows });
});

async function enterPreview(rev: number): Promise<void> {
  const seq = ++previewSeq;
  try {
    const res = await fetch(`/api/revision?design=${encodeURIComponent(DESIGN)}&rev=${rev}`, { headers: authHeaders() });
    // D2: the user clicked something else while this was in flight — drop the answer
    if (seq !== previewSeq) return;
    if (!res.ok) {
      renderSystem(`rev ${rev} is no longer kept — cannot preview`, new Date().toISOString());
      void refreshHistory();
      return;
    }
    const body = (await res.json()) as { rev: number; spec: TuiSpec };
    if (seq !== previewSeq) return;
    previewRev = body.rev;
    previewSpec = body.spec;
    clearSelection();
    setPreviewUi();
    render(body.spec); // no highlight entering preview
    void refreshHistory();
  } catch {
    if (seq !== previewSeq) return;
    renderSystem(`could not load rev ${rev}`, new Date().toISOString());
  }
}

function exitPreview(): void {
  previewSeq++; // D2: an in-flight enterPreview must not re-enter preview
  if (previewRev === null) return;
  previewRev = null;
  previewSpec = null;
  setPreviewUi();
  if (currentSpec) render(currentSpec); // latest live spec, no highlight
  void refreshHistory();
}

historyBtn.addEventListener("click", () => {
  historyEl.hidden = !historyEl.hidden;
  historyBtn.classList.toggle("active", !historyEl.hidden);
  historyBtn.setAttribute("aria-pressed", String(!historyEl.hidden));
  void refreshHistory();
});

document.getElementById("preview-back")!.addEventListener("click", exitPreview);

document.getElementById("preview-restore")!.addEventListener("click", () => {
  if (previewRev === null) return;
  const rev = previewRev;
  if (!wsSend({ type: "restore", rev })) return;
  // the restore arrives as a live spec (highlighted normally) — show live
  exitPreview();
});

// ---------------------------------------------------------------- presence
const PRESENCE_WORKING_MS = 10 * 60_000;
const COMPOSER_HINT = "Enter to send · Shift+Enter for newline";
/** null = unknown (socket closed, no presence frame yet since reconnect) */
let presence: { waiting: number; lastAgentAt: string | null } | null = { waiting: 0, lastAgentAt: null };
/** serverNow − clientNow, taken from the last presence frame */
let clockOffset = 0;

function formatAge(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m`;
}

/** Derive listening / working / absent / disconnected; re-run on a timer so "working" decays locally. */
function renderPresence(): void {
  const el = document.getElementById("presence");
  const hint = document.getElementById("composer-hint");
  let state: "listening" | "working" | "absent" | "disconnected";
  let age = NaN;
  if (presence === null) state = "disconnected";
  else {
    const last = presence.lastAgentAt === null ? NaN : Date.parse(presence.lastAgentAt);
    age = Date.now() + clockOffset - last;
    if (presence.waiting > 0) state = "listening";
    else if (Number.isFinite(age) && age < PRESENCE_WORKING_MS) state = "working";
    else state = "absent";
  }
  if (el) {
    el.className = `presence-${state}`;
    el.textContent =
      state === "listening"
        ? "● agent listening"
        : state === "working"
          ? `◐ agent working · active ${formatAge(age)} ago`
          : state === "disconnected"
            ? "○ disconnected"
            : "○ no agent";
  }
  if (hint) {
    hint.textContent =
      state === "listening"
        ? COMPOSER_HINT
        : `${COMPOSER_HINT} · no agent listening — messages queue until it checks in`;
  }
}
setInterval(renderPresence, 5_000);
renderPresence();

if (TOKEN) connect();
else {
  renderSystem(
    "missing token: open this page with ?token=<token> (see server log)",
    new Date().toISOString(),
  );
}
