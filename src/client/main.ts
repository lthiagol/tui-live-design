import type {
  AgentMessage,
  CellRect,
  ClientMessage,
  RevisionInfo,
  SelectionRef,
  ServerMessage,
  ThreadEntry,
  TuiNode,
  TuiSpec,
  UserMessage,
} from "../shared/spec.js";
import { changedNodeIds, type SpecDiff } from "../shared/diff.js";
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

const CELL = measureCell() as { w: number; h: number };

// L5: re-measure once webfonts finish loading (async font load skews the grid)
document.fonts?.ready.then(() => {
  const fresh = measureCell();
  if (Math.abs(fresh.w - CELL.w) > 0.01 || Math.abs(fresh.h - CELL.h) > 0.01) {
    CELL.w = fresh.w;
    CELL.h = fresh.h;
    const shown = shownSpec();
    if (shown) render(shown); // D1: a re-render during preview redraws the preview
  }
});

function measureCell(): { w: number; h: number } {
  const probe = document.createElement("span");
  probe.textContent = "M".repeat(10);
  probe.style.cssText =
    "position:absolute;visibility:hidden;white-space:pre;font:16px/1 'JetBrains Mono','Fira Code',Menlo,monospace;";
  document.body.appendChild(probe);
  const w = probe.getBoundingClientRect().width / 10;
  const h = probe.getBoundingClientRect().height;
  probe.remove();
  return { w, h };
}

function px(n: number): number {
  return Math.round(n * 100) / 100;
}

function rectStyle(r: CellRect): Partial<CSSStyleDeclaration> {
  return {
    left: `${px(r.x * CELL.w)}px`,
    top: `${px(r.y * CELL.h)}px`,
    width: `${px(r.w * CELL.w)}px`,
    height: `${px(r.h * CELL.h)}px`,
  };
}

// ---------------------------------------------------------------- renderer

const termEl = document.getElementById("term") as HTMLElement;
const stageEl = document.getElementById("stage") as HTMLElement;
const scalerEl = document.getElementById("term-scaler") as HTMLElement;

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

/** Apply the current mode to #term + #term-scaler. Called from render() (spec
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
  if (fitMode) applyScale();
});

// ------------------------------------------------------- cell-grid overlay

/** faint cell-matrix overlay painted UNDER the nodes (pointer-events: none);
 *  lives inside #term so a future CSS-transform zoom scales it for free. */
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
 *  rebuilt on every render so spec size and CELL changes are picked up. */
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

function styleOf(node: TuiNode): Partial<CSSStyleDeclaration> {
  const s = node.style ?? {};
  const out: Partial<CSSStyleDeclaration> = {};
  if (s.fg) out.color = s.fg;
  if (s.bg) out.background = s.bg;
  if (s.bold) out.fontWeight = "700";
  if (s.dim) out.opacity = "0.6";
  return out;
}

function renderNode(node: TuiNode): HTMLElement {
  const el = document.createElement("div");
  el.className = `node node-${node.kind}`;
  el.dataset.id = node.id;
  el.dataset.kind = node.kind;
  Object.assign(el.style, rectStyle(node.rect), styleOf(node));
  if (node.annotation) {
    el.dataset.hasAnnotation = "1";
    el.title = node.annotation; // native hover tooltip
  }

  switch (node.kind) {
    case "panel": {
      if (node.title) {
        const t = document.createElement("span");
        t.className = "panel-title";
        t.textContent = node.title;
        el.appendChild(t);
      }
      break;
    }
    case "button":
      el.textContent = node.title ?? node.content ?? "";
      break;
    case "input": {
      const label = document.createElement("span");
      label.className = "input-label";
      label.textContent = node.title ?? ">";
      const value = document.createElement("span");
      value.className = "input-value";
      value.textContent = node.focused ? "▏" : "";
      el.append(label, value);
      break;
    }
    case "grid": {
      const table = document.createElement("table");
      const head = document.createElement("tr");
      for (const c of node.data?.columns ?? []) {
        const th = document.createElement("th");
        th.textContent = c;
        head.appendChild(th);
      }
      table.appendChild(head);
      for (const row of node.data?.rows ?? []) {
        const tr = document.createElement("tr");
        for (const cell of row) {
          const td = document.createElement("td");
          td.textContent = cell;
          tr.appendChild(td);
        }
        table.appendChild(tr);
      }
      el.appendChild(table);
      break;
    }
    case "statusbar":
      el.textContent = node.content ?? "";
      break;
    default:
      if (node.content) el.textContent = node.content;
  }

  if (node.customHtml) {
    // C2: arbitrary HTML must never run in this page's origin — sandboxed
    // iframe (no scripts, no same-origin), so hostile specs are inert images.
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "");
    frame.srcdoc = node.customHtml;
    frame.className = "custom-frame";
    frame.style.cssText = "width:100%;height:100%;border:none;background:transparent";
    el.appendChild(frame);
  }

  for (const child of node.children ?? []) {
    el.appendChild(renderNode(child));
  }
  return el;
}

