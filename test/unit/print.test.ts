// The pages TinyCutList adds to Hew's Print dialog: the manifest's closed
// schemas, Hew's limits on every page, and where the labels land. No Hew.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { CutList, Part } from "../../src/cutlist/count.ts";
import type { CutGroup, CutPlan, SheetLayout } from "../../src/cutlist/nesting.ts";
import { documentTitle, stripExtension } from "../../src/print/data.ts";
import { checkPage, fit, LIMITS, pathSegments, textWidth, type Item, type PrintParams } from "../../src/print/items.ts";
import { DEFAULT_LAYOUT, drawingPaths, LABEL_LAYOUTS, labelSheet, labelSlots, MAX_START, pages, type PageSet, type PrintData } from "../../src/print/pages.ts";
import { words } from "../../src/print/strings.ts";

const root = new URL("../../", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("hew-plugin.json", root), "utf8"));
const catalog = (tag: string) => JSON.parse(readFileSync(new URL(`locales/${tag}.json`, root), "utf8")) as Record<string, string>;
const command = (id: string) => manifest.contributes.commands.find((c: any) => c.id === id);
const SETS: Record<string, PageSet> = { diagrams: "diagrams", "cut-list": "list", labels: "labels" };

// ---------------------------------------------------------------- a closed JSON Schema, as Hew checks it

/** The subset of JSON Schema the manifest uses. Answers the first problem, or null. */
function validate(schema: any, v: any, at = "$"): string | null {
  if (schema.const !== undefined) return v === schema.const ? null : `${at}: not ${schema.const}`;
  if (schema.enum) return schema.enum.includes(v) ? null : `${at}: ${v} not in ${schema.enum}`;
  if (schema.oneOf) {
    const ok = schema.oneOf.filter((s: any) => validate(s, v, at) === null).length;
    return ok === 1 ? null : `${at}: matches ${ok} of oneOf`;
  }
  const type = schema.type;
  if (type === "object") {
    if (!v || typeof v !== "object" || Array.isArray(v)) return `${at}: not an object`;
    for (const k of schema.required ?? []) if (!(k in v)) return `${at}: no ${k}`;
    for (const [k, x] of Object.entries(v)) {
      const s = schema.properties?.[k];
      if (s) {
        const e = validate(s, x, `${at}.${k}`);
        if (e) return e;
      } else if (schema.additionalProperties === false) return `${at}: unknown key ${k}`;
      else if (typeof schema.additionalProperties === "object") {
        const e = validate(schema.additionalProperties, x, `${at}.${k}`);
        if (e) return e;
      }
    }
    return null;
  }
  if (type === "array") {
    if (!Array.isArray(v)) return `${at}: not an array`;
    if (schema.maxItems !== undefined && v.length > schema.maxItems) return `${at}: over ${schema.maxItems} items`;
    for (let i = 0; i < v.length; i++) {
      const e = schema.items ? validate(schema.items, v[i], `${at}[${i}]`) : null;
      if (e) return e;
    }
    return null;
  }
  if (type === "integer" && !Number.isInteger(v)) return `${at}: not an integer`;
  if (type === "number" && (typeof v !== "number" || !Number.isFinite(v))) return `${at}: not a number`;
  if (type === "string" && typeof v !== "string") return `${at}: not a string`;
  if (type === "boolean" && typeof v !== "boolean") return `${at}: not a boolean`;
  if (schema.minimum !== undefined && v < schema.minimum) return `${at}: under ${schema.minimum}`;
  if (schema.maximum !== undefined && v > schema.maximum) return `${at}: over ${schema.maximum}`;
  return null;
}

/** Every object in a schema says `additionalProperties`: a closed schema all the way down. */
function closedEverywhere(schema: any, at = "$"): string[] {
  const out: string[] = [];
  if (schema.type === "object" && schema.properties && schema.additionalProperties !== false) out.push(at);
  for (const [k, s] of Object.entries(schema.properties ?? {})) out.push(...closedEverywhere(s, `${at}.${k}`));
  if (schema.items) out.push(...closedEverywhere(schema.items, `${at}[]`));
  for (const [i, s] of (schema.oneOf ?? []).entries()) out.push(...closedEverywhere(s, `${at}|${i}`));
  return out;
}

// ---------------------------------------------------------------- a cut list and its plan, by hand

function part(label: string, name: string, size: [number, number, number], count: number, material: string | null = "Birch plywood"): Part {
  return { label, name, object: `obj_${label}`, material, materialType: "sheet_good", size, mirrored: false, count, placements: [[`obj_${label}`]], otherNames: [], glueUps: [] } as Part;
}

