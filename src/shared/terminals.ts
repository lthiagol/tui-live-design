/** Terminal size presets — shared by the canvas toolbar, the server and the agent guide. */
export interface TerminalPreset {
  id: string;
  cols: number;
  rows: number;
  label: string;
}

const p = (cols: number, rows: number, label: string): TerminalPreset => ({ id: `${cols}x${rows}`, cols, rows, label });

export const TERMINAL_PRESETS: ReadonlyArray<TerminalPreset> = [
  p(40, 15, "tiny pane"),
  p(60, 20, "small split"),
  p(80, 24, "VT100 (default)"),
  p(80, 25, "console"),
  p(100, 30, "laptop"),
  p(120, 40, "wide laptop"),
  p(132, 43, "VT 132-col"),
  p(160, 50, "large monitor"),
  p(200, 60, "full screen"),
  p(45, 30, "phone portrait"),
  p(90, 24, "phone landscape"),
  // iPad landscape sizes are measured in Moshi (font size as the user has it); portrait is an estimate
  p(195, 67, "iPad landscape (Moshi)"),
  p(159, 67, "iPad landscape + side panel (Moshi)"),
  p(146, 89, "iPad portrait (Moshi, estimate)"),
  p(240, 70, "1440p full screen"),
  p(320, 90, "4K full screen"),
];

export function presetFor(cols: number, rows: number): TerminalPreset | undefined {
  return TERMINAL_PRESETS.find((t) => t.cols === cols && t.rows === rows);
}

/** One size-guide outline: a preset clipped to the current terminal, anchored top-left. */
export interface GuideBox {
  cols: number;
  rows: number;
  /** "COLSxROWS" of every preset that clips to this box, in preset order */
  labels: string[];
}

/** Size-guide outlines for a terminal of cols x rows: the presets it would cut.
 *  A preset is drawn when it is smaller than the terminal in at least one
 *  dimension (equal or larger in both is skipped); its box is clipped to the
 *  terminal. Presets that clip to the same box share one entry. Largest box
 *  first, so smaller boxes paint on top. */
export function guideBoxes(cols: number, rows: number): GuideBox[] {
  const boxes = new Map<string, GuideBox>();
  for (const t of TERMINAL_PRESETS) {
    if (t.cols === cols && t.rows === rows) continue;
    if (t.cols >= cols && t.rows >= rows) continue;
    const boxCols = Math.min(t.cols, cols);
    const boxRows = Math.min(t.rows, rows);
    const key = `${boxCols}x${boxRows}`;
    const box = boxes.get(key) ?? { cols: boxCols, rows: boxRows, labels: [] };
    box.labels.push(`${t.cols}×${t.rows}`);
    boxes.set(key, box);
  }
  return [...boxes.values()].sort((a, b) => b.cols * b.rows - a.cols * a.rows);
}

/** One-line description of a measured terminal: its size and the matching
 *  preset, or the nearest one (smallest |dcols| + |drows|, first on ties). */
export function describeSize(cols: number, rows: number): string {
  const size = `${cols}×${rows}`;
  const exact = presetFor(cols, rows);
  if (exact) return `${size}  (= ${exact.label})`;
  let nearest = TERMINAL_PRESETS[0]!;
  let best = Infinity;
  for (const t of TERMINAL_PRESETS) {
    const d = Math.abs(t.cols - cols) + Math.abs(t.rows - rows);
    if (d < best) {
      best = d;
      nearest = t;
    }
  }
  return `${size}  (no preset; nearest: ${nearest.label} ${nearest.cols}×${nearest.rows})`;
}
