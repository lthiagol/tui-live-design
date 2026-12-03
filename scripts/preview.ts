// make preview — stream a canvas design into this terminal, live: the same
// cell renderer and ANSI as the canvas, redrawn on every revision and resize.
// Run it in the terminal you design for (e.g. Moshi over SSH). q quits.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { renderToCells, type CellGrid } from "../src/shared/cells.js";
import { gridToAnsi } from "../src/shared/ansi.js";
import { isValidDesignName } from "../src/shared/names.js";
import type { TuiSpec } from "../src/shared/spec.js";
import { loadToken } from "./measure.js";

const DEFAULT_URL = "http://127.0.0.1:7422";
/** the alt screen keeps the shell's scrollback untouched; autowrap off so nothing wraps */
export const ENTER_ALT_SCREEN = "\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[H\x1b[2J";
export const RESTORE_TERMINAL = "\x1b[0m\x1b[?7h\x1b[?25h\x1b[?1049l";
const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 5000;
const ONCE_TIMEOUT_MS = 10_000;
const TOKEN_REJECTED = "token rejected (401) — check TUI_LIVE_TOKEN / .design-token";

/** http or https only: "localhost:7422" parses as a URL, with the scheme "localhost:" */
export function isCanvasUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/** true when the body of GET /api/sessions lists the design */
export function listsDesign(body: unknown, design: string): boolean {
  return Array.isArray(body) && body.some((s) => typeof s === "object" && s !== null && (s as { name?: unknown }).name === design);
}

export interface PreviewArgs {
  design: string;
  once: boolean;
  help: boolean;
  url?: string;
}

export function parseArgs(argv: string[]): PreviewArgs {
  const out: PreviewArgs = { design: "default", once: false, help: false };
  let designGiven = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--once") {
      out.once = true;
    } else if (arg === "--help" || arg === "-h") {
      out.help = true;
    } else if (arg === "--url") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new Error("--url needs a value");
      if (!isCanvasUrl(value)) throw new Error(`invalid --url "${value}"`);
      out.url = value;
      i++;
    } else if (arg.startsWith("-")) {
      throw new Error(`unknown argument "${arg}"`);
    } else {
      if (designGiven) throw new Error(`unexpected argument "${arg}"`);
      if (!isValidDesignName(arg)) throw new Error(`invalid design name "${arg}"`);
      out.design = arg;
      designGiven = true;
    }
  }
  return out;
}

export function usage(): string {
  return [
    "usage: make preview [ARGS=\"[design] [--once]\"]",
    "       node_modules/.bin/tsx scripts/preview.ts [design] [--once] [--url <url>]",
    "",
    "  streams a canvas design into this terminal and redraws it on every revision",
    "  --once            print one frame and exit (also used when stdout is not a TTY)",
    "  --url <url>       canvas URL (default: $TUI_URL, else http://127.0.0.1:7422)",
    "  token: $TUI_LIVE_TOKEN, else .design-token at the repo root",
    "  q or Ctrl+C quits",
  ].join("\n");
}

/** first `n` code points of `s` */
function clip(s: string, n: number): string {
  return [...s].slice(0, Math.max(0, n)).join("");
}

export interface StatusPart {
  text: string;
  /** when the line is too wide, the highest rank goes first; the first part is never dropped */
  rank: number;
}

/**
 * The status line for a `cols`-wide terminal: non-empty parts joined in the
 * order given, dropping the least important ones until it fits, so a
 * "disconnected" note is not cut off by a narrow terminal. parts[0] is the design.
 */
export function fitStatus(parts: StatusPart[], cols: number): string {
  const kept = parts.filter((p) => p.text !== "");
  const line = () => kept.map((p) => p.text).join(" · ");
  while (kept.length > 1 && [...line()].length > cols) {
    let worst = 1;
    for (let i = 2; i < kept.length; i++) if (kept[i]!.rank > kept[worst]!.rank) worst = i;
    kept.splice(worst, 1);
  }
  return line();
}

/**
 * One full frame for a terminal of termCols × termRows: the design's top-left
 * part that fits, one status line (dim), every row padded to termCols. Each row
 * is addressed by an absolute cursor move, so nothing depends on newline
 * handling and nothing is written past the terminal. The caller clears the
 * screen first only when the size changed.
 */