function sample(rows = 6, each = 3): PrintData {
  const parts: Part[] = Array.from({ length: rows }, (_, i) =>
    part(String.fromCharCode(65 + (i % 26)) + (i >= 26 ? String(i) : ""), i % 5 === 0 ? `A rather long part name number ${i} that will not fit` : `Part ${i}`, [800 - i, 400, 18], each),
  );
  parts[1] = { ...parts[1], mirrored: true, otherNames: ["Side copy"], glueUps: ["GA"], thicknessMismatch: { part: 18, material: 19 } };
  const cutList: CutList = {
    parts,
    glueUps: [{ label: "GA", name: "Top", kind: "edge-glued", count: 1, boards: ["A", "B"], size: [800, 800, 18], placements: [] }],
    open: [{ name: "Hinge", id: "obj_h", kind: "open", count: 4 }],
    lookAlike: [],
  };
  const sheet = (k: number): SheetLayout => ({
    length: 2500, width: 1250, count: 1, efficiency: 72,
    parts: Array.from({ length: k }, (_, i) => ({ label: parts[i % parts.length].label, name: parts[i % parts.length].name, x: (i % 3) * 820, y: Math.floor(i / 3) * 410, length: 800, width: 400, rotated: false })),
    offcuts: [{ x: 0, y: 1230, length: 2500, width: 20 }],
  });
  const group: CutGroup = {
    material: "Birch plywood", kind: "sheet", thickness: 18,
    stock: { kind: "sheet", sheets: [[2500, 1250]], bars: [], kerf: 3.2, trim: 10, grain: true, guessed: true, preset: null },
    grain: true, sheets: [sheet(9), sheet(9), sheet(4)], bars: [], tooBig: [{ label: "A", count: 1 }], seconds: 0.1,
  };
  const bars: CutGroup = {
    material: "Pine", kind: "bar", section: [40, 20],
    stock: { kind: "bar", sheets: [], bars: [3000], kerf: 3, trim: 10, grain: false, guessed: false, preset: null },
    grain: false, sheets: [], bars: [{ length: 3000, count: 2, efficiency: 80, parts: [{ label: "C", name: "Rail", x: 10, length: 1200 }, { label: "D", name: "Stile", x: 1215, length: 600 }] }],
    tooBig: [], seconds: 0.1,
  };
  const plan: CutPlan = { groups: [group, bars], listOnly: [{ label: "Z", count: 2, material: "Steel" }] };
  return { title: "Cabinet", cutList, plan };
}

const A4 = { w: 210, h: 297 };
const params = (set: PageSet, options: PrintParams["options"] = {}, paper = A4, locale = "en"): PrintParams => ({
  paper,
  area: set === "labels" ? { x: 0, y: 0, ...paper } : { x: 10, y: 10, w: paper.w - 20, h: paper.h - 50 },
  options,
  locale,
});
const labelOptions = (o: Partial<{ start: number; layout: string; drawing: boolean; outline: boolean }> = {}) => ({ start: 1, layout: DEFAULT_LAYOUT, drawing: true, outline: false, ...o });

// ---------------------------------------------------------------- the manifest

test("print: three page sets, each naming two read-only commands", () => {
  const sets = manifest.contributes.printPages;
  assert.deepEqual(sets.map((s: any) => s.id), ["diagrams", "cut-list", "labels"]);
  assert.deepEqual(sets.map((s: any) => s.area), ["drawing", "drawing", "paper"]);
  for (const s of sets) {
    for (const id of [s.count, s.page]) {
      const c = command(id);
      assert.ok(c, `${id} is in contributes.commands`);
      assert.equal(c.class, "read_only", id);
      assert.match(id, /^[a-z0-9_]+(\.[a-z0-9_]+)*$/);
    }
  }
});

