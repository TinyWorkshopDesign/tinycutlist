// Cutting plans: the parts of a cut list nested onto sheets and bars with
// PackingSolver (Florian Fontan, MIT), through its WebAssembly `solve`.
//
// Parts are grouped by material and thickness (sheets) or material and
// section (bars); each group is one PackingSolver instance. Sheets are cut
// with a saw (guillotine cuts, three stages); bars are cut to length.
// PackingSolver works in integers: sizes go in as tenths of a millimeter.

import type { CutList } from "./count.ts";
import { keyOf, resolve, type Resolved, type Stock } from "./stock.ts";

/** PackingSolver's `solve(problemType, instanceJson, parametersJson)`, answering JSON. */
export type Solver = (problemType: string, instanceJson: string, parametersJson: string) => string | Promise<string>;

/** A solver's refusal because its caller gave up: it ends the whole plan, where any other failure stays in its group. */
export class SolveCancelled extends Error {
  constructor(message = "the command was cancelled") {
    super(message);
    this.name = "SolveCancelled";
  }
}

export type PlacedPart = {
  label: string;
  name: string;
  /** Millimeters from the sheet's corner, x along its length. */
  x: number;
  y: number;
  /** The part's own length and width. */
  length: number;
  width: number;
  /** Turned a quarter: its length runs across the sheet. */
  rotated: boolean;
};
export type Rect = { x: number; y: number; length: number; width: number };

export type SheetLayout = { length: number; width: number; count: number; parts: PlacedPart[]; offcuts: Rect[]; efficiency: number };
export type BarLayout = { length: number; count: number; parts: { label: string; name: string; x: number; length: number }[]; efficiency: number };

export type CutGroup = {
  material: string | null;
  kind: "sheet" | "bar";
  /** Sheets: the parts' thickness, mm. */
  thickness?: number;
  /** Bars: the parts' section, width × thickness in mm. */
  section?: [number, number];
  stock: Resolved;
  /** Sheets: some parts keep their length along the sheet's grain (the stock's, or their material's in Hew). */
  grain: boolean;
  sheets: SheetLayout[];
  bars: BarLayout[];
  /** Parts bigger than any stock size. */
  tooBig: { label: string; count: number }[];
  error?: string;
  seconds: number;
};

export type CutPlan = {
  groups: CutGroup[];
  /** Parts of materials set to `list`: no diagram. */
  listOnly: { label: string; count: number; material: string | null }[];
};

const S = 10;
class PlanTimeout extends Error {}
// Hew stops the command after 50 seconds, including the model read.
// The minimum share never extends the deadline of the whole plan.
const PLAN_SECONDS = 30, SOLVE_SECONDS = 5, LEAST_SECONDS = 0.5;
const r1 = (v: number) => Math.round(v * 10) / 10;

/** `oriented`: the part's length stays along the sheet's length (its grain). */
type Item = { label: string; name: string; length: number; width: number; count: number; oriented: boolean };

