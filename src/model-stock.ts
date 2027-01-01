// A model's own stock, saved in the model: an attribute on the document
// (hew.attr, HEW_API §8), under TinyCutList's plugin id. It lies over the
// stock TinyCutList keeps globally, material by material, as a project's
// --stock file does on the command line. It travels in the .hew, a model
// opened without TinyCutList keeps it untouched, and each change is one undo
// step in Hew. Reading needs `model.read`; writing needs `attributes.write`.

import type { Host } from "./host/host.ts";
import { BLADE, isSafeKey, keyOf, sanitizeStock, type Stock } from "./cutlist/stock.ts";
import type { CutList } from "./cutlist/count.ts";

/** The attribute namespace: the plugin's id, which `attributes.write` lets it write under. */
export const STOCK_NS = "io.github.tinyworkshopdesign.tinycutlist";
export const STOCK_KEY = "stock";

const isStock = (v: unknown): v is Stock => !!v && typeof v === "object" && !Array.isArray(v);

/** The model's own stock, or null when it has none. */
export async function readModelStock(h: Pick<Host, "query">): Promise<Stock | null> {
  const dicts = await h.query("hew.attr.get", { target: "document", ns: STOCK_NS });
  const v = dicts?.[STOCK_NS]?.[STOCK_KEY];
  return isStock(v) ? sanitizeStock(v) : null;
}

/** Saves the model's own stock (one undo step), or removes it with null. */
export async function writeModelStock(h: Pick<Host, "transact">, stock: Stock | null): Promise<void> {
  await h.transact(
    [stock ? { method: "hew.attr.set", params: { target: "document", ns: STOCK_NS, key: STOCK_KEY, value: stock } } : { method: "hew.attr.delete", params: { target: "document", ns: STOCK_NS, key: STOCK_KEY } }],
    { label: stock ? "TinyCutList stock" : "Remove TinyCutList stock" },
  );
}

/** The stock a plan uses: the global one, with the model's own entries over it. */
export function layered(global: Stock, model: Stock | null): Stock {
  const out: Stock = {};
  for (const [k, v] of Object.entries(global)) if (isSafeKey(k)) out[k] = v;
  if (model) for (const [k, v] of Object.entries(model)) if (isSafeKey(k)) out[k] = v;
  return out;
}

/** What the window gets: the layered stock, and which of its entries the model keeps itself. */
export function stockAnswer(global: Stock, model: Stock | null): { stock: Stock; inModel: boolean; modelKeys: string[] } {
  return { stock: layered(global, model), inModel: !!model, modelKeys: model ? Object.keys(model) : [] };
}

/**
 * What the model starts from when its stock is first kept in it: the entries
 * that apply to its materials (and the blade, "*"), as they are now.
 * Guessed entries are left out, so they stay guesses.
 */
export function stockForModel(effective: Stock, cutList: CutList | null): Stock {
  const used = new Set<string>([BLADE]);
  for (const p of cutList?.parts ?? []) used.add(keyOf(p.material));
  const out: Stock = {};
  for (const [k, e] of Object.entries(effective)) if (used.has(k) && !e?.guessed) out[k] = e;
  return out;
}