test("print: params schemas are closed and list every key Hew sends", () => {
  for (const s of manifest.contributes.printPages) {
    const optionTypes = Object.fromEntries((s.options ?? []).map((o: any) => [o.id, { check: "boolean", text: "string", select: "string", number: "number", length: "number" }[o.kind as string]]));
    for (const [id, keys] of [[s.count, ["paper", "area", "options", "locale"]], [s.page, ["paper", "area", "options", "locale", "index"]]] as const) {
      const { params: p, result: r } = command(id);
      assert.deepEqual(closedEverywhere(p), [], `${id} params open somewhere`);
      assert.deepEqual(closedEverywhere(r), [], `${id} result open somewhere`);
      assert.deepEqual(Object.keys(p.properties).sort(), [...keys].sort(), `${id} params keys`);
      assert.deepEqual([...p.required].sort(), [...keys].sort(), `${id} required`);
      assert.deepEqual(Object.keys(p.properties.paper.properties).sort(), ["h", "w"]);
      assert.deepEqual(Object.keys(p.properties.area.properties).sort(), ["h", "w", "x", "y"]);
      // the options: exactly the set's fields, typed as Hew sends them
      assert.deepEqual(Object.fromEntries(Object.entries(p.properties.options.properties).map(([k, v]: any) => [k, v.type])), optionTypes, `${id} options`);
      // what Hew sends passes, one extra key anywhere doesn't
      const sent: any = { paper: A4, area: { x: 0, y: 0, ...A4 }, options: Object.fromEntries((s.options ?? []).map((o: any) => [o.id, o.default])), locale: "it-IT", ...(keys.length === 5 ? { index: 0 } : {}) };
      assert.equal(validate(p, sent), null, `${id}: ${validate(p, sent)}`);
      assert.notEqual(validate(p, { ...sent, extra: 1 }), null);
      assert.notEqual(validate(p, { ...sent, options: { ...sent.options, extra: 1 } }), null);
    }
  }
});

test("print: the label options match the layouts the code knows", () => {
  const labels = manifest.contributes.printPages.find((s: any) => s.id === "labels");
  const opt = (id: string) => labels.options.find((o: any) => o.id === id);
  assert.equal(opt("start").min, 1);
  assert.equal(opt("start").max, MAX_START);
  assert.equal(opt("start").default, 1);
  assert.deepEqual(opt("layout").choices.map((c: any) => c.value).sort(), Object.keys(LABEL_LAYOUTS).sort());
  assert.equal(opt("layout").default, DEFAULT_LAYOUT);
  assert.ok(labels.options.length <= 8);
  // every sheet is a portrait sheet, and each choice stops "first free label" at its own count (Hew >= 1.6.0-pre.3)
  assert.equal(labels.orientation, "portrait");
  for (const c of opt("layout").choices) {
    const lay = LABEL_LAYOUTS[c.value];
    assert.ok(lay.paper[0] < lay.paper[1], `${c.value} is a portrait sheet`);
    assert.deepEqual(c.limits, { start: { max: lay.cols * lay.rows } }, c.value);
  }
  assert.equal(manifest.hew, ">=1.6.0-pre.3", "orientation and limits need pre.3; pre.2 refuses them as unknown fields");
});

test("print: the label sheet names fit the Print dialog's select (about 40 characters)", () => {
  for (const lang of ["en", "it"]) {
    const c = catalog(lang);
    for (const [k, v] of Object.entries(c)) if (k.startsWith("layout.")) assert.ok((v as string).length <= 40, `${lang} ${k}: ${v}`);
  }
});

test("print: every catalog key the manifest uses is in English and Italian", () => {
  const keys = new Set<string>();
  JSON.stringify(manifest, (k, v) => (k === "$t" ? (keys.add(v), v) : v));
  const en = catalog("en"), it = catalog("it");
  assert.ok(keys.size > 10);
  for (const k of keys) {
    assert.ok(en[k], `en has ${k}`);
    assert.ok(it[k], `it has ${k}`);
  }
  assert.deepEqual(Object.keys(it).sort(), Object.keys(en).sort());
  assert.deepEqual(manifest.locales, { default: "en", catalogs: "locales" });
});

// ---------------------------------------------------------------- the pages

const kinds = (items: Item[]) => new Set(items.map((i) => i.kind));

test("print: every page of every set is within Hew's limits and passes the result schema", () => {
  const big = sample(60, 5); // 300 pieces
  const papers = [A4, { w: 215.9, h: 279.4 }, { w: 420, h: 297 }, { w: 148, h: 210 }];
  for (const [id, set] of Object.entries(SETS)) {
    const s = manifest.contributes.printPages.find((x: any) => x.id === id);
    const result = command(s.page).result;
    for (const data of [sample(), big]) for (const paper of papers) for (const locale of ["en", "it-IT"]) {
      const all = pages(set, data, params(set, set === "labels" ? labelOptions() : {}, paper, locale));
      assert.ok(all.length > 0 && all.length <= LIMITS.pages, `${set}: ${all.length} pages`);
      assert.equal(validate(command(s.count).result, { pages: all.length }), null);
      all.forEach((items, i) => {
        assert.deepEqual(checkPage(items), [], `${set} page ${i} on ${paper.w}×${paper.h}`);
        assert.equal(validate(result, { items }), null, `${set} page ${i}: ${validate(result, { items })}`);
        for (const it of items) if (it.kind === "text") assert.ok([...it.text].length <= LIMITS.textChars, it.text);
      });
    }
  }
});

