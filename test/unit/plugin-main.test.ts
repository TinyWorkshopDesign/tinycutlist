// The plugin's background script (src/plugin/main.ts) as Hew runs it, with a
// stand-in `hew` (documents, events, storage, files) and a stand-in Worker
// that answers every solve with all its parts on one sheet.

import { test } from "node:test";
import assert from "node:assert/strict";
import { SolveCancelled } from "../../src/cutlist/nesting.ts";
import { WebSolver } from "../../src/plugin/solver.ts";

type Solid = { id: string; name: string; size: number[]; material: string; path?: string[]; mirrored?: boolean };
type Doc = { title: string; generation: number; parts: Solid[] };
const part = (id: string, name: string, size: number[], material = "m1"): Solid => ({ id, name, size, material });
let doc: Doc;

const at = (path: string[]) => doc.parts.find((p) => [...(p.path ?? []), p.id].join() === path.join())!;
const frame = (p: { size: number[] }) => ({ origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], extents: p.size });
function query(method: string, params: any): any {
  switch (method) {
    case "hew.query.occurrences":
      return {
        generation: doc.generation,
        occurrences: doc.parts.map((p) => ({
          id: p.id, kind: "object", name: p.name, definition: null, definition_name: null, path: p.path ?? [], parent: null, depth: 0, mirrored: !!p.mirrored, hidden: false,
          material: p.material, material_effective: p.material, tags: [], world_pose: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], solid: true, family: null,
        })),
      };
    case "hew.query.scene": return { materials: [{ id: "m1", name: "MDF" }, { id: "m2", name: "Birch" }] };
    case "hew.attr.get": return {};
    case "hew.meta.documents": return { documents: [{ title: doc.title, attached: true }] };
    case "hew.history.status": return { epoch: 1, generation: doc.generation };
    case "hew.query.signature": return { shape: `s${at(params.path).id}`, mirror: "x", symmetric: !at(params.path).path, frame: frame(at(params.path)) };
    case "hew.query.part_frame": return { ...frame(at(params.path)), source: "face" };
    case "hew.view.line_drawing": return { segments: at(params.selection[0].path).mirrored ? [[0, 0.1, 0.1, 0]] : [[0, 0, 0.1, 0.1]], bounds: [0, 0, 0.1, 0.1] };
  }
  throw new Error(`the stand-in has no ${method}`);
}

const snake = (n: string) => n.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
/** Called before each query, to change the document or hold the answer. */
let onQuery: (method: string) => unknown = () => {};
const ask = async (method: string, params: any) => {
  await onQuery(method);
  return method === "hew.doc.transact" ? { results: params.commands.map((c: any) => query(c.method, c.params)) } : query(method, params);
};
const commands: Record<string, (params: any, ctx: any) => Promise<any>> = {};
const surface: Record<string, (params: any, ctx: any) => Promise<any>> = {};
const events: Record<string, (params: any) => void> = {};
const posted: string[] = [];
const saved: { name: string; text: string }[] = [];
const store: Record<string, unknown> = {};

let solves = 0;
/** Holds the solves in the Worker until `release()`. */
let held: (() => void)[] | null = null;
const release = () => {
  const h = held ?? [];
  held = null;
  for (const f of h) f();
};
class FakeWorker {
  ended = false;
  onmessage: ((e: any) => void) | null = null;
  terminate() {
    this.ended = true;
  }
  postMessage(d: any) {
    if (d.module) return;
    solves++;
    const answer = () => setImmediate(() => {
      if (this.ended) return;
      const i = JSON.parse(d.instance), b = i.bin_types[0];
      const rows = i.item_types.flatMap((t: any, k: number) => Array.from({ length: t.copies }, () => `0,1,1,${b.left_trim},${b.bottom_trim},${t.width},${t.height},${k},1,0`));
      this.onmessage?.({ data: { id: d.id, ok: true, result: JSON.stringify({ certificate: ["PLATE_ID,COPIES,NODE_ID,X,Y,WIDTH,HEIGHT,TYPE,CUT,PARENT", `0,1,0,0,0,${b.width},${b.height},-1,0,`, ...rows].join("\n") }) } });
    });
    if (held) held.push(answer);
    else answer();
  }
}
const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]).buffer;
const assets = { bytes: async () => wasm };
Object.assign(globalThis, {
  TINYCUTLIST_VERSION: "test",
  Worker: FakeWorker,
  hew: {
    api: new Proxy({}, { get: (_, group: string) => new Proxy({}, { get: (_, name: string) => (params: any) => ask(`hew.${group}.${snake(name)}`, params) }) }),
    assets,
    storage: { get: async (k: string) => store[k], set: async (k: string, v: unknown) => void (store[k] = v) },
    commands: { handle: (id: string, fn: any) => (commands[id] = fn) },
    surfaces: { handle: (id: string, fn: any) => (surface[id] = fn), post: (_window: string, event: string) => !!posted.push(event) },
    events: { on: (name: string, fn: any) => (events[name] = fn) },
    files: {
      saveTarget: async (o: any) => (await onQuery("saveTarget"), { cancelled: false, token: o.suggested_name, format_id: o.formats[0] }),
      write: async (name: string, text: string) => (saved.push({ name, text }), { saved: true }),
    },
    clipboard: { writeText: async () => {} },
  },
});
await import("../../src/plugin/main.ts");