export async function planCuts(res: CutList, stock: Stock, solve: Solver): Promise<CutPlan> {
  const groups = new Map<string, { material: string | null; stock: Resolved; thickness?: number; section?: [number, number]; items: Item[] }>();
  const listOnly: CutPlan["listOnly"] = [];
  for (const p of res.parts) {
    // a part with grain from Hew keeps its order: length along the grain, even when shorter than the width
    const [length, width, thickness] = p.grain || p.lengthSet ? p.size : [...p.size].sort((a, b) => b - a);
    const st = resolve(stock, p.material, p.materialType, thickness);
    if (st.kind === "list") {
      listOnly.push({ label: p.label, count: p.count, material: p.material });
      continue;
    }
    const key = st.kind === "sheet" ? JSON.stringify([keyOf(p.material), thickness]) : JSON.stringify([keyOf(p.material), width, thickness]);
    const g = groups.get(key) ?? {
      material: p.material, stock: st,
      ...(st.kind === "sheet" ? { thickness } : { section: [width, thickness] as [number, number] }),
      items: [],
    };
    g.items.push({ label: p.label, name: p.name, length, width, count: p.count, oriented: st.grain || !!p.grain });
    groups.set(key, g);
  }

  const out: CutGroup[] = [];
  const end = Date.now() + PLAN_SECONDS * 1000;
  for (const g of groups.values()) {
    const t0 = Date.now();
    // an even share of what's left, for a solve per size and one more for the last sheets
    const share = (end - t0) / 1000 / (groups.size - out.length) / (g.stock.kind === "sheet" ? g.stock.sheets.length + 1 : 1);
    const timed: Solver = (type, instance) => {
      const remaining = (end - Date.now()) / 1000;
      if (remaining <= 0) throw new PlanTimeout();
      const limit = Math.min(remaining, SOLVE_SECONDS, Math.max(LEAST_SECONDS, share));
      return solve(type, instance, JSON.stringify({ optimization_mode: "not-anytime-sequential", time_limit: limit }));
    };
    const kind = g.stock.kind as "sheet" | "bar";
    const grain = kind === "sheet" && g.items.some((it) => it.oriented);
    const group: CutGroup = { material: g.material, kind, stock: g.stock, grain, sheets: [], bars: [], tooBig: [], seconds: 0 };
    if (g.thickness !== undefined) group.thickness = g.thickness;
    if (g.section) group.section = g.section;
    try {
      if (group.kind === "sheet") await nestSheets(g.items, g.stock, timed, group, end);
      else await nestBars(g.items, g.stock, timed, group);
    } catch (e: any) {
      if (e instanceof SolveCancelled) throw e; // nobody waits for this plan: not a group's failure
      if (e instanceof PlanTimeout) {
        checkPlaced(g.items, [], group);
        group.error = `planning time limit reached: ${group.error}`;
      } else group.error = e.message;
    }
    group.seconds = (Date.now() - t0) / 1000;
    out.push(group);
  }
  out.sort((a, b) => (a.material ?? "~").localeCompare(b.material ?? "~") || (b.thickness ?? 0) - (a.thickness ?? 0));
  return { groups: out, listOnly };
}

async function run(solve: Solver, type: string, instance: object): Promise<string> {
  const res = JSON.parse(await solve(type, JSON.stringify(instance), "{}"));
  if (res.error) throw new Error(`PackingSolver: ${res.error}`);
  return res.certificate as string;
}

const csvRows = (certificate: string) => certificate.trim().split("\n").slice(1).map((l) => l.split(","));

/** Whole tenths of a millimeter, what PackingSolver counts in. */
const tenths = (v: number) => Math.round(v * S);

/** What the solver didn't place, named in the group: a part is never dropped in silence. */
function checkPlaced(items: Item[], layouts: { count: number; parts: { label: string }[] }[], group: CutGroup) {
  const left = new Map(items.map((it) => [it.label, it.count]));
  for (const l of layouts) for (const p of l.parts) left.set(p.label, left.get(p.label)! - l.count);
  const out = [...left].filter(([, n]) => n > 0);
  if (out.length) group.error = `the solver left out ${out.map(([label, n]) => `${label} ×${n}`).join(", ")}`;
}

type Size = [number, number];
const areaOf = (sheets: SheetLayout[]) => sheets.reduce((n, s) => n + s.length * s.width * s.count, 0);
const sheetsIn = (sheets: SheetLayout[]) => sheets.reduce((n, s) => n + s.count, 0);
const placedIn = (sheets: SheetLayout[]) => sheets.reduce((n, s) => n + s.count * s.parts.length, 0);

async function nestSheets(items: Item[], st: Resolved, solve: Solver, group: CutGroup, end: number) {
  const t = st.trim;
  const sizes: Size[] = [...new Map(st.sheets.filter(([l, w]) => l > 2 * t && w > 2 * t).map((s) => [s.join(), s])).values()];
  // in the solver's tenths, so what fits here fits there too
  const usable = (v: number) => tenths(v - 2 * t);
  const fitsIn = (it: Item, [l, w]: Size) =>
    (tenths(it.length) <= usable(l) && tenths(it.width) <= usable(w)) || (!it.oriented && tenths(it.width) <= usable(l) && tenths(it.length) <= usable(w));
  const fits = (it: Item) => sizes.some((s) => fitsIn(it, s));
  const fitting = items.filter(fits);
  group.tooBig = items.filter((it) => !fits(it)).map((it) => ({ label: it.label, count: it.count }));
  if (!fitting.length) return;

  const plan = await planSheets(fitting, sizes, st, solve, fitsIn, end);
  group.sheets = plan.slice();
  // Shrinking a sheet is optional. Keep the original layout on timeout.
  for (const [i, sheet] of plan.entries()) {
    if (Date.now() >= end) break;
    try {
      group.sheets[i] = await smallest(sheet, fitting, sizes, st, solve, fitsIn);
    } catch (e) {
      if (!(e instanceof PlanTimeout)) throw e;
      break;
    }
  }
  checkPlaced(fitting, group.sheets, group);
  if (group.error && Date.now() >= end) group.error = `planning time limit reached: ${group.error}`;
}