test("print: the diagrams draw every placed part, and nothing to cut is no pages", () => {
  const data = sample();
  const all = pages("diagrams", data, params("diagrams"));
  const parts = all.flat().filter((i) => i.kind === "rect" && i.fill === 1);
  assert.equal(parts.length, 9 + 9 + 4 + 2);
  assert.ok(kinds(all.flat()).has("text"));
  assert.deepEqual(pages("diagrams", { ...data, plan: { groups: [], listOnly: [] } }, params("diagrams")), []);
  assert.deepEqual(pages("list", { ...data, cutList: { ...data.cutList, parts: [] } }, params("list")), []);
});

test("print: the parts-list-only note never takes a page of its own", () => {
  const data = sample();
  const isNote = (i: Item) => i.kind === "text" && i.text.startsWith(words("en").listOnly);
  const where = new Set<string>();
  for (let h = 150; h <= 420; h++) {
    const all = pages("diagrams", data, params("diagrams", {}, { w: 210, h }));
    for (const [i, items] of all.entries()) assert.ok(items.some((x) => x.kind === "rect"), `paper ${h} mm high: page ${i + 1} of ${all.length} has no diagram`);
    const at = all.flatMap((items, i) => (items.some(isNote) ? [i] : []));
    assert.equal(at.length, 1, `paper ${h} mm high: the note is there once`);
    where.add(at[0] === 0 && all.length > 1 ? "first page" : "last page");
    if (at[0] > 0) assert.equal(at[0], all.length - 1);
  }
  assert.deepEqual([...where].sort(), ["first page", "last page"], "both cases were tried");
});

test("print: the cut list carries its header onto each page and keeps every row", () => {
  const data = sample(120, 1);
  const all = pages("list", data, params("list"));
  assert.ok(all.length >= 3);
  for (const items of all) assert.ok(items.some((i) => i.kind === "text" && i.text === "Qty" && i.bold), "header on each page");
  const labels = all.flat().filter((i): i is Extract<Item, { kind: "text" }> => i.kind === "text" && !!i.bold && /^[A-Z]\d*$/.test(i.text));
  assert.equal(new Set(labels.map((l) => l.text)).size, new Set(data.cutList.parts.map((p) => p.label)).size);
});

test("print: the diagrams and the cut list stay inside the drawing area Hew gives", () => {
  const bottom = 10 + (297 - 50) + 0.01;
  for (const set of ["diagrams", "list"] as const) {
    for (const items of pages(set, sample(120, 2), params(set))) {
      for (const i of items) {
        const ys = i.kind === "line" ? [i.y1, i.y2] : i.kind === "rect" ? [i.y, i.y + i.h] : "y" in i ? [i.y] : [];
        for (const y of ys) assert.ok(y >= 10 && y <= bottom, `${set}: ${i.kind} at y ${y}`);
      }
    }
  }
});

test("print: Italian pages", () => {
  const it = pages("list", sample(), params("list", {}, A4, "it-IT")).flat();
  assert.ok(it.some((i) => i.kind === "text" && i.text === "Distinta di taglio"));
  assert.equal(words("it_IT").sheet, "Pannello");
  assert.equal(words("de").sheet, "Sheet");
});

// ---------------------------------------------------------------- labels and the first free label

/** The top-left corner of each label drawn (its outline), in order. */
const corners = (items: Item[]) => items.filter((i): i is Extract<Item, { kind: "rect" }> => i.kind === "rect").map((r) => [r.x, r.y]);

