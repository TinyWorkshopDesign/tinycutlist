// Stock files on disk, for the command line: the global one
// (~/.config/tinycutlist/stock.json) and a project's own (--stock).
// Inside Hew the plugin keeps its stock in its own storage instead.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { MaterialType } from "./cutlist/materials.ts";
import { guessEntry, isSafeKey, keyOf, sanitizeStock, type Stock } from "./cutlist/stock.ts";

/** The global stock file: $TINYCUTLIST_CONFIG/stock.json, else ~/.config/tinycutlist/stock.json. */
export function globalStockPath(): string {
  const dir = process.env.TINYCUTLIST_CONFIG ?? join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "tinycutlist");
  return join(dir, "stock.json");
}

/** Writes JSON atomically via a unique temp file created with O_EXCL, avoiding predictable .tmp symlinks/races. */
export function writeStockFile(path: string, stock: Stock): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(stock, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(tmp, path);
  } catch (e) {
    try { unlinkSync(tmp); } catch {}
    throw e;
  }
}

export function readStock(path: string): Stock {
  if (!existsSync(path)) return {};
  const raw = JSON.parse(readFileSync(path, "utf8"));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${path}: expected an object of material name → entry`);
  return sanitizeStock(raw, { allowUnknownPreset: true });
}

/** The global file, then each given file over it, material by material. */
export function loadStock(paths: string[]): Stock {
  const out: Stock = {};
  for (const s of paths.map(readStock)) {
    for (const [k, v] of Object.entries(s)) if (isSafeKey(k)) out[k] = v;
  }
  return out;
}

/**
 * Adds an entry for each material the file doesn't have yet, guessed and marked
 * `guessed`, so the user can fill in their own sizes. Answers the names added.
 */
export function addMissing(path: string, materials: { name: string | null; type: MaterialType }[]): string[] {
  const stock = readStock(path);
  const added: string[] = [];
  for (const m of materials) {
    const k = keyOf(m.name);
    if (!isSafeKey(k) || Object.hasOwn(stock, k) || added.includes(k)) continue;
    stock[k] = guessEntry(m.name, m.type);
    added.push(k);
  }
  if (added.length) {
    const sorted = Object.fromEntries(Object.entries(stock).sort(([a], [b]) => a.localeCompare(b)));
    writeStockFile(path, sorted);
  }
  return added;
}