/**
 * The sheets for `items`, each of which fits one of `sizes` at least. PackingSolver's
 * own objective for several sizes takes minutes on a few dozen parts, and the one used
 * here takes the sheets in the order they're given, all of the first size before any of
 * the second. So each solve gets one size, and the plans are compared: the least sheet
 * area wins, then the fewest sheets, then the size listed first.
 */
async function planSheets(items: Item[], sizes: Size[], st: Resolved, solve: Solver, fitsIn: (it: Item, size: Size) => boolean, end: number): Promise<SheetLayout[]> {
  // A size already used holds none of the remaining parts. Thus the remaining
  // labels alone identify the subproblem, regardless of the order of sizes.
  const memo = new Map<string, SheetLayout[]>();
  async function best(left: Item[]): Promise<SheetLayout[]> {
    const key = JSON.stringify(left.map((it) => it.label));
    const cached = memo.get(key);
    if (cached) return cached;
    let winner: SheetLayout[] | undefined;
    for (const size of sizes) {
      if (Date.now() >= end) break;
      const held = left.filter((it) => fitsIn(it, size));
      if (!held.length) continue;
      const rest = left.filter((it) => !fitsIn(it, size));
      let plan: SheetLayout[];
      try {
        plan = await solveSheets(held, size, st, solve);
      } catch (e) {
        if (!(e instanceof PlanTimeout)) throw e;
        break;
      }
      if (rest.length) plan.push(...await best(rest));
      const first = !winner;
      if (!winner || (placedIn(winner) - placedIn(plan) || areaOf(plan) - areaOf(winner) || sheetsIn(plan) - sheetsIn(winner)) < 0) winner = plan;
      // If no other size can take any of these parts, their position in
      // the search order cannot change the result.
      if (first && !sizes.some((s) => s !== size && held.some((it) => fitsIn(it, s)))) break;
    }
    const result = winner ?? [];
    memo.set(key, result);
    return result;
  }
  return best(items);
}

/** A sheet's parts on the smallest size that holds them all on one sheet: usually the last sheet's, half empty. */
async function smallest(sheet: SheetLayout, items: Item[], sizes: Size[], st: Resolved, solve: Solver, fitsIn: (it: Item, size: Size) => boolean): Promise<SheetLayout> {
  const its = items.map((it) => ({ ...it, count: sheet.parts.filter((p) => p.label === it.label).length })).filter((it) => it.count);
  const parts = its.reduce((n, it) => n + it.length * it.width * it.count, 0);
  const smaller = sizes
    .filter(([l, w]) => l * w < sheet.length * sheet.width && parts <= (l - 2 * st.trim) * (w - 2 * st.trim))
    .sort((a, b) => a[0] * a[1] - b[0] * b[1]);
  for (const size of smaller) {
    if (!its.every((it) => fitsIn(it, size))) continue;
    const plan = await solveSheets(its, size, st, solve);
    if (sheetsIn(plan) === 1 && placedIn(plan) === sheet.parts.length) return { ...plan[0], count: sheet.count };
  }
  return sheet;
}