test("print: labels start at the first free label and run on to new sheets", () => {
  const data = sample(4, 3); // 12 pieces
  const lay = LABEL_LAYOUTS["a4-3x7"];
  const at = (slot: number) => [Math.round((lay.left + (slot % 3) * lay.dx) * 100) / 100, Math.round((lay.top + Math.floor(slot / 3) * lay.dy) * 100) / 100];

  const one = pages("labels", data, params("labels", labelOptions({ outline: true })));
  assert.equal(one.length, 1);
  assert.deepEqual(corners(one[0])[0], at(0));

  // 15 used: label 16 is the first free one; 6 fit, the other 6 go on a new sheet from its corner
  const shifted = pages("labels", data, params("labels", labelOptions({ start: 16, outline: true })));
  assert.equal(shifted.length, 2);
  assert.equal(corners(shifted[0]).length, 6);
  assert.deepEqual(corners(shifted[0])[0], at(15));
  assert.deepEqual(corners(shifted[1])[0], at(0));
  assert.equal(corners(shifted[1]).length, 6);

  // nothing is drawn on the used labels
  const top = lay.top + 5 * lay.dy - 0.01;
  for (const i of shifted[0]) if ("y" in i) assert.ok(i.y >= top, `item at y ${i.y} on a used label`);
  for (const i of shifted[0]) if (i.kind === "path") assert.fail("no drawings without data.drawings");
});

test("print: the first free label is clamped to the sheet, and each layout has its own count", () => {
  assert.equal(labelSheet({ start: 30, layout: "a4-2x4" }).start, 8);
  assert.equal(labelSheet({ start: 0, layout: "a4-2x4" }).start, 1);
  assert.equal(labelSheet({ start: 2.6, layout: "nope" }).start, 3);
  assert.equal(labelSheet({ layout: "nope" }).per, 21);
  const data = sample(3, 3); // 9 pieces
  assert.equal(pages("labels", data, params("labels", labelOptions({ layout: "a4-2x4", start: 8 }))).length, 2);
  assert.equal(pages("labels", data, params("labels", labelOptions({ layout: "letter-3x10", start: 22 }), { w: 215.9, h: 279.4 })).length, 1);
  assert.equal(pages("labels", data, params("labels", labelOptions({ layout: "letter-3x10", start: 23 }), { w: 215.9, h: 279.4 })).length, 2);
});

test("print: labels show the part's drawing when there is one, within the path limits", () => {
  const data = sample(2, 1);
  // a busy drawing: 5000 segments, far over one path's limits
  const segments = Array.from({ length: 5000 }, (_, i) => [i % 100, Math.floor(i / 100), (i % 100) + 0.7, Math.floor(i / 100) + 0.4] as [number, number, number, number]);
  data.drawings = new Map([["A", { w: 100, h: 50, segments }]]);
  const [page] = pages("labels", data, params("labels", labelOptions()));
  const paths = page.filter((i): i is Extract<Item, { kind: "path" }> => i.kind === "path");
  assert.ok(paths.length >= 3);
  for (const p of paths) {
    assert.ok(p.d.length <= LIMITS.pathChars);
    assert.ok(pathSegments(p.d)! <= LIMITS.pathSegments);
  }
  assert.equal(paths.reduce((s, p) => s + pathSegments(p.d)!, 0), 5000);
  assert.deepEqual(checkPage(page), []);
  // off: no drawing
  const [plain] = pages("labels", data, params("labels", labelOptions({ drawing: false })));
  assert.ok(!plain.some((i) => i.kind === "path"));
});

test("print: drawings join segments that meet into one run", () => {
  const box = { x: 0, y: 0, w: 10, h: 10 };
  const [p] = drawingPaths({ w: 10, h: 10, segments: [[0, 0, 10, 0], [10, 0, 10, 10], [10, 10, 0, 10], [5, 5, 6, 6]] }, box);
  assert.equal(p.kind, "path");
  assert.equal((p as any).d, "M0 0L10 0L10 10L0 10M5 5L6 6");
});

// ---------------------------------------------------------------- the checks themselves

test("print: checkPage catches what Hew refuses", () => {
  assert.deepEqual(checkPage([{ kind: "text", x: 0, y: 0, size: 3, text: "ok" }]), []);
  assert.equal(checkPage([{ kind: "text", x: 0, y: 0, size: 0.5, text: "small" }]).length, 1);
  assert.equal(checkPage([{ kind: "line", x1: 0, y1: 0, x2: 1, y2: NaN, width: 0.2 }]).length, 1);
  assert.equal(checkPage([{ kind: "line", x1: 0, y1: 0, x2: 1, y2: 1, width: 30 }]).length, 1);
  assert.equal(checkPage([{ kind: "path", d: "M0 0A1 1 0 0 1 2 2" }]).length, 1);
  assert.equal(checkPage([{ kind: "rect", x: 0, y: 0, w: 1, h: 1, colour: 1 } as any]).length, 1);
  assert.equal(checkPage(Array.from({ length: 9 }, () => ({ kind: "image", x: 0, y: 0, w: 1, h: 1, png: "iVBO" }) as Item)).length, 1);
  assert.equal(checkPage(Array.from({ length: 2001 }, () => ({ kind: "line", x1: 0, y1: 0, x2: 1, y2: 1, width: 0.2 }) as Item)).length, 1);
  assert.equal(pathSegments("M0 0L1 1 2 2H3V4C1 1 2 2 3 3Q1 1 2 2Z"), 7);
  assert.equal(pathSegments("M0 0 1 1"), 1);
  assert.equal(pathSegments("L0"), null);
});

