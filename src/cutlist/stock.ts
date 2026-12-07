// What each material is cut from: sheets, bars, or nothing (parts list only).
//
// A stock file maps a material's name in the model to an entry. The global
// file (~/.config/tinycutlist/stock.json) carries over from one model to the
// next; a project's own file (--stock) overrides it, material by material.
// A material neither file knows gets an entry guessed from its name and type,
// marked `guessed`, so the user knows to check it.
//
// One key isn't a material: "*" holds the saw's blade, `{ "kerf": 3.2 }`. Its
// kerf goes to every sheet or bar material that doesn't give its own. With
// `sync` (the window's "same kerf for every material"), turning it on also
// clears the materials' own kerfs; one set afterwards still wins.
//
// This file is pure, so the plugin inside Hew can use it; reading and writing
// stock files on disk is in src/stock-file.ts, for the command line.

import type { MaterialType } from "./materials.ts";
import { PRESETS, presetFor } from "./presets.ts";

export type StockEntry = {
  /** sheet: cut from panels or boards (2D); bar: cut from lengths (1D); list: parts list only. */
  kind: "sheet" | "bar" | "list";
  /** Panel or board sizes, length × width in mm. */
  sheets?: [number, number][];
  /** Bar lengths in mm. */
  bars?: number[];
  /** Blade width, mm. */
  kerf?: number;
  /** Trimmed off each edge of a sheet, or each end of a bar, mm. */
  trim?: number;
  /** Parts keep their length along the sheet's length (veneered plywood, boards). */
  grain?: boolean;
  /** A preset's id (src/cutlist/presets.ts): its sheet sizes and grain, unless the entry sets its own. */
  preset?: string;
  /**
   * Sheets: other sizes for some thicknesses, by thickness in mm ("18"). A
   * thickness that isn't here is cut from the entry's own sheets.
   */
  byThickness?: Record<string, ThicknessSheets>;
  /** Sheets: the window shows one set of sizes for every thickness, not one per thickness. */
  sameSheets?: boolean;
  /** Proposed by TinyCutList, not set by the user. */
  guessed?: boolean;
};

/** One thickness's sheets: its sizes, or a preset's. */
export type ThicknessSheets = { sheets?: [number, number][]; preset?: string };

export type Stock = Record<string, StockEntry>;
export type Resolved = Required<Omit<StockEntry, "guessed" | "preset" | "byThickness" | "sameSheets">> & { guessed: boolean; preset: string | null };

/** The key of a thickness in `byThickness`: mm, to 0.1. */
export const thicknessKey = (t: number) => String(Math.round(t * 10) / 10);

/** The saw's blade, under the key "*": its kerf, for every material without its own. */
export type Blade = { kerf: number; sync?: boolean };
export const BLADE = "*";

/** The stock's blade, or null if it has none. */
export function bladeOf(stock: Stock): Blade | null {
  const b = stock[BLADE] as unknown as Blade | undefined;
  return b && typeof b.kerf === "number" && b.kerf >= 0 ? { kerf: b.kerf, sync: b.sync !== false } : null;
}

/** A blade as it's kept in the stock, under "*". */
export const bladeEntry = (b: Blade) => ({ kerf: b.kerf, sync: b.sync !== false }) as unknown as StockEntry;

/** The key for parts with no material. */
export const NO_MATERIAL = "(no material)";

const DEFAULTS = {
  sheet: { sheets: [[2800, 2070]] as [number, number][], bars: [], kerf: 3.2, trim: 10, grain: false },
  bar: { sheets: [], bars: [3000], kerf: 3, trim: 10, grain: false },
  list: { sheets: [], bars: [], kerf: 0, trim: 0, grain: false },
};

const SHEET = /mdf|hdf|multistrat|compensat|truciol|melamin|nobilit|osb|pannell|plywood|contreplaqu|lamellar|listellar|betulla|birch|okum|pioppo|poplar|sheet|panel|board|corian/i;
const BAR = /listell|batten|lath|stud|regolo|morali|tubo|profil|barra|\bbar\b|trave|tondo|piatto|angolar/i;
const SOLID = /massell|solid|rovere|oak|faggio|beech|h[eê]tre|noce|walnut|frassino|\bash\b|ciliegio|cherry|acero|maple|abete|pino|pine|larice|douglas|teak|iroko|ch[eê]ne/i;
const OTHER = /metal|metallo|steel|acciaio|ferro|iron|inox|chrome|cromo|alumin|allumin|bronz|ottone|brass|copper|rame|plastic|gomma|rubber|vetro|glass|fabric|tessut|leather|pelle|color_|paint/i;

/** An entry proposed from the material's name and type, before the user sets it. */
export function guessEntry(name: string | null, type: MaterialType = "unknown"): StockEntry {
  const n = name ?? "";
  const p = presetFor(name);
  if (p) return { kind: "sheet", preset: p.id, sheets: p.sheets, trim: 10, grain: p.grain, guessed: true };
  if (type === "sheet_good" || SHEET.test(n)) return { kind: "sheet", sheets: [[2800, 2070]], trim: 10, grain: false, guessed: true };
  if (type === "dimensional" || BAR.test(n)) return { kind: "bar", bars: [3000], trim: 10, guessed: true };
  if (type === "solid_wood" || SOLID.test(n)) return { kind: "sheet", sheets: [[2500, 200]], trim: 10, grain: true, guessed: true };
  if (type === "edge" || type === "veneer" || OTHER.test(n)) return { kind: "list", guessed: true };
  // no material, or a name that says nothing: most hobby models are sheet goods
  return { kind: "sheet", sheets: [[2800, 2070]], trim: 10, grain: false, guessed: true };
}

export const keyOf = (material: string | null) => material || NO_MATERIAL;

function findPreset(material: string | null, id: string | undefined) {
  if (!id) return undefined;
  const p = PRESETS.find((x) => x.id === id);
  if (!p) throw new Error(`stock entry for "${keyOf(material)}": unknown preset "${id}"`);
  return p;
}

/**
 * The entry for a material, with defaults filled in: from the stock, else
 * guessed. The kerf: its own, else the blade's. Given a thickness, a sheet
 * material's sizes for that thickness, if it has its own.
 */
export function resolve(stock: Stock, material: string | null, type: MaterialType = "unknown", thickness?: number): Resolved {
  const e = stock[keyOf(material)] ?? guessEntry(material, type);
  const preset = findPreset(material, e.preset);
  const kind = (["sheet", "bar", "list"] as const).includes(e.kind) ? e.kind : preset ? "sheet" : "list";
  const d = DEFAULTS[kind];
  const th = kind === "sheet" && thickness !== undefined ? e.byThickness?.[thicknessKey(thickness)] : undefined;
  const thPreset = findPreset(material, th?.preset);
  return {
    kind,
    sheets: th?.sheets?.length ? th.sheets : thPreset ? thPreset.sheets : e.sheets?.length ? e.sheets : preset?.sheets ?? d.sheets,
    bars: e.bars?.length ? e.bars : d.bars,
    kerf: e.kerf ?? (kind === "list" ? undefined : bladeOf(stock)?.kerf) ?? d.kerf,
    trim: e.trim ?? d.trim,
    grain: e.grain ?? preset?.grain ?? d.grain,
    guessed: !!e.guessed || !(keyOf(material) in stock),
    preset: th ? thPreset?.id ?? null : preset?.id ?? null,
  };
}
