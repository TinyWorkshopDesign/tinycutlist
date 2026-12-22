// What the window asks for and what it gets back. The same commands run behind
// two bridges: `tinycutlist serve` answers them over HTTP (src/serve.ts), and
// inside Hew the plugin's background answers them to its own window
// (src/plugin/main.ts). The window only ever talks through a Bridge.

import type { CutList } from "../cutlist/count.ts";
import type { CutPlan } from "../cutlist/nesting.ts";
import type { Stock } from "../cutlist/stock.ts";

export type Summary = { parts: number; rows: number; glueUps: number; open: number; sheets: number; bars: number; guessed: number };

export type Info = {
  /** The model's name, as the window shows it. */
  title: string;
  /** Reading the document open in Hew (else a file in a private session). */
  live: boolean;
  /** "Show in Hew" works: only on the open document. */
  canShow: boolean;
  /** Where the stock is kept, in words ("~/.config/tinycutlist/stock.json", "the plugin's storage"). */
  stockWhere: string;
  /** The stock can be kept in the model itself (inside Hew, with `attributes.write`). */
  modelStock: boolean;
  version: string;
};

/** `modelKeys`: the entries (material names, "*" for the blade) the model keeps itself; the others come from the global stock. */
export type StockAnswer = { stock: Stock; inModel: boolean; modelKeys: string[] };

export type ExportFormat = "csv" | "md" | "json" | "html";

export type ExportResult = { name: string; mime: string; text: string } | { saved: true; name: string } | { cancelled: true };

/** `rows`: the parts copied. Over HTTP the page gets the text and copies it itself; inside Hew the background has copied it. */
export type CopyResult = { text: string; rows: number } | { copied: true; rows: number };

export type Commands = {
  info: { params: Record<string, never>; result: Info };
  /** The cut list and its plans. `refresh` reads the model again (else the last reading is reused, and only the plans are redone). */
  cut_list: { params: { refresh?: boolean }; result: { cutList: CutList; plan: CutPlan; summary: Summary; seconds: number } };
  /** The stock plans use. `inModel`: the model keeps its own, which lies over the global one and takes the window's changes. */
  get_stock: { params: Record<string, never>; result: StockAnswer };
  /** Merges the given entries into the stock (a null entry removes that material's entry): the model's own when it keeps one, else the global one. */
  set_stock: { params: { stock: Record<string, Stock[string] | null> }; result: StockAnswer };
  /** Starts keeping the stock in the model (from the entries its materials use now), or stops and removes it from the model. */
  keep_in_model: { params: { on: boolean }; result: StockAnswer };
  /**
   * Selects the first placement in Hew and frames it. `how`: "part" when the
   * part itself is selected, "outer" when Hew couldn't open the components
   * around it and its top-level component is selected instead.
   */
  show: { params: { placements: string[][] }; result: { shown: number; how: "part" | "outer" | "none" } };
  /**
   * The cut list as a file. Over HTTP the page gets the text and saves it
   * itself; inside Hew the background asks the person where to save it and
   * writes it, and answers `saved` or `cancelled`.
   */
  export: { params: { format: ExportFormat; sep?: string; decimal?: string }; result: ExportResult };
  /** The parts list on the clipboard, tab-separated with a header row: it pastes into a spreadsheet as a table. */
  copy: { params: { decimal?: string }; result: CopyResult };
};

export type Command = keyof Commands;

export interface Bridge {
  call<C extends Command>(command: C, params: Commands[C]["params"]): Promise<Commands[C]["result"]>;
}