const ctx = () => new AbortController();
const until = async (what: () => unknown) => {
  for (let i = 0; i < 500 && !what(); i++) await new Promise((r) => setImmediate(r));
  assert.ok(what(), "waited for something that never came");
};
/** What Hew sends a plugin whose window gets another document. */
function open(next: Doc) {
  events.document_closed({});
  doc = next;
  events.document_changed({ kind: "reset" });
  events.document_opened({});
}
const names = (r: any) => r.cutList.parts.map((p: any) => p.name);
const OLD: Doc = { title: "Old.hew", generation: 1, parts: [part("o1", "Side", [0.7, 0.5, 0.018])] };
const NEW: Doc = { title: "New.hew", generation: 0, parts: [part("o1", "Door", [0.4, 0.3, 0.018])] };

test("another document in the same window: its own parts in the window, the export and the stock", async () => {
  doc = OLD;
  assert.deepEqual(names(await surface.cut_list({ refresh: false }, ctx())), ["Side"]);
  posted.length = 0;
  open(NEW);
  assert.ok(posted.length && posted.every((e) => e === "document_replaced"), "the window is told");
  await surface.export({ format: "csv" }, ctx());
  assert.equal(saved.at(-1)!.name, "New.csv");
  assert.match(saved.at(-1)!.text, /Door/);
  assert.doesNotMatch(saved.at(-1)!.text, /Side/);
  assert.deepEqual(names(await surface.cut_list({ refresh: false }, ctx())), ["Door"]);
});

test("an edit in the same document doesn't replace what the window shows until it asks", async () => {
  open(OLD);
  await surface.cut_list({ refresh: false }, ctx());
  posted.length = 0;
  doc = { ...OLD, generation: 2, parts: [...OLD.parts, part("o2", "Shelf", [0.6, 0.3, 0.018])] };
  events.document_changed({ kind: "commit" });
  assert.deepEqual(posted, []);
  assert.deepEqual(names(await surface.cut_list({ refresh: false }, ctx())), ["Side"]);
  assert.deepEqual(names(await surface.cut_list({ refresh: true }, ctx())).sort(), ["Shelf", "Side"]);
});

test("a document replaced while the old one is being read, or while the save dialog is open", async () => {
  open(OLD);
  let once = true;
  onQuery = (m) => {
    if (once && m === "hew.query.scene") (once = false), open(NEW);
  };
  assert.deepEqual(names(await surface.cut_list({ refresh: true }, ctx())), ["Door"], "read again");
  assert.deepEqual(names(await surface.cut_list({ refresh: false }, ctx())), ["Door"]);
  const files = saved.length;
  onQuery = (m) => {
    if (m === "saveTarget") open(OLD);
  };
  await assert.rejects(surface.export({ format: "csv" }, ctx()), /another document/);
  assert.equal(saved.length, files, "no file under the wrong name");
  onQuery = () => {};
});

const PAPER = { paper: { w: 210, h: 297 }, area: { x: 10, y: 10, w: 190, h: 260 }, options: {}, locale: "en" };
const text = (r: any) => r.items.filter((i: any) => i.kind === "text").map((i: any) => i.text).join("\n");

