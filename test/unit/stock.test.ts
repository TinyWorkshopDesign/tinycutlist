// Stock files and presets: no Hew, no solver.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRESETS, presetFor } from "../../src/cutlist/presets.ts";
import { splitSheets, updateThicknesses } from "../../src/ui/sheet-card.ts";
import { type StockEntry, BLADE, NO_MATERIAL, bladeEntry, bladeOf, guessEntry, resolve, thicknessKey } from "../../src/cutlist/stock.ts";
import { mergeStock } from "../../src/window-commands.ts";
import { addMissing, loadStock } from "../../src/stock-file.ts";

test("presets: material names in Italian and English find the right preset", () => {
  const cases: [string, string | null][] = [
    ["Multistrato Pioppo 18", "plywood-poplar"],
    ["Multistrato Pino Cileno B/C WBP marino", "plywood-pine"],
    ["Multistrato Okoumè marino", "plywood-okoume"],
    ["Birch plywood 18", "plywood-birch"],
    ["Multistrato Bilaminato Bianco", "plywood-faced"],
    ["Compensato Rovere 4", "thin-plywood"],
    ["MDF idrofugo 19", "mdf"],
    ["HDF bianco", "hdf"],
    ["Truciolare nobilitato bianco", "chipboard-melamine"],
    ["Truciolare grezzo", "chipboard"],
    ["OSB 3", "osb"],
    ["Listellare frassino", "blockboard"],
    ["Lamellare 3 strati abete", "panel-3-layer"],
    ["Lamellare abete 18", "panel-spruce"],
    ["Lamellare faggio", "panel-hardwood"],
    ["Rovere", null],
    ["Steel", null],
  ];
  for (const [name, id] of cases) assert.equal(presetFor(name)?.id ?? null, id, name);
});

test("presets: full sheets only, length first", () => {
  for (const p of PRESETS) {
    assert.ok(p.sheets.length >= 1 && p.sheets.length <= 3, p.id);
    for (const [l, w] of p.sheets) assert.ok(l >= w && w >= 1200, `${p.id}: ${l} × ${w}`);
  }
  assert.equal(new Set(PRESETS.map((p) => p.id)).size, PRESETS.length, "ids are unique");
});

test("guesses: a preset by name, else by type, else sheet goods", () => {
  assert.deepEqual(guessEntry("Multistrato betulla 18").sheets, [[2500, 1250], [1525, 1525]]);
  assert.equal(guessEntry("Multistrato betulla 18").preset, "plywood-birch");
  assert.equal(guessEntry("Listello abete").kind, "bar");
  assert.equal(guessEntry("Rovere").grain, true);
  assert.equal(guessEntry("Steel").kind, "list");
  assert.equal(guessEntry(null).kind, "sheet");
  assert.equal(guessEntry("Whatever", "dimensional").kind, "bar");
});

test("resolve: the user's entry wins; a preset fills what it leaves out", () => {
  const stock = {
    "My birch": { kind: "sheet" as const, preset: "plywood-birch" },
    "My MDF": { kind: "sheet" as const, sheets: [[2440, 1220]] as [number, number][], kerf: 2.5 },
  };
  const birch = resolve(stock, "My birch");
  assert.deepEqual(birch.sheets, [[2500, 1250], [1525, 1525]]);
  assert.equal(birch.grain, true);
  assert.equal(birch.guessed, false);
  const mdf = resolve(stock, "My MDF");
  assert.deepEqual(mdf.sheets, [[2440, 1220]]);
  assert.equal(mdf.kerf, 2.5);
  assert.equal(mdf.trim, 10);
  assert.equal(resolve(stock, "Unknown oak").guessed, true);
  assert.throws(() => resolve({ X: { kind: "sheet", preset: "nope" } }, "X"), /unknown preset/);
});

