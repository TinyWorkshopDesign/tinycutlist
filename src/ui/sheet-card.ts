// The sheet sizes shown and saved by a material card.
import type { StockEntry, ThicknessSheets } from "../cutlist/stock.ts";

export function splitSheets(entry: StockEntry, thicknesses: number[]): boolean {
  // A single visible thickness may still belong to a stock shared by many models.
  return !entry.sameSheets && (thicknesses.length > 1 || !!Object.keys(entry.byThickness ?? {}).length);
}

export function updateThicknesses(previous: StockEntry | undefined, edits: [string, ThicknessSheets][]) {
  // Keep the material's fallback for unseen thicknesses. Only a new split
  // needs to seed that fallback from its first block.
  const base = previous?.byThickness && (previous.sheets?.length || previous.preset)
    ? { sheets: previous.sheets, preset: previous.preset }
    : edits[0]?.[1];
  return { ...base, byThickness: { ...previous?.byThickness, ...Object.fromEntries(edits) } };
}
