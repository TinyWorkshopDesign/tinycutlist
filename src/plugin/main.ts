// The plugin's background script inside Hew (`main` in the package's
// hew-plugin.json). tools/plugin-build.ts bundles it into one classic script,
// which Hew runs in the plugin's Worker after the SDK runtime has defined
// `hew`. It does two jobs:
//
//   - it answers bus commands (count_parts, cut_list, get_stock, set_stock),
//     for an agent, hew-cli or another plugin; their schemas are in
//     hew-plugin.json;
//   - it answers its own window (ui/index.html, src/ui/app.ts) through
//     hew.surfaces: the commands `tinycutlist serve` answers over HTTP
//     (src/ui/protocol.ts), from the same handlers (src/window-commands.ts).

import { commands, cutList, type CutListParams } from "../background.ts";
import { countParts, type CountOptions, type CutList } from "../cutlist/count.ts";
import { planCuts } from "../cutlist/nesting.ts";
import type { Stock } from "../cutlist/stock.ts";
import { hewLengths, type HewUnits } from "../cutlist/units.ts";
import { SdkHost, type SdkHew } from "../host/sdk.ts";
import type { Commands, CopyResult, ExportFormat, ExportResult, Info } from "../ui/protocol.ts";
import { clipboardText, exportFile, exportName, mergeStock, showInHew, summarize } from "../window-commands.ts";
import { layered, readModelStock, stockAnswer, stockForModel, writeModelStock } from "../model-stock.ts";
import { WebSolver, type Assets } from "./solver.ts";
import { documentTitle as readTitle, modelState, partDrawing } from "../print/data.ts";
import { checkPage, type Item, type PrintParams } from "../print/items.ts";
import { pages, type Drawing, type PageSet, type PrintData } from "../print/pages.ts";
import { MILLIMETRES } from "../cutlist/units.ts";

type Ctx = { signal: AbortSignal };
declare const hew: SdkHew & {
  assets: Assets;
  units?: HewUnits;
  storage: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> };
  commands: { handle(id: string, fn: (params: any, ctx: Ctx) => unknown): void };
  surfaces: { handle(name: string, fn: (params: any, ctx: Ctx) => unknown): void };
  files: {
    saveTarget(opts: { suggested_name?: string; formats: string[] }): Promise<{ cancelled: true } | { cancelled: false; token: string; format_id: string }>;
    write(token: string, data: string): Promise<{ saved: true }>;
  };
  clipboard: { writeText(text: string): Promise<unknown> };
};
/** The package's version, set by tools/plugin-build.ts. */
declare const TINYCUTLIST_VERSION: string;

/** The stock the plugin keeps (material name → entry), in its own storage: the plugin's global stock file. A model can keep its own over it (src/model-stock.ts). */
const STOCK_KEY = "stock";

const host = new SdkHost(hew);
const solver = new WebSolver(hew.assets);

async function storedStock(): Promise<Stock> {
  const s = await hew.storage.get(STOCK_KEY);
  return s && typeof s === "object" && !Array.isArray(s) ? (s as Stock) : {};
}

/** The model's own stock, or null: also when Hew can't say, so a plan still runs on the global one. */
async function modelStock(): Promise<Stock | null> {
  try {
    return await readModelStock(host);
  } catch (e) {
    console.warn(`TinyCutList: no stock from the model (${(e as Error)?.message ?? e})`);
    return null;
  }
}

/** The stock plans use: the global one, with the model's own over it. */
async function planStock(): Promise<Stock> {
  return layered(await storedStock(), await modelStock());
}

/** A call that times out or is cancelled must not leave a solve running for the next one. */
function stopOnAbort<T>(ctx: Ctx | undefined, run: () => Promise<T>): Promise<T> {
  if (!ctx?.signal) return run();
  const abort = () => solver.stop("the command was cancelled");
  ctx.signal.addEventListener("abort", abort, { once: true });
  return run().finally(() => ctx.signal.removeEventListener("abort", abort));
}

