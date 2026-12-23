// Cutting plans with the real PackingSolver module (solver/dist). Skipped when
// it isn't installed: `npm run solver:fetch` or `npm run solver:build`.
// The checks are geometric, so they hold whatever layout the solver picks.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { CutList, Part } from "../../src/cutlist/count.ts";
import { planCuts, totals, type CutGroup } from "../../src/cutlist/nesting.ts";
import { loadSolver, solverDir } from "../../src/solver.ts";

const skip = existsSync(join(solverDir(), "packingsolver.js")) ? false : "PackingSolver isn't installed (npm run solver:fetch)";
const part = (label: string, size: [number, number, number], count: number, material: string): Part => ({
  label, name: label, object: label, material, materialType: "unknown", size, mirrored: false, count, placements: [], otherNames: [], glueUps: [],
});
const list = (parts: Part[]): CutList => ({ parts, glueUps: [], open: [], lookAlike: [] });

test("sheets: every part placed once, inside the trims, kerf between parts, grain kept", { skip }, async () => {
  const parts = [part("A", [720, 560, 18], 4, "Birch"), part("B", [600, 400, 18], 6, "Birch"), part("C", [1200, 300, 18], 2, "Birch"), part("D", [400, 120, 18], 9, "Birch")];
  const kerf = 3.2, trim = 10;
  const plan = await planCuts(list(parts), { Birch: { kind: "sheet", sheets: [[1525, 1525]], kerf, trim, grain: true } }, await loadSolver());
  const g = plan.groups[0];
  assert.equal(g.error, undefined);
  assert.deepEqual(g.tooBig, []);
  const placed = new Map<string, number>();
  for (const s of g.sheets) {
    assert.deepEqual([s.length, s.width], [1525, 1525]);
    const rects = s.parts.map((p) => ({ ...p, w: p.rotated ? p.width : p.length, h: p.rotated ? p.length : p.width }));
    for (const r of rects) {
      assert.equal(r.rotated, false, `${r.label} follows the grain`);
      assert.ok(r.x >= trim - 1e-6 && r.y >= trim - 1e-6 && r.x + r.w <= s.length - trim + 1e-6 && r.y + r.h <= s.width - trim + 1e-6, `${r.label} inside the trims`);
      placed.set(r.label, (placed.get(r.label) ?? 0) + s.count);
    }
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i], b = rects[j];
        const apart = a.x + a.w + kerf <= b.x + 1e-6 || b.x + b.w + kerf <= a.x + 1e-6 || a.y + a.h + kerf <= b.y + 1e-6 || b.y + b.h + kerf <= a.y + 1e-6;
        assert.ok(apart, `${a.label} and ${b.label} are a kerf apart`);
      }
  }
  assert.deepEqual(Object.fromEntries(placed), { A: 4, B: 6, C: 2, D: 9 });
  const area = parts.reduce((s, p) => s + p.size[0] * p.size[1] * p.count, 0);
  assert.ok(totals(g).stock >= Math.ceil(area / (1505 * 1505)), "no fewer sheets than the area needs");
});

test("bars: pieces in order, kerf between them, inside the trims; too-long parts reported", { skip }, async () => {
  const parts = [part("A", [864, 40, 40], 4, "Pine"), part("B", [496, 40, 40], 8, "Pine"), part("C", [3500, 40, 40], 1, "Pine")];
  const kerf = 3, trim = 10;
  const plan = await planCuts(list(parts), { Pine: { kind: "bar", bars: [3000], kerf, trim } }, await loadSolver());
  const g = plan.groups[0];
  assert.deepEqual(g.tooBig, [{ label: "C", count: 1 }]);
  let n = 0;
  for (const b of g.bars) {
    let end = trim - kerf;
    for (const p of b.parts) {
      assert.ok(p.x >= end + kerf - 1e-6, `${p.label} starts a kerf after the last piece`);
      end = p.x + p.length;
      n += b.count;
    }
    assert.ok(end <= b.length - trim + 1e-6, "inside the trims");
  }
  assert.equal(n, 12);
});

