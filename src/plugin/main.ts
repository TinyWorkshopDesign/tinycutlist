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
import { SolveCancelled, planCuts } from "../cutlist/nesting.ts";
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
  surfaces: { handle(name: string, fn: (params: any, ctx: Ctx) => unknown): void; post(window: string, event: string, data?: unknown): boolean };
  events: { on(name: string, fn: (params: any) => void): void };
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

// ---------------------------------------------------------------- bus commands

hew.commands.handle("count_parts", (params: CountOptions | undefined) => commands.count_parts(host, params ?? {}));

hew.commands.handle("cut_list", (params: CutListParams | undefined, ctx: Ctx) =>
  cutList(host, params ?? {}, { solver: async () => solver.solveFor(ctx?.signal), stock: planStock }),
);

hew.commands.handle("get_stock", async () => ({ stock: await storedStock() }));

hew.commands.handle("set_stock", async (params: { stock: Stock; merge?: boolean }) => {
  const stock = params.merge === false ? params.stock : { ...(await storedStock()), ...params.stock };
  await hew.storage.set(STOCK_KEY, stock);
  return { stock };
});

// ---------------------------------------------------------------- the window

/** The last reading of the model, reused until the window asks to read it again, or another document takes this one's place. */
let reading: CutList | null = null;
/** Which document this is, counting the ones Hew put in this window: a plugin's window stays open when that happens. */
let documentNo = 0;

function forgetDocument(): void {
  documentNo++;
  reading = null;
}
/** Hew's window has another document (or the same file read again): what the plugin's window shows is the old one's. */
function documentReplaced(): void {
  forgetDocument();
  hew.surfaces.post("main", "document_replaced");
}
hew.events.on("document_closed", forgetDocument);
hew.events.on("document_opened", documentReplaced);
hew.events.on("document_changed", (e) => {
  if (e?.kind === "reset") documentReplaced(); // opened, created or reverted
});

/** The model's parts: the last reading, or a new one. Read again if the document was replaced meanwhile. */
async function readModel(refresh = false): Promise<CutList> {
  if (reading && !refresh) return reading;
  for (;;) {
    const no = documentNo;
    const read = await countParts(host, {});
    if (no === documentNo) return (reading = read);
  }
}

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

  cut_list: async ({ refresh }, ctx) => {
    const t0 = Date.now();
    const read = await readModel(refresh);
    const plan = await planCuts(read, await planStock(), solver.solveFor(ctx?.signal));
    return { cutList: read, plan, summary: summarize(read, plan), seconds: (Date.now() - t0) / 1000 };
  },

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
      const own = stockForModel(layered(global, await modelStock()), await readModel());
      await writeModelStock(host, own);
      return stockAnswer(global, own);
    }
    await writeModelStock(host, null);
    return stockAnswer(global, null);
  },

  show: async ({ placements }) => showInHew(host, placements[0] ?? []),

  // the press in the window counts for 5 seconds only: ask where to save first, then do the work
  export: async ({ format, sep, decimal }, ctx): Promise<ExportResult> => {
    const no = documentNo;
    const title = await documentTitle();
    const target = await hew.files.saveTarget({ suggested_name: exportName(title, format), formats: [formatId(format, sep)] });
    if (target.cancelled) return { cancelled: true };
    const read = await readModel();
    const plan = format === "csv" ? null : await planCuts(read, await planStock(), solver.solveFor(ctx?.signal));
    // the file was named after the document that was open then
    if (no !== documentNo) throw new Error("another document was opened meanwhile: export again");
    // Markdown and the page in the person's units, as Hew shows them; CSV and JSON in millimetres
    const file = exportFile(title, read, plan, format, sep, decimal, hew.units ? hewLengths(hew.units, { files: true }) : undefined);
    await hew.files.write(target.token, file.text);
    return { saved: true, name: file.name };
  },

  copy: async ({ decimal }): Promise<CopyResult> => {
    const read = await readModel();
    await hew.clipboard.writeText(clipboardText(read, decimal));
    return { copied: true, rows: read.parts.length };
  },
};