export function composeFrame(grid: CellGrid, termCols: number, termRows: number, status: string): string {
  const visCols = Math.min(grid.cols, termCols);
  const visRows = Math.min(grid.rows, termRows);
  // the row right below the design when there is one, else the last terminal row
  const statusRow = grid.rows < termRows ? grid.rows : termRows - 1;
  let out = "\x1b[H";
  for (let y = 0; y < termRows; y++) {
    out += `\x1b[${y + 1};1H`;
    if (y === statusRow) {
      const text = clip(status, termCols);
      out += `\x1b[2m${text}\x1b[0m` + " ".repeat(termCols - [...text].length);
    } else if (y < visRows) {
      const row: CellGrid = {
        cols: visCols,
        rows: 1,
        cells: grid.cells.slice(y * grid.cols, y * grid.cols + visCols),
        owner: [],
      };
      out += gridToAnsi(row, { home: false }) + " ".repeat(termCols - visCols);
    } else {
      out += " ".repeat(termCols);
    }
  }
  return out;
}

/** Idempotent: the first call restores the terminal, later calls do nothing. */
export function makeRestore(write: (s: string) => void, setRaw: (on: boolean) => void): () => void {
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    write(RESTORE_TERMINAL);
    setRaw(false);
  };
}

/** the canvas's own socket route: same URL and token the browser sends */
function socketUrl(base: string, design: string, token: string): string {
  const u = new URL(base);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.pathname = "/";
  u.search = "";
  u.searchParams.set("s", design);
  u.searchParams.set("token", token);
  return u.toString();
}

interface Feed {
  onSpec: (spec: TuiSpec, rev: number) => void;
  onConnection: (connected: boolean) => void;
  /** no more retries: the token was rejected, or (once mode) the canvas is unreachable */
  onFatal: (message: string) => void;
}

/** Follows a design over the canvas WS; returns a stop function. */
function follow(target: string, base: string, feed: Feed, retry: boolean): () => void {
  let ws: WebSocket | undefined;
  let timer: NodeJS.Timeout | undefined;
  let delay = RETRY_MIN_MS;
  let stopped = false;
  let lastError = "";
  const connect = () => {
    ws = new WebSocket(target);
    ws.on("open", () => {
      delay = RETRY_MIN_MS;
      feed.onConnection(true);
    });
    ws.on("message", (raw) => {
      let msg: { type?: string; spec?: TuiSpec; rev?: number };
      try {
        msg = JSON.parse(String(raw)) as typeof msg;
      } catch {
        return;
      }
      if (msg.type === "spec" && msg.spec && typeof msg.rev === "number") feed.onSpec(msg.spec, msg.rev);
    });
    ws.on("unexpected-response", (req, res) => {
      if (stopped) return;
      const status = res.statusCode ?? 0;
      // a 4xx will not succeed on retry: fatal. Anything else retries, so the request is
      // destroyed here: ws only aborts the handshake itself when nobody listens for this event
      if (status === 401 || (status >= 400 && status < 500)) {
        stopped = true;
        feed.onFatal(status === 401 ? TOKEN_REJECTED : `canvas refused the connection (${status})`);
      }
      req.destroy(new Error(`unexpected server response: ${status}`));
    });
    // the close that follows drives retry; keep the reason for the once-mode message
    ws.on("error", (err) => {
      lastError = err.message;
    });
    ws.on("close", () => {
      if (stopped) return;
      feed.onConnection(false);
      if (!retry) {
        stopped = true;
        feed.onFatal(`cannot reach the canvas at ${base}${lastError ? ` (${lastError})` : ""}`);
        return;
      }
      timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, RETRY_MAX_MS);
    });
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(timer);
    ws?.terminate();
  };
}

/**
 * Refuses a design the canvas does not list, before the terminal is touched:
 * connecting would create it in memory. Returns the one-line error, or undefined
 * to go on. An unreachable canvas is left to follow(), which retries or reports it.
 */
async function checkDesign(base: string, token: string, design: string): Promise<string | undefined> {
  const res = await fetch(`${base}/api/sessions`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined);
  if (!res) return undefined;
  if (res.status === 401) return TOKEN_REJECTED;
  if (!res.ok) return undefined;
  const body: unknown = await res.json().catch(() => undefined);
  return listsDesign(body, design) ? undefined : `unknown design "${design}"`;
}