test("the last sheet leaves one clean offcut, not scattered parts (several sheet sizes)", { skip }, async () => {
  // a TV unit's 18 mm parts on two birch sizes: before, a 782 × 150 strip sat alone in the middle of the last sheet
  const parts = [part("E", [850, 500, 18], 4, "Birch"), part("G", [800, 500, 18], 1, "Birch"), part("F", [800, 500, 18], 1, "Birch"), part("H", [782, 500, 18], 4, "Birch"), part("I", [782, 150, 18], 4, "Birch")];
  const plan = await planCuts(list(parts), { Birch: { kind: "sheet", preset: "plywood-birch" } }, await loadSolver());
  const last = plan.groups[0].sheets.at(-1)!;
  assert.equal(last.offcuts.length, 1, "one offcut");
  const o = last.offcuts[0];
  assert.equal(o.width, last.width - 20, "the offcut runs the whole usable width");
  const reach = Math.max(...last.parts.map((p) => p.x + (p.rotated ? p.width : p.length)));
  assert.ok(o.x >= reach, "every part is on one side of it");
  assert.ok(o.length >= 800, `a usable offcut, not a strip: ${o.length} × ${o.width}`);
});

test("grain from the material: those parts never turn, on stock without grain; the others may", { skip }, async () => {
  // hew#134: a layered material's parts come with `grain` and their length along it first,
  // here a 300 × 500 rail and a 450 × 900 panel; the stock file says the sheet has no grain
  const withGrain = (p: Part): Part => ({ ...p, grain: true });
  const parts = [withGrain(part("A", [300, 500, 18], 8, "Birch ply")), part("B", [700, 400, 18], 6, "Birch ply"), withGrain(part("C", [450, 900, 18], 4, "Birch ply"))];
  const trim = 10;
  const plan = await planCuts(list(parts), { "Birch ply": { kind: "sheet", sheets: [[2440, 1220]], kerf: 3.2, trim, grain: false } }, await loadSolver());
  const g = plan.groups[0];
  assert.equal(g.error, undefined);
  assert.deepEqual(g.tooBig, []);
  assert.equal(g.grain, true, "the diagram shows the grain");
  const placed = new Map<string, number>();
  for (const s of g.sheets)
    for (const p of s.parts) {
      if (p.label !== "B") assert.equal(p.rotated, false, `${p.label} keeps its length along the sheet`);
      const w = p.rotated ? p.width : p.length, h = p.rotated ? p.length : p.width;
      assert.ok(p.x >= trim - 1e-6 && p.y >= trim - 1e-6 && p.x + w <= s.length - trim + 1e-6 && p.y + h <= s.width - trim + 1e-6, `${p.label} inside the trims`);
      placed.set(p.label, (placed.get(p.label) ?? 0) + s.count);
    }
  assert.deepEqual(Object.fromEntries(placed), { A: 8, B: 6, C: 4 });
});

/** Every part of a group placed, on sheets that all carry parts, inside the usable area. */
function checkSheets(g: CutGroup, want: Record<string, number>) {
  assert.equal(g.error, undefined);
  const placed: Record<string, number> = {};
  for (const s of g.sheets) {
    assert.ok(s.parts.length > 0, `no empty ${s.length} × ${s.width} sheet in the plan`);
    for (const p of s.parts) {
      const w = p.rotated ? p.width : p.length, h = p.rotated ? p.length : p.width;
      assert.ok(p.x + w <= s.length - g.stock.trim + 0.06 && p.y + h <= s.width - g.stock.trim + 0.06, `${p.label} inside the trims`);
      placed[p.label] = (placed[p.label] ?? 0) + s.count;
    }
  }
  assert.deepEqual(placed, want);
}
const area = (g: CutGroup) => g.sheets.reduce((n, s) => n + s.length * s.width * s.count, 0);

