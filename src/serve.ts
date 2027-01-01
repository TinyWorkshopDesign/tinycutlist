// tinycutlist serve: the window, in a browser, until Hew can host it (M3).
//
// It answers the window's commands (src/ui/protocol.ts) over HTTP, on
// 127.0.0.1 only, from one hew-cli session: a model file opened privately, or
// the document open in Hew (--live, read-only except for "show in Hew", which
// selects and frames). The stock is the command line's: the global stock file,
// or a project's own with --stock.
//
//   node src/serve.ts <model.hew | model.skp> | --live [--document <ref>] [--port 8790] [--stock <file>]

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { HewCliHost } from "./host/hew-cli.ts";
import { countParts, type CutList } from "./cutlist/count.ts";
import { planCuts } from "./cutlist/nesting.ts";
import { sanitizeStockChanges } from "./cutlist/stock.ts";
import { globalStockPath, loadStock, readStock, writeStockFile } from "./stock-file.ts";
import { loadSolver } from "./solver.ts";
import { documentMark, replaced, type DocumentMark } from "./live-document.ts";
import { liveTitle } from "./live-title.ts";
import type { Command, Commands, Info, Summary } from "./ui/protocol.ts";
import { clipboardText, exportFile, mergeStock, showInHew, summarize } from "./window-commands.ts";
import { layered, readModelStock, stockAnswer, stockForModel, writeModelStock } from "./model-stock.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version as string;

export const SERVE_USAGE = `tinycutlist serve — the TinyCutList window, in your browser

USAGE
    tinycutlist serve <model.hew | model.skp> [--port 8790] [--stock <file>]
    tinycutlist serve --live [--document <ref>] [--port 8790] [--stock <file>]

    Opens on http://127.0.0.1:<port>, for this computer only. A file opens in a
    private session and is never written back. --live reads the document open in
    Hew, and changes nothing in it: "Show in Hew" only selects and frames.
    Stock changes go to the global stock file, or to --stock's file. A model
    that keeps its own stock (saved in it by TinyCutList in Hew) has it over
    the file's; with --live, changes then go to the model.
`;

export type Handlers = { [C in Command]: (params: Commands[C]["params"]) => Promise<Commands[C]["result"]> };

const EXPORT_FORMATS = new Set(["csv", "md", "json", "html"]);
const HTML_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const MAX_BODY_BYTES = 1_000_000;

class PayloadTooLargeError extends Error {}

export function createServeServer(opts: { html: string; js: string; handlers: Handlers; port: () => number }): Server {
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const port = opts.port();
      const host = req.headers.host;
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, "text/plain", "forbidden");
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      if (req.method === "GET" && url.pathname === "/") return send(res, 200, "text/html; charset=utf-8", opts.html);
      if (req.method === "GET" && url.pathname === "/app.js") return send(res, 200, "text/javascript; charset=utf-8", opts.js);
      if (req.method === "POST" && url.pathname.startsWith("/api/")) {
        // the page is the only caller: refuse requests without a matching loopback origin or JSON content-type
        const origin = req.headers.origin;
        if (origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) return send(res, 403, "text/plain", "forbidden");
        const contentType = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
        if (contentType !== "application/json") return send(res, 415, "text/plain", "unsupported media type");
        const command = url.pathname.slice(5) as Command;
        if (!Object.hasOwn(opts.handlers, command)) return send(res, 404, "text/plain", "unknown command");
        let rawBody: string;
        try {
          rawBody = await body(req);
        } catch (e: any) {
          if (e instanceof PayloadTooLargeError) return send(res, 413, "text/plain", "request too large");
          throw e;
        }
        let params: unknown;
        try {
          params = JSON.parse(rawBody || "{}");
        } catch {
          return send(res, 400, "application/json", JSON.stringify({ error: "invalid JSON", refusal: null }));
        }
        if (!params || typeof params !== "object" || Array.isArray(params)) {
          return send(res, 400, "application/json", JSON.stringify({ error: "expected a JSON object", refusal: null }));
        }
        try {
          const result = await (opts.handlers[command] as (p: unknown) => Promise<unknown>)(params);
          return send(res, 200, "application/json", JSON.stringify(result));
        } catch (e: any) {
          return send(res, 400, "application/json", JSON.stringify({ error: e?.message ?? String(e), refusal: e?.refusal ?? null }));
        }
      }
      send(res, 404, "text/plain", "not found");
    } catch (e: any) {
      send(res, 500, "text/plain", e?.message ?? String(e));
    }
  });
}