for (const [name, fn] of Object.entries(windowCommands)) {
  hew.surfaces.handle(name, (params, ctx) => (fn as (p: unknown, c: Ctx) => Promise<unknown>)(params ?? {}, ctx));
}

// ---------------------------------------------------------------- the Print dialog

/**
 * Work kept for the next call that asks for the same thing. A failure isn't
 * kept, and one that comes from the call that started the work being cancelled
 * is that call's alone: any other waiting for it does the work again.
 */
class Kept<T> {
  private last: { key: string; by: Ctx; work: Promise<T> } | null = null;

  /** `key` null: nothing says it's still the same, so it's made every time. */
  async get(key: string | null, ctx: Ctx, make: () => Promise<T>): Promise<T> {
    for (;;) {
      if (!this.last || key === null || this.last.key !== key) this.last = { key: key ?? "", by: ctx, work: make() };
      const mine = this.last;
      try {
        return await mine.work;
      } catch (e) {
        if (this.last === mine) this.last = null;
        if (!mine.by?.signal?.aborted || ctx?.signal?.aborted) throw e;
      }
    }
  }

  forget(): void {
    this.last = null;
  }
}

/**
 * One reading of the model for the printed pages, kept while the model and the
 * stock stay as they are: Hew asks `count`, then `page` for each index, for
 * every checked set, and again on each option change.
 */
const printing = new Kept<PrintData>();
/** One line drawing per part (its first placement), for the same reading. */
const printDrawings = new Kept<Map<string, Drawing>>();

async function printData(withDrawings: boolean, ctx: Ctx): Promise<PrintData> {
  const [state, stock, title] = await Promise.all([modelState(host), planStock(), documentTitle()]);
  const key = state === null ? null : JSON.stringify([documentNo, state, stock, title]);
  const data = await printing.get(key, ctx, async () => {
    const cutList = await readModel(true);
    return { title, cutList, plan: await planCuts(cutList, stock, solver.solveFor(ctx?.signal)) };
  });
  if (!withDrawings) return data;
  const drawings = await printDrawings.get(key, ctx, async () => {
    const out = new Map<string, Drawing>();
    for (const part of data.cutList.parts) {
      const d = await partDrawing(host, part);
      // a cancelled call's reads fail, which isn't Hew having no drawing
      if (ctx?.signal?.aborted) throw new SolveCancelled();
      if (d) out.set(part.label, d);
    }
    return out;
  });
  return { ...data, drawings };
}

/** Each set's last pages, so `page` after `count` with the same params doesn't make them again. */
const lastPages: Record<PageSet, Kept<Item[][]>> = { diagrams: new Kept(), list: new Kept(), labels: new Kept() };

function printPages(set: PageSet, params: PrintParams, ctx: Ctx): Promise<Item[][]> {
  const { index: _index, ...rest } = params;
  return lastPages[set].get(JSON.stringify(rest), ctx, async () => {
    const data = await printData(set === "labels" && params.options.drawing !== false, ctx);
    const lengths = hew.units ? hewLengths(hew.units, { files: true }) : MILLIMETRES;
    const out = pages(set, data, params, lengths);
    // Hew refuses the whole set for one bad page: say which, here, rather than "could not make these pages"
    out.forEach((items, i) => {
      const problems = checkPage(items);
      if (problems.length) throw new Error(`${set} page ${i}: ${problems.slice(0, 3).join("; ")}`);
    });
    return out;
  });
}

const SETS: Record<string, PageSet> = { diagrams: "diagrams", cutlist: "list", labels: "labels" };
for (const [prefix, set] of Object.entries(SETS)) {
  hew.commands.handle(`${prefix}.count`, async (params: PrintParams, ctx: Ctx) => {
    // a new count is a new ask: the model or the stock may have changed since the last one
    lastPages[set].forget();
    return { pages: (await printPages(set, params, ctx)).length };
  });
  hew.commands.handle(`${prefix}.page`, async (params: PrintParams, ctx: Ctx) => {
    const all = await printPages(set, params, ctx);
    return { items: all[params.index ?? 0] ?? [] };
  });
}