function render(spec: TuiSpec) {
  applyTheme(spec);
  termEl.classList.toggle("unicode-borders", spec.boxDrawing === true);
  termEl.style.width = `${px(spec.term.cols * CELL.w)}px`;
  termEl.style.height = `${px(spec.term.rows * CELL.h)}px`;
  termEl.replaceChildren(renderNode(spec.root));
  // grid goes first so it paints under every .node (same stacking level, DOM order)
  termEl.prepend(gridEl);
  const tile = `${px(CELL.w)}px ${px(CELL.h)}px`;
  gridEl.style.backgroundSize = `${tile}, ${tile}, 100% 100%, 100% 100%`;
  // replaceChildren orphans guidesEl and dragEl — re-attach both (guides under the drag)
  renderGuides(spec);
  termEl.append(guidesEl);
  termEl.append(dragEl);
  applyScale(); // spec dims or CELL size may have changed — recompute fit
  // spec may have changed under our selection — prune ids that no longer exist
  for (const id of [...selected]) {
    if (!currentSpec || !findNode(currentSpec.root, id)) {
      selected.delete(id);
    }
  }
  syncSelection();
}

/** Glow the nodes a revision added or changed (CSS fades the classes out). */
function flashChanges(diff: SpecDiff) {
  const flash = new Map<string, string>();
  for (const id of diff.changed) flash.set(id, "flash-changed");
  for (const id of diff.added) flash.set(id, "flash-added");
  for (const el of termEl.querySelectorAll<HTMLElement>(".node")) {
    const cls = flash.get(el.dataset.id ?? "");
    if (cls) el.classList.add(cls);
  }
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

// ---------------------------------------------------------------- selection

/** multi-select, in pick order */
const selected = new Set<string>();
/** dragged regions, in draw order */
const regions: CellRect[] = [];

/** overlay div for the in-progress drag + committed regions */
const dragEl = document.createElement("div");
dragEl.className = "region-drag";
dragEl.style.display = "none";
termEl.appendChild(dragEl);

function findNode(root: TuiNode, id: string): TuiNode | null {
  if (root.id === id) return root;
  for (const child of root.children ?? []) {
    const hit = findNode(child, id);
    if (hit) return hit;
  }
  return null;
}

/** Reflect the selected set onto the canvas (badges) and composer (chips). */
function syncSelection() {
  const ids = [...selected];
  for (const el of termEl.querySelectorAll(".node")) {
    const id = (el as HTMLElement).dataset.id!;
    const idx = ids.indexOf(id);
    el.classList.toggle("selected", idx >= 0);
    if (idx >= 0) {
      el.setAttribute("data-sel", String(idx + 1));
    } else {
      el.removeAttribute("data-sel");
    }
  }
  syncRegionOverlays();
  renderChips();
}

/** committed region overlays on the canvas */
function syncRegionOverlays() {
  for (const el of termEl.querySelectorAll(".region-overlay")) el.remove();
  regions.forEach((r, i) => {
    const el = document.createElement("div");
    el.className = "region-overlay";
    el.style.cssText = `${cssRect(r)};`;
    el.dataset.region = String(i + 1);
    termEl.appendChild(el);
  });
}

function cssRect(r: CellRect): string {
  return `left:${px(r.x * CELL.w)}px;top:${px(r.y * CELL.h)}px;width:${px(r.w * CELL.w)}px;height:${px(r.h * CELL.h)}px`;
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

/** the node under a pointer event, or null for empty space. The root node
 * covers the whole terminal, so a hit on it is empty space too. */
function hitNode(ev: Event): HTMLElement | null {
  const el = (ev.target as HTMLElement).closest<HTMLElement>(".node");
  return el && el.dataset.kind !== "root" ? el : null;
}

termEl.addEventListener("click", (ev) => {
  // the browser fires click after the mouseup that ended a region drag —
  // that click must not wipe the region just committed
  if (suppressNextClick) {
    suppressNextClick = false;
    return;
  }
  if (!currentSpec || previewRev !== null) return;
  const target = hitNode(ev);
  if (!target) {
    clearSelection();
    return;
  }
  const id = target.dataset.id!;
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

function cellFromEvent(ev: MouseEvent): { cx: number; cy: number } {
  // getBoundingClientRect is POST-transform: frame is the VISUAL (scaled)
  // rect, so pointer offsets are visual px — divide by the SCALED cell size.
  const frame = termEl.getBoundingClientRect();
  return {
    cx: Math.max(0, Math.floor((ev.clientX - frame.left) / (CELL.w * scale))),
    cy: Math.max(0, Math.floor((ev.clientY - frame.top) / (CELL.h * scale))),
  };
}

/** drops the gesture without committing: used when no mouseup will arrive
 * (window lost focus, button released outside the window) */
function cancelDrag() {
  dragEl.style.display = "none";
  termEl.classList.remove("region-dragging");
  dragStart = null;
  lastDragRect = null;
}

termEl.addEventListener("mousedown", (ev) => {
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

termEl.addEventListener("mousemove", (ev) => {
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
  dragEl.style.display = "block";
  dragEl.style.cssText = `${cssRect(lastDragRect)};display:block`;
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