test("a cancelled print isn't kept: the next one has the whole plan", async () => {
  open({ title: "M.hew", generation: 5, parts: [part("a", "Side", [0.7, 0.5, 0.018]), part("b", "Back", [0.9, 0.3, 0.006], "m2")] });
  held = [];
  solves = 0;
  const c = ctx();
  const first = commands["diagrams.count"](PAPER, c);
  first.catch(() => {});
  await until(() => solves === 1);
  c.abort();
  await assert.rejects(first, /cancelled/);
  assert.equal(solves, 1, "the other groups aren't solved for nobody");
  release();
  const { pages } = await commands["diagrams.count"](PAPER, ctx());
  let all = "";
  for (let index = 0; index < pages; index++) all += text(await commands["diagrams.page"]({ ...PAPER, index }, ctx()));
  assert.doesNotMatch(all, /cancelled|Couldn't|Could not/i);
  assert.match(all, /MDF/);
  assert.match(all, /Birch/);
});

test("cancelling one command leaves the others' plans alone, also when they share the work", async () => {
  open({ title: "N.hew", generation: 6, parts: [part("a", "Side", [0.7, 0.5, 0.018])] });
  held = [];
  solves = 0;
  const c = ctx();
  const cancelled = commands["diagrams.count"](PAPER, c);
  cancelled.catch(() => {});
  await until(() => solves === 1);
  const shares = commands["cutlist.count"](PAPER, ctx());
  const own = surface.cut_list({ refresh: false }, ctx());
  for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
  c.abort();
  await assert.rejects(cancelled, /cancelled/);
  release();
  assert.ok((await shares).pages > 0);
  assert.equal((await own).plan.groups[0].error, undefined);
});

test("labels: the left and the right hand of one solid each have their own drawing", async () => {
  const side = part("a", "Side", [0.7, 0.5, 0.018]);
  open({ title: "LR.hew", generation: 7, parts: [{ ...side, path: ["i1"] }, { ...side, path: ["i2"], mirrored: true }] });
  const { items } = await commands["labels.page"]({ ...PAPER, options: { layout: "a4-3x7", drawing: true, start: 1 }, index: 0 }, ctx());
  const drawn = items.filter((i: any) => i.kind === "path").map((i: any) => i.d.match(/[\d.]+/g).map(Number));
  assert.equal(drawn.length, 2);
  const falls = drawn.map(([, y1, , y2]: number[]) => y2 > y1);
  assert.notEqual(falls[0], falls[1], "one diagonal rises, the other falls");
});

test("the solver: cancelled while its Worker loads, before, and with others waiting", async () => {
  let load!: () => void;
  const loading = new Promise<void>((r) => (load = r));
  const solver = new WebSolver({ bytes: async () => (await loading, wasm) });
  const instance = JSON.stringify({ bin_types: [{ width: 10, height: 10, left_trim: 0, bottom_trim: 0 }], item_types: [] });
  const c = ctx();
  const gone = solver.solveFor(c.signal)("rectangleguillotine", instance, "{}") as Promise<string>;
  const stays = solver.solveFor(ctx().signal)("rectangleguillotine", instance, "{}") as Promise<string>;
  c.abort();
  await assert.rejects(gone, SolveCancelled);
  await assert.rejects(solver.solveFor(c.signal)("rectangleguillotine", instance, "{}") as Promise<string>, SolveCancelled);
  load();
  assert.match(await stays, /PLATE_ID/);
  assert.match((await solver.solveFor()("rectangleguillotine", instance, "{}")) as string, /PLATE_ID/);
});

test("the solver: a package file that doesn't load fails that solve, and the next tries again", async () => {
  let broken = true;
  const solver = new WebSolver({ bytes: async () => { if (broken) throw new Error("no file"); return wasm; } });
  const instance = JSON.stringify({ bin_types: [{ width: 10, height: 10, left_trim: 0, bottom_trim: 0 }], item_types: [] });
  await assert.rejects(solver.solveFor()("rectangleguillotine", instance, "{}") as Promise<string>, /no file/);
  broken = false;
  assert.match((await solver.solveFor()("rectangleguillotine", instance, "{}")) as string, /PLATE_ID/);
});
