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
  // iPad sizes are approximate: they depend on the terminal app's font size
  p(100, 60, "iPad portrait (Moshi)"),
  p(140, 45, "iPad landscape (Moshi)"),
  p(180, 55, 'iPad Pro 13" landscape (Moshi)'),
  p(240, 70, "1440p full screen"),
  p(320, 90, "4K full screen"),
];

export function presetFor(cols: number, rows: number): TerminalPreset | undefined {
  return TERMINAL_PRESETS.find((t) => t.cols === cols && t.rows === rows);
}