async function once(base: string, token: string, design: string, out: NodeJS.WriteStream): Promise<number> {
  return new Promise<number>((resolve) => {
    let stop: () => void = () => {};
    const finish = (code: number, message?: string) => {
      clearTimeout(timer);
      stop();
      if (message) console.error(`preview: ${message}`);
      resolve(code);
    };
    const timer = setTimeout(() => finish(1, `no frame from ${base} within ${ONCE_TIMEOUT_MS / 1000}s`), ONCE_TIMEOUT_MS);
    try {
      stop = follow(
        socketUrl(base, design, token),
        base,
        {
          onSpec: (spec) => {
            out.write(gridToAnsi(renderToCells(spec), { home: false }) + "\x1b[0m\n");
            finish(0);
          },
          onConnection: () => {},
          onFatal: (message) => finish(1, message),
        },
        false,
      );
    } catch (err) {
      finish(1, `crashed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
}

async function live(base: string, token: string, design: string, out: NodeJS.WriteStream): Promise<number> {
  const stdin = process.stdin;
  return new Promise<number>((resolve) => {
    let spec: TuiSpec | undefined;
    let rev = 0;
    let connected = false;
    let lastCols = -1;
    let lastRows = -1;
    let done = false;
    let stopFollow: () => void = () => {};

    const render = () => {
      const cols = out.columns;
      const rows = out.rows;
      const sized = cols !== lastCols || rows !== lastRows;
      lastCols = cols;
      lastRows = rows;
      if (!spec) {
        out.write(`\x1b[H\x1b[2J\x1b[2m${clip(`${design} · connecting…`, cols)}\x1b[0m`);
        return;
      }
      const grid = renderToCells(spec);
      const clipped = grid.cols > cols || grid.rows > rows;
      const status = fitStatus(
        [
          { text: design, rank: 0 },
          { text: `rev ${rev}`, rank: 4 },
          { text: `${grid.cols}×${grid.rows}`, rank: 5 },
          { text: "q quits", rank: 3 },
          { text: clipped ? `clipped to ${cols}×${rows}` : "", rank: 2 },
          { text: connected ? "" : "disconnected — retrying", rank: 1 },
        ],
        cols,
      );
      out.write((sized ? "\x1b[2J" : "") + composeFrame(grid, cols, rows, status));
    };

    const onKey = (data: Buffer) => {
      const key = String(data);
      if (key === "q" || key === "Q" || key.includes("\x03")) quit(0);
    };
    const onSignal = () => quit(0);
    const onCrash = (err: unknown) => quit(1, `crashed: ${err instanceof Error ? err.message : String(err)}`);

    const restore = makeRestore(
      (s) => out.write(s),
      (on) => {
        try {
          if (stdin.isTTY) stdin.setRawMode(on);
        } catch {
          // a handle that cannot change mode is left as it is
        }
      },
    );

    const quit = (code: number, message?: string) => {
      if (done) return;
      done = true;
      stopFollow();
      out.off("resize", render);
      stdin.off("data", onKey);
      stdin.pause();
      for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.off(sig, onSignal);
      process.off("uncaughtException", onCrash);
      process.off("unhandledRejection", onCrash);
      process.off("exit", restore);
      restore();
      if (message) console.error(`preview: ${message}`);
      resolve(code);
    };

    // enter: the terminal is changed from here on, so every exit goes through quit()
    out.write(ENTER_ALT_SCREEN);
    process.once("exit", restore);
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, onSignal);
    process.on("uncaughtException", onCrash);
    process.on("unhandledRejection", onCrash);
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.on("data", onKey);
    stdin.resume();
    out.on("resize", render);

    try {
      stopFollow = follow(
        socketUrl(base, design, token),
        base,
        {
          onSpec: (next, nextRev) => {
            spec = next;
            rev = nextRev;
            render();
          },
          onConnection: (up) => {
            connected = up;
            render();
          },
          onFatal: (message) => quit(1, message),
        },
        true,
      );
    } catch (err) {
      onCrash(err);
      return;
    }
    render();
  });
}

export async function main(argv: string[]): Promise<number> {
  let args: PreviewArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error(`preview: ${err instanceof Error ? err.message : err}\n\n${usage()}`);
    return 2;
  }
  if (args.help) {
    console.log(usage());
    return 0;
  }
  const base = (args.url ?? process.env.TUI_URL ?? DEFAULT_URL).replace(/\/+$/, "");
  if (!isCanvasUrl(base)) {
    console.error(`preview: invalid canvas URL "${base}" (use an http:// or https:// address)\n\n${usage()}`);
    return 2;
  }
  let token: string;
  try {
    token = loadToken();
  } catch (err) {
    console.error(`preview: ${err instanceof Error ? err.message : err}`);
    return 2;
  }
  const refused = await checkDesign(base, token, args.design);
  if (refused) {
    console.error(`preview: ${refused}`);
    return 1;
  }
  const out = process.stdout;
  if (args.once || !out.isTTY) return once(base, token, args.design, out);
  return live(base, token, args.design, out);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // no process.exit: piped output is flushed by the runtime, and live mode has already let go of stdin and the socket
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(`preview: crashed: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    },
  );
}