test("stock files: a project's file overrides the global one, material by material", () => {
  const dir = mkdtempSync(join(tmpdir(), "tcl-stock-"));
  try {
    const global = join(dir, "global.json");
    const project = join(dir, "project.json");
    writeFileSync(global, JSON.stringify({ A: { kind: "bar", bars: [3000] }, B: { kind: "list" } }));
    writeFileSync(project, JSON.stringify({ B: { kind: "sheet", sheets: [[1000, 500]] } }));
    const s = loadStock([global, project, join(dir, "missing.json")]);
    assert.equal(s.A.kind, "bar");
    assert.equal(s.B.kind, "sheet");
    writeFileSync(project, "[1,2]");
    assert.throws(() => loadStock([project]), /expected an object/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stock command: adds only the missing materials, guessed, and keeps the user's", () => {
  const dir = mkdtempSync(join(tmpdir(), "tcl-stock-"));
  try {
    const path = join(dir, "sub", "stock.json");
    assert.deepEqual(addMissing(path, [{ name: "Multistrato pioppo 18", type: "unknown" }, { name: null, type: "unknown" }]), ["Multistrato pioppo 18", NO_MATERIAL]);
    const first = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(first["Multistrato pioppo 18"].preset, "plywood-poplar");
    assert.equal(first["Multistrato pioppo 18"].guessed, true);
    first["Multistrato pioppo 18"] = { kind: "sheet", sheets: [[2440, 1220]] };
    writeFileSync(path, JSON.stringify(first));
    assert.deepEqual(addMissing(path, [{ name: "Multistrato pioppo 18", type: "unknown" }, { name: "OSB", type: "unknown" }]), ["OSB"]);
    const second = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(second["Multistrato pioppo 18"], { kind: "sheet", sheets: [[2440, 1220]] }, "the user's entry is untouched");
    assert.deepEqual(addMissing(path, [{ name: "OSB", type: "unknown" }]), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("blade: its kerf goes to every sheet or bar material without its own", () => {
  const stock = {
    [BLADE]: bladeEntry({ kerf: 2.4 }),
    "My MDF": { kind: "sheet" as const, sheets: [[2440, 1220]] as [number, number][] },
    "My oak": { kind: "sheet" as const, sheets: [[2400, 180]] as [number, number][], kerf: 4 },
    Steel: { kind: "list" as const },
  };
  assert.deepEqual(bladeOf(stock), { kerf: 2.4, sync: true });
  assert.equal(resolve(stock, "My MDF").kerf, 2.4, "a saved entry with no kerf follows the blade");
  assert.equal(resolve(stock, "My oak").kerf, 4, "its own kerf wins");
  assert.equal(resolve(stock, "Listello abete").kerf, 2.4, "a guessed bar follows the blade");
  assert.equal(resolve(stock, "Steel").kerf, 0, "a list-only material has no kerf");
  assert.equal(resolve({}, "My MDF").kerf, 3.2, "no blade: the default");
  assert.equal(resolve({}, "Listello abete").kerf, 3);
  assert.equal(bladeOf({}), null);
  assert.equal(bladeOf({ [BLADE]: bladeEntry({ kerf: 3, sync: false }) })?.sync, false);
});

test("blade: kept under * in the stock, first, through the window's merge", () => {
  const own = { Birch: { kind: "sheet" as const, kerf: 3.2 } };
  const out = mergeStock(own, { [BLADE]: bladeEntry({ kerf: 2.8, sync: true }), Birch: { kind: "sheet" } });
  assert.deepEqual(Object.keys(out), [BLADE, "Birch"]);
  assert.deepEqual(JSON.parse(JSON.stringify(out)), { [BLADE]: { kerf: 2.8, sync: true }, Birch: { kind: "sheet" } });
  assert.equal(resolve(out, "Birch").kerf, 2.8);
});

test("by thickness: a thickness can have its own sheets; the others keep the material's", () => {
  const stock = {
    Birch: {
      kind: "sheet" as const, sheets: [[2500, 1250]] as [number, number][], grain: true, kerf: 3,
      byThickness: { "18": { sheets: [[3050, 1525]] as [number, number][] }, "6": { preset: "thin-plywood" } },
    },
  };
  assert.deepEqual(resolve(stock, "Birch", "unknown", 18).sheets, [[3050, 1525]]);
  assert.equal(resolve(stock, "Birch", "unknown", 6).preset, "thin-plywood");
  assert.deepEqual(resolve(stock, "Birch", "unknown", 12).sheets, [[2500, 1250]], "a thickness not listed");
  assert.deepEqual(resolve(stock, "Birch").sheets, [[2500, 1250]], "no thickness asked");
  for (const t of [18, 6, 12]) {
    assert.equal(resolve(stock, "Birch", "unknown", t).grain, true, "the grain is the material's");
    assert.equal(resolve(stock, "Birch", "unknown", t).kerf, 3, "and so is the kerf");
  }
  assert.equal(thicknessKey(18.04), "18");
  assert.equal(thicknessKey(12.5), "12.5");
});

test("one visible thickness keeps its own sheets, other thicknesses and the material fallback on save", () => {
  const original: StockEntry = { kind: "sheet", sheets: [[2400, 1200]], trim: 10,
    byThickness: { 12: { sheets: [[1200, 600]] }, 18: { sheets: [[2800, 2070]] } } };
  assert.ok(splitSheets(original, [12]));
  assert.ok(splitSheets(original, [9]));
  assert.equal(splitSheets({ kind: "sheet" }, [12]), false);
  assert.equal(splitSheets({ kind: "sheet", sameSheets: true }, [12, 18]), false);
  const shown = resolve({ Ply: original }, "Ply", "unknown", 12);
  const edited = updateThicknesses(original, [["12", { sheets: shown.sheets }]]);
  const saved = mergeStock({ Ply: original }, { Ply: { kind: "sheet", trim: 11, ...edited } });
  assert.deepEqual(saved.Ply.byThickness, original.byThickness);
  assert.deepEqual(resolve(saved, "Ply", "unknown", 12).sheets, [[1200, 600]]);
  assert.deepEqual(resolve(saved, "Ply", "unknown", 9).sheets, [[2400, 1200]]);
});