test("print: text is cut to the width estimated for it", () => {
  const t = fit("A rather long part name that will not fit", 4, 30);
  assert.ok(t.endsWith("…"));
  assert.ok(textWidth(t, 4) <= 30);
  assert.equal(fit("Short", 4, 30), "Short");
});

// ---------------------------------------------------------------- the document's name

test("print: the heading is the document's title without its extension", async () => {
  const host = (documents: unknown) => ({ query: async (): Promise<any> => ({ documents }) });
  assert.equal(await documentTitle(host([{ id: "doc_1", title: "Cabinet.hew", dirty: false, document_id: "d", path: null }])), "Cabinet");
  assert.equal(await documentTitle(host([{ id: "doc_1", title: "Mobile TV.skp", dirty: true, document_id: null }])), "Mobile TV");
  assert.equal(await documentTitle(host([{ id: "doc_1", title: "Senza titolo", dirty: true, document_id: null }])), "Senza titolo");
  assert.equal(await documentTitle(host([])), "Hew model");
  assert.equal(await documentTitle({ query: async () => { throw new Error("no"); } }), "Hew model");
  assert.equal(stripExtension("v1.2 shelf"), "v1.2 shelf");
});

test("print: on landscape paper the labels skip the rows past its edge instead of losing them", () => {
  // Hew prints a job on one paper: with its drawing pages in, an A4 job can be landscape
  const landscape = { w: 297, h: 210 };
  const lay = LABEL_LAYOUTS["a4-3x7"];
  const slots = labelSlots(lay, landscape);
  assert.equal(slots.length, 15); // rows 6 and 7 are off the paper
  const data = sample(4, 3); // 12 pieces
  const all = pages("labels", data, { ...params("labels", labelOptions({ start: 5, outline: true }), landscape) });
  assert.equal(all.length, 2); // 11 on the first sheet (5 to 15), 1 on the next
  assert.equal(corners(all[0]).length, 11);
  assert.equal(corners(all[1]).length, 1);
  for (const page of all) for (const i of page) if (i.kind === "rect") assert.ok(i.y + i.h <= 210.5, `label at y ${i.y}`);
  // a start past the positions that fit begins on the next sheet, with no blank page
  const late = pages("labels", data, params("labels", labelOptions({ start: 20, outline: true }), landscape));
  assert.equal(late.length, 1);
  assert.deepEqual(corners(late[0])[0], [lay.left, lay.top]);
});

test("print: a long list of solids not closed, or of parts not planned, runs on to the next page", () => {
  const p = params("list");
  const bottom = p.area.y + p.area.h;
  const words_ = (all: Item[][]) => all.flat().flatMap((i) => (i.kind === "text" ? i.text.split(/\s+/) : []));
  const data = sample(3, 1); // 1500 names take more than a page by themselves
  data.cutList.open = Array.from({ length: 1500 }, (_, i) => ({ name: `Handle${i}`, id: `o${i}`, kind: "open" as const, count: 1 }));
  data.plan.listOnly = Array.from({ length: 1500 }, (_, i) => ({ label: `Z${i}`, count: 1, material: "Steel" }) as any);
  for (const set of ["list", "diagrams"] as const) {
    const all = pages(set, data, { ...params(set), area: p.area });
    assert.ok(all.length > 1);
    for (const items of all) {
      for (const i of items) if (i.kind === "text") assert.ok(i.y <= bottom, `${set}: "${i.text.slice(0, 30)}" at y ${i.y}, under the area's ${bottom}`);
      assert.deepEqual(checkPage(items), []);
    }
    const seen = new Set(words_(all));
    for (let i = 0; i < 1500; i++) {
      if (set === "list") assert.ok(seen.has(`Handle${i}`), `Handle${i} is printed`);
      assert.ok(seen.has(`Z${i}`), `Z${i} is printed`);
    }
  }
});