// ---------------------------------------------------------------- bus commands

hew.commands.handle("count_parts", (params: CountOptions | undefined) => commands.count_parts(host, params ?? {}));

hew.commands.handle("cut_list", (params: CutListParams | undefined, ctx: Ctx) =>
  stopOnAbort(ctx, () => cutList(host, params ?? {}, { solver: async () => solver.solve, stock: planStock })),
);

hew.commands.handle("get_stock", async () => ({ stock: await storedStock() }));

hew.commands.handle("set_stock", async (params: { stock: Stock; merge?: boolean }) => {
  const stock = params.merge === false ? params.stock : { ...(await storedStock()), ...params.stock };
  await hew.storage.set(STOCK_KEY, stock);
  return { stock };
});

// ---------------------------------------------------------------- the window

/** The last reading of the model, reused until the window asks to read it again. */
let reading: CutList | null = null;

/** The model's name for the window, the export's file name and the printed pages: `hew.meta.documents`, without the extension. */
const documentTitle = () => readTitle(host);

type WindowHandlers = { [C in keyof Commands]: (params: Commands[C]["params"], ctx: Ctx) => Promise<Commands[C]["result"]> };

/** Export format ids in hew-plugin.json: one per format, and a CSV with ";" for Excel set to a comma decimal. */
const formatId = (format: ExportFormat, sep?: string) => (format === "csv" && sep === ";" ? "csv-semicolon" : format);

const windowCommands: WindowHandlers = {
  info: async (): Promise<Info> => ({
    title: await documentTitle(),
    live: true,
    canShow: true,
    stockWhere: "TinyCutList's storage in Hew",
    modelStock: true,
    version: TINYCUTLIST_VERSION,
  }),

  cut_list: ({ refresh }, ctx) =>
    stopOnAbort(ctx, async () => {
      const t0 = Date.now();
      if (refresh || !reading) reading = await countParts(host, {});
      const plan = await planCuts(reading, await planStock(), solver.solve);
      return { cutList: reading, plan, summary: summarize(reading, plan), seconds: (Date.now() - t0) / 1000 };
    }),

  get_stock: async () => {
    const own = await modelStock();
    return stockAnswer(await storedStock(), own);
  },

  // changes go where the stock is kept: the model's own (one undo step in Hew), else the global one
  set_stock: async ({ stock: changes }) => {
    const own = await modelStock();
    if (own) {
      const stock = mergeStock(own, changes);
      await writeModelStock(host, stock);
      return stockAnswer(await storedStock(), stock);
    }
    const stock = mergeStock(await storedStock(), changes);
    await hew.storage.set(STOCK_KEY, stock);
    return stockAnswer(stock, null);
  },

  // on: the model starts from the entries its materials use now; off: the model's own goes (Undo in Hew brings it back)
  keep_in_model: async ({ on }) => {
    const global = await storedStock();
    if (on) {
      reading ??= await countParts(host, {});
      const own = stockForModel(layered(global, await modelStock()), reading);
      await writeModelStock(host, own);
      return stockAnswer(global, own);
    }
    await writeModelStock(host, null);
    return stockAnswer(global, null);
  },

  show: async ({ placements }) => showInHew(host, placements[0] ?? []),

  // the press in the window counts for 5 seconds only: ask where to save first, then do the work
  export: async ({ format, sep, decimal }, ctx): Promise<ExportResult> => {
    const title = await documentTitle();
    const target = await hew.files.saveTarget({ suggested_name: exportName(title, format), formats: [formatId(format, sep)] });
    if (target.cancelled) return { cancelled: true };
    return stopOnAbort(ctx, async () => {
      reading ??= await countParts(host, {});
      const plan = format === "csv" ? null : await planCuts(reading, await planStock(), solver.solve);
      // Markdown and the page in the person's units, as Hew shows them; CSV and JSON in millimetres
      const file = exportFile(title, reading, plan, format, sep, decimal, hew.units ? hewLengths(hew.units, { files: true }) : undefined);
      await hew.files.write(target.token, file.text);
      return { saved: true, name: file.name };
    });
  },

  copy: async ({ decimal }, ctx): Promise<CopyResult> =>
    stopOnAbort(ctx, async () => {
      reading ??= await countParts(host, {});
      await hew.clipboard.writeText(clipboardText(reading, decimal));
      return { copied: true, rows: reading.parts.length };
    }),
};