test("several sheet sizes: a part only a later size holds doesn't list empty sheets of the first", { skip }, async () => {
  const solve = await loadSolver();
  // MDF's preset sheets, 2800 × 2070 then 3660 × 2200: only the second holds a 3 m worktop
  const mdf = await planCuts(list([part("A", [3000, 600, 18], 1, "MDF"), part("B", [700, 500, 18], 8, "MDF")]), {}, solve);
  checkSheets(mdf.groups[0], { A: 1, B: 8 });
  assert.equal(totals(mdf.groups[0]).stock, 1, "one 3660 × 2200 sheet holds them all");
  const birch = await planCuts(list([part("A", [1400, 1300, 18], 1, "Birch"), part("B", [600, 400, 18], 6, "Birch")]), {}, solve);
  checkSheets(birch.groups[0], { A: 1, B: 6 });
  assert.equal(totals(birch.groups[0]).stock, 2);
});

test("several sheet sizes: the smaller sheet when it's enough, whatever the order they're listed in", { skip }, async () => {
  const solve = await loadSolver();
  const parts = list([part("A", [500, 400, 18], 2, "Ply")]);
  for (const sheets of [[[2800, 2070], [1220, 610]], [[1220, 610], [2800, 2070]]] as [number, number][][]) {
    const g = (await planCuts(parts, { Ply: { kind: "sheet", sheets } }, solve)).groups[0];
    checkSheets(g, { A: 2 });
    assert.equal(area(g), 1220 * 610);
  }
});

test("several sheet sizes: never more sheet than the best single size", { skip }, async () => {
  const solve = await loadSolver();
  const parts = [part("A", [850, 500, 18], 7, "Ply"), part("B", [1180, 330, 18], 6, "Ply"), part("C", [640, 290, 18], 11, "Ply"), part("D", [400, 120, 18], 9, "Ply")];
  const sizes: [number, number][] = [[2500, 1250], [1525, 1525], [2440, 1220]];
  const plan = async (sheets: [number, number][]) => (await planCuts(list(parts), { Ply: { kind: "sheet", sheets, grain: true } }, solve)).groups[0];
  const all = await plan(sizes);
  checkSheets(all, { A: 7, B: 6, C: 11, D: 9 });
  for (const s of sizes) assert.ok(area(all) <= area(await plan([s])), `no worse than ${s.join(" × ")} alone`);
});

test("a part exactly as big as the usable sheet or bar is cut, with a trim that isn't whole tenths", { skip }, async () => {
  const solve = await loadSolver();
  // 96 × 48 in, trimmed 1/4 in each side
  const sheet = await planCuts(list([part("A", [2425.7, 1206.5, 18], 2, "Ply")]), { Ply: { kind: "sheet", sheets: [[2438.4, 1219.2]], trim: 6.35, kerf: 3.18 } }, solve);
  checkSheets(sheet.groups[0], { A: 2 });
  const bar = await planCuts(list([part("A", [2979.9, 40, 20], 2, "Pine")]), { Pine: { kind: "bar", bars: [3000], trim: 10.05, kerf: 3.18 } }, solve);
  assert.deepEqual([bar.groups[0].error, bar.groups[0].tooBig, totals(bar.groups[0]).parts], [undefined, [], 2]);
});

test("a very large model is planned in the time Hew gives a command, with every part placed", { skip, timeout: 60_000 }, async () => {
  const solve = await loadSolver();
  let seed = 5;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const many = (prefix: string, material: string, n: number) =>
    Array.from({ length: n }, (_, i) => part(`${prefix}${i}`, [650 + Math.round(rnd() * 600), 80 + Math.round(rnd() * 500), 18], 1, material));
  const parts = [...many("M", "MDF", 400), ...many("P", "Ply", 150), ...many("B", "Birch", 60)];
  const t0 = Date.now();
  const plan = await planCuts(list(parts), {}, solve);
  assert.ok(Date.now() - t0 < 40_000, `${(Date.now() - t0) / 1000} s`);
  for (const g of plan.groups) checkSheets(g, Object.fromEntries(parts.filter((p) => p.material === g.material).map((p) => [p.label, 1])));
});