/** One PackingSolver run on one size of sheet, read back as layouts. A sheet with no part on it isn't used, so it isn't one. */
async function solveSheets(items: Item[], [l, w]: Size, st: Resolved, solve: Solver): Promise<SheetLayout[]> {
  const total = items.reduce((n, it) => n + it.count, 0);
  // the trims take up the rounding, so the usable size stays exact
  const trims = (v: number) => {
    const first = tenths(st.trim);
    return [first, Math.max(0, tenths(v) - first - tenths(v - 2 * st.trim))];
  };
  const [left, right] = trims(l), [bottom, top] = trims(w);
  const certificate = await run(solve, "rectangleguillotine", {
    // with leftovers, the parts are packed towards one corner of the last sheet, so what's
    // left is one clean offcut; plain bin packing scatters parts across it
    objective: "bin-packing-with-leftovers",
    cut_type: "non-exact",
    number_of_stages: 3,
    cut_thickness: tenths(st.kerf),
    bin_types: [{
      width: tenths(l), height: tenths(w), copies: total, cost: l * w,
      left_trim: left, right_trim: right, bottom_trim: bottom, top_trim: top,
      left_trim_type: "hard", right_trim_type: "hard", bottom_trim_type: "hard", top_trim_type: "hard",
    }],
    // x runs along the sheet's length: with grain, a part's length stays along it
    item_types: items.map((it) => ({ width: tenths(it.length), height: tenths(it.width), copies: it.count, oriented: it.oriented })),
  });
  const plates = new Map<string, SheetLayout>();
  for (const [plate, copies, , x, y, dx, dy, type, , parent] of csvRows(certificate)) {
    let s = plates.get(plate);
    if (!s) plates.set(plate, (s = { length: l, width: w, count: Number(copies), parts: [], offcuts: [], efficiency: 0 }));
    const rect = { x: Number(x) / S, y: Number(y) / S, length: Number(dx) / S, width: Number(dy) / S };
    const kind = Number(type);
    if (parent === "") continue; // the sheet itself
    if (kind >= 0) {
      const it = items[kind];
      const rotated = it.length !== it.width && tenths(rect.length) !== tenths(it.length);
      s.parts.push({ label: it.label, name: it.name, x: rect.x, y: rect.y, length: it.length, width: it.width, rotated });
    } else if (kind === -3) {
      s.offcuts.push(rect); // what's left of the last sheet, uncut
    }
  }
  const used = [...plates.values()].filter((s) => s.parts.length);
  for (const s of used) s.efficiency = r1((100 * s.parts.reduce((a, p) => a + p.length * p.width, 0)) / (s.length * s.width));
  return used;
}

async function nestBars(items: Item[], st: Resolved, solve: Solver, group: CutGroup) {
  const t = st.trim;
  const lengths = st.bars.filter((l) => l > 2 * t);
  if (!lengths.length) {
    group.tooBig = items.map((it) => ({ label: it.label, count: it.count }));
    return;
  }
  const longest = Math.max(...lengths.map((l) => tenths(l - 2 * t)));
  const fits = (it: Item) => tenths(it.length) <= longest;
  const fitting = items.filter(fits);
  group.tooBig = items.filter((it) => !fits(it)).map((it) => ({ label: it.label, count: it.count }));
  if (!fitting.length) return;
  const total = fitting.reduce((n, it) => n + it.count, 0);
  // the blade is added to every piece, and once to the bar's usable length
  const kerf = tenths(st.kerf);
  const certificate = await run(solve, "onedimensional", {
    objective: lengths.length === 1 ? "bin-packing" : "variable-sized-bin-packing",
    bin_types: lengths.map((l) => ({ length: tenths(l - 2 * t) + kerf, copies: total, cost: l })),
    item_types: fitting.map((it) => ({ length: tenths(it.length) + kerf, copies: it.count })),
  });
  const bars = new Map<string, BarLayout>();
  for (const [kind, id, copies, pos, x] of csvRows(certificate)) {
    if (kind === "BIN") bars.set(pos, { length: lengths[Number(id)], count: Number(copies), parts: [], efficiency: 0 });
    else if (kind === "ITEM") {
      const it = fitting[Number(id)];
      bars.get(pos)!.parts.push({ label: it.label, name: it.name, x: r1(t + Number(x) / S), length: it.length });
    }
  }
  for (const b of bars.values()) {
    b.parts.sort((a, c) => a.x - c.x);
    b.efficiency = r1((100 * b.parts.reduce((a, p) => a + p.length, 0)) / b.length);
    if (b.parts.length) group.bars.push(b);
  }
  checkPlaced(fitting, group.bars, group);
}

/** Sheets and bars used, counting identical layouts. */
export function totals(g: CutGroup): { stock: number; parts: number } {
  const layouts: { count: number; parts: unknown[] }[] = g.kind === "sheet" ? g.sheets : g.bars;
  return {
    stock: layouts.reduce((n, l) => n + l.count, 0),
    parts: layouts.reduce((n, l) => n + l.count * l.parts.length, 0),
  };
}