for (const [name, fn] of Object.entries(windowCommands)) {
  hew.surfaces.handle(name, (params, ctx) => (fn as (p: unknown, c: Ctx) => Promise<unknown>)(params ?? {}, ctx));
}

// ---------------------------------------------------------------- the Print dialog

/**
 * One reading of the model for the printed pages, kept while the model and the
 * stock stay as they are: Hew asks `count`, then `page` for each index, for
 * every checked set, and again on each option change.
 */
let printing: { key: string; data: Promise<PrintData>; drawings?: Promise<Map<string, Drawing>> } | null = null;

async function printData(withDrawings: boolean, ctx: Ctx): Promise<PrintData> {
  const [state, stock, title] = await Promise.all([modelState(host), planStock(), documentTitle()]);
  const key = state === null ? null : JSON.stringify([state, stock, title]);
  if (!printing || key === null || printing.key !== key) {
    const data = stopOnAbort(ctx, async () => {
      const cutList = await countParts(host, {});
      reading = cutList;
      return { title, cutList, plan: await planCuts(cutList, stock, solver.solve) };
    });
    printing = { key: key ?? "", data };
    data.catch(() => (printing = null));
  }
  const p = printing;
  const data = await p.data;
  if (!withDrawings) return data;
  // one line drawing per part (its first placement), read once for this reading
  p.drawings ??= (async () => {
    const out = new Map<string, Drawing>();
    for (const part of data.cutList.parts) {
      const d = await partDrawing(host, part);
      if (d) out.set(part.object, d);
    }
    return out;
  })();
  return { ...data, drawings: await p.drawings };
}

/** Each set's last pages, so `page` after `count` with the same params doesn't make them again. */
const lastPages = new Map<PageSet, { key: string; pages: Promise<Item[][]> }>();

function printPages(set: PageSet, params: PrintParams, ctx: Ctx): Promise<Item[][]> {
  const { index: _index, ...rest } = params;
  const key = JSON.stringify([set, rest]);
  let last = lastPages.get(set);
  if (last?.key !== key) {
    const made = (async () => {
      const data = await printData(set === "labels" && params.options.drawing !== false, ctx);
      const lengths = hew.units ? hewLengths(hew.units, { files: true }) : MILLIMETRES;
      const out = pages(set, data, params, lengths);
      // Hew refuses the whole set for one bad page: say which, here, rather than "could not make these pages"
      out.forEach((items, i) => {
        const problems = checkPage(items);
        if (problems.length) throw new Error(`${set} page ${i}: ${problems.slice(0, 3).join("; ")}`);
      });
      return out;
    })();
    last = { key, pages: made };
    lastPages.set(set, last);
    made.catch(() => lastPages.delete(set));
  }
  return last.pages;
}

const SETS: Record<string, PageSet> = { diagrams: "diagrams", cutlist: "list", labels: "labels" };
for (const [prefix, set] of Object.entries(SETS)) {
  hew.commands.handle(`${prefix}.count`, async (params: PrintParams, ctx: Ctx) => {
    // a new count is a new ask: the model or the stock may have changed since the last one
    lastPages.delete(set);
    return { pages: (await printPages(set, params, ctx)).length };
  });
  hew.commands.handle(`${prefix}.page`, async (params: PrintParams, ctx: Ctx) => {
    const all = await printPages(set, params, ctx);
    return { items: all[params.index ?? 0] ?? [] };
  });
}