export async function serve(argv: string[]): Promise<void> {
  const { values: o, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      live: { type: "boolean" },
      document: { type: "string" },
      port: { type: "string" },
      stock: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (o.help) {
    process.stdout.write(SERVE_USAGE);
    return;
  }
  if (o.live ? positionals.length > 0 : positionals.length !== 1) throw new Error(o.live ? "--live takes no model file" : `give one model file, or --live\n\n${SERVE_USAGE}`);
  const file = positionals[0] ? resolve(positionals[0]) : null;
  if (file && !existsSync(file)) throw new Error(`no such file: ${file}`);
  const port = Number(o.port ?? 8790);
  const stockPath = o.stock ? resolve(o.stock) : globalStockPath();
  const stockPaths = o.stock ? [globalStockPath(), stockPath] : [globalStockPath()];

  // one hew-cli session, started on first use and again if it went away (Hew restarted)
  let host: HewCliHost | null = null;
  const hostArgs = o.live ? ["--live", ...(o.document ? ["--document", o.document] : [])] : [];
  async function withHost<T>(f: (h: HewCliHost) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      if (!host) {
        host = await HewCliHost.start(undefined, hostArgs);
        if (file) await host.open(file);
      }
      try {
        return await f(host);
      } catch (e: any) {
        if (attempt > 0 || e?.refusal) throw e;
        host.close();
        host = null; // the session died: start a new one and try once more
      }
    }
  }

  const solver = loadSolver();
  let cutList: CutList | null = null;
  let readFrom: DocumentMark | null = null; // with --live, the document `cutList` is of
  const mark = () => (o.live ? withHost((h) => documentMark(h)) : Promise.resolve(null));
  const readModel = async () => {
    readFrom = await mark();
    return (cutList = await withHost((h) => countParts(h, {})));
  };
  /** The parts the window shows, for work on them: refused when Hew has another document open by now. */
  const shownParts = async () => {
    if (!cutList) return readModel();
    if (replaced(readFrom, await mark())) throw new Error("Hew has another document open now: press Refresh to read it");
    return cutList;
  };
  // the model's own stock, over the files' (src/model-stock.ts); kept in the model only with --live, where the document is Hew's
  const modelStock = () => withHost((h) => readModelStock(h)).catch(() => null);
  const planStock = async () => layered(loadStock(stockPaths), await modelStock());
  const writeFile = (stock: ReturnType<typeof readStock>) => writeStockFile(stockPath, stock);

  // with --live, the document the session reads: another window can be in front by now
  const title = async () => (file ? basename(file) : ((await mark())?.title ?? liveTitle(o.document) ?? "Hew: open document").replace(/ — Hew( · Preview)?$/, ""));

  const get_stock = async () => {
    const own = await modelStock();
    return stockAnswer(loadStock(stockPaths), own);
  };

  const handlers: Handlers = {
    info: async (): Promise<Info> => ({
      title: await title(),
      live: !!o.live,
      canShow: !!o.live,
      stockWhere: stockPath.replace(homedir(), "~"),
      modelStock: !!o.live,
      version,
    }),
    cut_list: async ({ refresh }) => {
      const t0 = Date.now();
      const read = refresh || !cutList || replaced(readFrom, await mark()) ? await readModel() : cutList;
      const plan = await planCuts(read, await planStock(), await solver);
      const summary: Summary = summarize(read, plan);
      return { cutList: read, plan, summary, seconds: (Date.now() - t0) / 1000 };
    },
    get_stock,
    set_stock: async ({ stock: rawChanges }) => {
      const changes = sanitizeStockChanges(rawChanges);
      const own = await modelStock();
      // on a file the model's stock can't be written back: its entries are changed in Hew, or with --live
      if (own && !o.live) {
        const kept = Object.keys(changes).filter((k) => Object.hasOwn(own, k));
        if (kept.length) throw new Error(`${kept.join(", ")}: kept in the model, so it's changed in Hew (or with serve --live), not here`);
      }
      if (own && o.live) {
        const stock = mergeStock(own, changes);
        await withHost((h) => writeModelStock(h, stock));
        return stockAnswer(loadStock(stockPaths), stock);
      }
      writeFile(mergeStock(readStock(stockPath), changes));
      return get_stock();
    },
    keep_in_model: async ({ on }) => {
      if (!o.live) throw new Error("The stock is kept in the model only with serve --live, on the document open in Hew");
      if (on) {
        const parts = await shownParts();
        const own = stockForModel(await planStock(), parts);
        await withHost((h) => writeModelStock(h, own));
      } else await withHost((h) => writeModelStock(h, null));
      return get_stock();
    },
    show: async ({ placements }) => {
      if (!o.live) throw new Error("Show in Hew works on the document open in Hew (serve --live)");
      const path = placements[0];
      if (!path?.length) return { shown: 0, how: "none" };
      return withHost((h) => showInHew(h, path));
    },
    export: async ({ format, sep, decimal }) => {
      if (!EXPORT_FORMATS.has(format)) throw new Error(`unknown format "${format}": use md, csv, json or html`);
      const parts = await shownParts();
      const plan = format !== "csv" ? await planCuts(parts, await planStock(), await solver) : null;
      return exportFile(await title(), parts, plan, format, sep, decimal);
    },
    copy: async ({ decimal }) => {
      const parts = await shownParts();
      return { text: clipboardText(parts, decimal), rows: parts.parts.length };
    },
  };

  const { html, js } = await buildUi();

  let boundPort = port;
  const server = createServeServer({ html, js, handlers, port: () => boundPort });
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", () => {
      boundPort = (server.address() as AddressInfo).port;
      ok();
    });
  });
  process.stderr.write(`TinyCutList: http://127.0.0.1:${boundPort} (${o.live ? "document open in Hew" : file}); stock: ${stockPath}. Ctrl-C stops it.\n`);
  const stop = () => {
    host?.close();
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

function send(res: ServerResponse, status: number, type: string, text: string) {
  const headers: Record<string, string> = {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
  if (type.startsWith("text/html")) headers["Content-Security-Policy"] = HTML_CSP;
  res.writeHead(status, headers);
  res.end(text);
}

function body(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    req.on("data", (c: Buffer | string) => {
      if (settled) return;
      const buf = typeof c === "string" ? Buffer.from(c) : c;
      bytes += buf.length;
      if (bytes > MAX_BODY_BYTES) {
        settled = true;
        chunks.length = 0;
        req.destroy();
        fail(new PayloadTooLargeError("request too large"));
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (!settled) {
        settled = true;
        ok(Buffer.concat(chunks).toString("utf8"));
      }
    });
    req.on("error", (e) => {
      if (!settled) {
        settled = true;
        fail(e);
      }
    });
  });
}

/** The window's page and its script, bundled from src/ui/ (esbuild, a dev dependency). */
async function buildUi(): Promise<{ html: string; js: string }> {
  const { build } = await import("esbuild");
  const out = await build({
    entryPoints: [`${root}src/ui/app.ts`],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    logLevel: "warning",
  });
  const html = readFileSync(`${root}src/ui/index.html`, "utf8");
  return { html, js: out.outputFiles[0].text };
}

if (import.meta.main) {
  serve(process.argv.slice(2)).catch((e) => {
    process.stderr.write(`tinycutlist serve: ${e.message}\n`);
    process.exit(1);
  });
}
