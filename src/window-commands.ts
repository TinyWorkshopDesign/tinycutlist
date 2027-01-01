// The window's commands (src/ui/protocol.ts) that don't depend on where they
// run. `tinycutlist serve` (src/serve.ts) answers them over HTTP from hew-cli;
// the plugin (src/plugin/main.ts) answers them to its own window inside Hew.
// Only the stock's storage and how a file is saved differ between the two.

import type { Host } from "./host/host.ts";
import type { CutList } from "./cutlist/count.ts";
import { totals, type CutPlan } from "./cutlist/nesting.ts";
import { formatCsv } from "./cutlist/csv.ts";
import { render } from "./cutlist/render.ts";
import { isSafeKey, sanitizeStockChanges, type Stock } from "./cutlist/stock.ts";
import type { Lengths } from "./cutlist/units.ts";
import type { ExportFormat, Summary } from "./ui/protocol.ts";

export function summarize(cutList: CutList, plan: CutPlan): Summary {
  const sum = (kind: "sheet" | "bar") => plan.groups.filter((g) => g.kind === kind).reduce((s, g) => s + totals(g).stock, 0);
  return {
    parts: cutList.parts.reduce((s, p) => s + p.count, 0),
    rows: cutList.parts.length,
    glueUps: cutList.glueUps.reduce((s, g) => s + g.count, 0),
    open: cutList.open.length,
    sheets: sum("sheet"),
    bars: sum("bar"),
    guessed: plan.groups.filter((g) => g.stock.guessed).length,
  };
}

/** Merges the window's stock edits into `own` (a null entry removes that material), sorted by name. */
export function mergeStock(own: Stock, changes: Record<string, Stock[string] | null>): Stock {
  const clean = sanitizeStockChanges(changes);
  const out: Stock = {};
  for (const [k, v] of Object.entries(own)) if (isSafeKey(k)) out[k] = v;
  for (const [name, entry] of Object.entries(clean)) {
    if (entry === null) delete out[name];
    else {
      const copy = { ...entry };
      delete copy.guessed;
      out[name] = copy;
    }
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Selects the first placement in Hew and frames it. Needs the `view`
 * permission (selection, zoom, enter); reads `hew.query.context`.
 */
export async function showInHew(h: Host, path: string[]): Promise<{ shown: number; how: "part" | "outer" | "none" }> {
  if (!path?.length) return { shown: 0, how: "none" };
  // start from the top level, so the window isn't left inside another component
  await h.transact([{ method: "hew.view.exit_all", params: {} }]).catch(() => {});
  const leaf = path[path.length - 1];
  if (path.length > 1) {
    // a part inside components: open the window down to it, which selects it.
    // An unevenly scaled instance opens in context, not as a session: `stack`
    // stays empty and the entry is in `fallback` (hew3d/hew#60, pre.4).
    await h.transact([{ method: "hew.view.enter", params: { path } }]).catch(() => {});
    const ctx = await h.query("hew.query.context", {});
    if (ctx.stack?.length || ctx.fallback?.length) {
      await h.query("hew.view.zoom_to", { ids: [leaf] }).catch(() => {});
      return { shown: 1, how: "part" };
    }
  }
  // a loose part, or one Hew can't open: select its top-level node and frame it
  await h.query("hew.selection.set", { ids: [path[0]] });
  await h.query("hew.view.zoom_to", { ids: [path[0]] }).catch(() => {});
  return { shown: 1, how: path.length > 1 ? "outer" : "part" };
}

const EXT: Record<ExportFormat, [string, string]> = {
  csv: ["csv", "text/csv"],
  md: ["md", "text/markdown"],
  json: ["json", "application/json"],
  html: ["html", "text/html"],
};

/** The file name an export suggests: the model's name (letters of any alphabet, digits, "_", "." and "-"), with the format's extension. */
export function exportName(title: string, format: ExportFormat): string {
  const stem =
    title
      .normalize("NFC")
      .replace(/\.(skp|hew)$/i, "")
      .replace(/[^\p{L}\p{M}\p{N}_.-]+/gu, "_")
      .replace(/^\.+/, "")
      .slice(0, 180) || "cutlist";
  return `${stem}.${EXT[format][0]}`;
}

/** The parts list for the clipboard: the CSV's columns, tab-separated, which a spreadsheet pastes as a table. */
export function clipboardText(cutList: CutList, decimal?: string): string {
  return formatCsv(cutList, { sep: "\t", decimal });
}

/** The cut list as a file: its suggested name, its type and its text. Markdown and the page write lengths in `lengths`. */
export function exportFile(
  title: string,
  cutList: CutList,
  plan: CutPlan | null,
  format: ExportFormat,
  sep?: string,
  decimal?: string,
  lengths?: Lengths,
): { name: string; mime: string; text: string } {
  return { name: exportName(title, format), mime: `${EXT[format][1]}; charset=utf-8`, text: render(format, title, cutList, plan, sep, decimal, lengths) };
}
