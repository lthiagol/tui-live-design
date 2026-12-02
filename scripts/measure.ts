// make measure — print this terminal's cols×rows and its matching preset;
// --apply sends the size to a canvas design (same rules as the toolbar dropdown).
// Run it in the terminal you actually design for (e.g. Moshi on an iPad).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describeSize } from "../src/shared/terminals.js";
import { isValidDesignName } from "../src/shared/names.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_URL = "http://127.0.0.1:7422";
/** a drag-resize fires many SIGWINCHes; apply only once it settles */
const DEBOUNCE_MS = 400;

export interface MeasureArgs {
  watch: boolean;
  /** design to resize; undefined = don't apply */
  apply?: string;
  url?: string;
  help: boolean;
}

export function parseArgs(argv: string[]): MeasureArgs {
  const out: MeasureArgs = { watch: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const next = argv[i + 1];
    // a value is the following argument, unless that is another flag
    const value = next !== undefined && !next.startsWith("--") ? next : undefined;
    if (arg === "--watch") {
      out.watch = true;
    } else if (arg === "--help" || arg === "-h") {
      out.help = true;
    } else if (arg === "--apply") {
      const design = value ?? "default";
      if (!isValidDesignName(design)) throw new Error(`invalid design name "${design}"`);
      out.apply = design;
      if (value !== undefined) i++;
    } else if (arg === "--url") {
      if (value === undefined) throw new Error("--url needs a value");
      try {
        new URL(value);
      } catch {
        throw new Error(`invalid --url "${value}"`);
      }
      out.url = value;
      i++;
    } else {
      throw new Error(`unknown argument "${arg}"`);
    }
  }
  return out;
}

/** Same order as the server: $TUI_LIVE_TOKEN, else .design-token at the repo root. */
export function loadToken(env: NodeJS.ProcessEnv = process.env, repo = REPO): string {
  const fromEnv = env.TUI_LIVE_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const file = path.join(repo, ".design-token");
  if (existsSync(file)) {
    const token = readFileSync(file, "utf8").trim();
    if (token) return token;
  }
  throw new Error("no auth token: set TUI_LIVE_TOKEN, or start the canvas once so .design-token exists");
}

export function usage(): string {
  return [
    "usage: make measure [ARGS=\"--watch --apply [design] --url <url>\"]",
    "       node_modules/.bin/tsx scripts/measure.ts [--watch] [--apply [design]] [--url <url>]",
    "",
    "  prints this terminal's size and its matching preset",
    "  --watch           reprint on every resize; with --apply, re-apply each time",
    "  --apply [design]  resize that canvas design to this terminal (default: default)",
    "  --url <url>       canvas URL (default: $TUI_URL, else http://127.0.0.1:7422)",
    "  token: $TUI_LIVE_TOKEN, else .design-token at the repo root",
  ].join("\n");
}

interface ResizeReply {
  /** true when the canvas now has this size (applied, or already had it) */
  ok: boolean;
  line: string;
}

/** undici's "fetch failed" keeps the real reason (ECONNREFUSED, ...) in err.cause */
export function failureLine(err: unknown, url: string): string {
  const msg = err instanceof Error ? err.message : String(err);
  const cause = (err as { cause?: { code?: string; message?: string } } | null)?.cause;
  const detail = cause ? ` (${cause.code ?? cause.message})` : "";
  return `apply failed: ${msg}${detail} (is the canvas running at ${url}?)`;
}

async function sendResize(
  url: string,
  token: string,
  design: string,
  cols: number,
  rows: number,
): Promise<ResizeReply> {
  const res = await fetch(`${url}/api/design/resize?design=${encodeURIComponent(design)}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ cols, rows }),
  });
  if (res.status === 401) {
    return { ok: false, line: "refused: token rejected (401) — check TUI_LIVE_TOKEN / .design-token" };
  }
  const data = (await res.json().catch(() => undefined)) as { ok?: boolean; rev?: number; error?: string } | undefined;
  if (res.ok && data?.ok) return { ok: true, line: `applied → rev ${data.rev}` };
  const error = data?.error ?? `HTTP ${res.status}`;
  const already = /^already (\d+)x(\d+)$/.exec(error);
  if (already) return { ok: true, line: `unchanged: canvas already at ${already[1]}×${already[2]}` };
  return { ok: false, line: `refused: ${error}` };
}

export async function main(argv: string[]): Promise<number> {
  let args: MeasureArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error(`measure: ${err instanceof Error ? err.message : err}\n\n${usage()}`);
    return 2;
  }
  if (args.help) {
    console.log(usage());
    return 0;
  }
  const out = process.stdout;
  if (!out.isTTY) {
    console.error("measure: run this in an interactive terminal (stdout is not a TTY)");
    return 2;
  }

  const url = (args.url ?? process.env.TUI_URL ?? DEFAULT_URL).replace(/\/+$/, "");
  let token = "";
  if (args.apply !== undefined) {
    try {
      token = loadToken();
    } catch (err) {
      console.error(`measure: ${err instanceof Error ? err.message : err}`);
      return 2;
    }
  }

  const measure = () => ({ cols: out.columns, rows: out.rows });
  const report = () => {
    const { cols, rows } = measure();
    console.log(describeSize(cols, rows));
  };
  const send = async (design: string, cols: number, rows: number): Promise<ResizeReply> => {
    try {
      return await sendResize(url, token, design, cols, rows);
    } catch (err) {
      return { ok: false, line: failureLine(err, url) };
    }
  };

  if (!args.watch) {
    report();
    if (args.apply === undefined) return 0;
    const { cols, rows } = measure();
    const reply = await send(args.apply, cols, rows);
    console.log(reply.line);
    return reply.ok ? 0 : 1;
  }

  // --watch: one request in flight at a time; a resize that lands meanwhile
  // is applied right after, with the size read at that moment.
  let inFlight = false;
  let dirty = false;
  let timer: NodeJS.Timeout | undefined;
  const applyLatest = async (design: string): Promise<void> => {
    if (inFlight) {
      dirty = true;
      return;
    }
    inFlight = true;
    try {
      do {
        dirty = false;
        const { cols, rows } = measure();
        console.log((await send(design, cols, rows)).line);
      } while (dirty);
    } finally {
      inFlight = false;
    }
  };
  const onResize = () => {
    report();
    if (args.apply === undefined) return;
    const design = args.apply;
    clearTimeout(timer);
    timer = setTimeout(() => void applyLatest(design), DEBOUNCE_MS);
  };

  report();
  out.on("resize", onResize);
  // a resize listener alone does not keep the event loop alive
  const keepAlive = setInterval(() => {}, 1 << 30);
  if (args.apply !== undefined) void applyLatest(args.apply);

  await new Promise<void>((resolve) => {
    const stop = () => {
      out.off("resize", onResize);
      clearTimeout(timer);
      clearInterval(keepAlive);
      resolve();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
