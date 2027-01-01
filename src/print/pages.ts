// TinyCutList's pages in Hew's Print dialog: three sets, each a list of pages
// made of lines, rectangles, text and paths (src/print/items.ts).
//
//   - Cutting diagrams: every sheet and bar with its parts, as the window
//     draws them, in Hew's drawing area (Hew adds its title block).
//   - Cut list: the parts table and the glue-ups, in the drawing area.
//   - Labels: one label per piece, on a sheet of label stock, from the
//     paper's corner. `start` skips the labels already used on the sheet.
//
// Pure functions of the cut list, its plan and the params Hew sends, so the
// tests run them without Hew. src/plugin/main.ts answers the commands.

import { thicknessNote, type CutList, type Part } from "../cutlist/count.ts";
import { totals, type BarLayout, type CutGroup, type CutPlan, type SheetLayout } from "../cutlist/nesting.ts";
import { MILLIMETRES, type Lengths } from "../cutlist/units.ts";
import { fit, LIMITS, mm, sizeToFit, textWidth, wrap, type Box, type Item, type PrintParams } from "./items.ts";
import { words, type Words } from "./strings.ts";

/** A part's hidden-line drawing, in mm, y down, from (0, 0) to (w, h): one [x1, y1, x2, y2] per segment. */
export type Drawing = { w: number; h: number; segments: [number, number, number, number][] };

export type PrintData = {
  /** The document's name, without its extension. */
  title: string;
  cutList: CutList;
  plan: CutPlan;
  /** Part drawings for the labels, by the part's label: a left and a right hand share their solid, not their drawing. */
  drawings?: Map<string, Drawing>;
};

export type PageSet = "diagrams" | "list" | "labels";

/** Every page of one set. `count` answers its length and `page` one of them. */
export function pages(set: PageSet, data: PrintData, params: PrintParams, L: Lengths = MILLIMETRES): Item[][] {
  // nothing to cut or list: no pages, and the dialog's row says "No pages"
  if (set === "diagrams" && !data.plan.groups.length) return [];
  if (set !== "diagrams" && !data.cutList.parts.length) return [];
  const out = set === "diagrams" ? diagramPages(data, params, L) : set === "list" ? listPages(data, params, L) : labelPages(data, params, L);
  return out.slice(0, LIMITS.pages);
}

// ---------------------------------------------------------------- flowing blocks onto pages

/** A piece of a page that is never split: its height, its items once placed at `y`, and the space under it (GAP). */
type Block = { h: number; items: (y: number) => Item[]; gap?: number };

const GAP = 3;

/** Blocks top to bottom, a new page when the next doesn't fit; every page starts with `head(first)`. */
function flow(area: Box, head: (first: boolean) => { h: number; items: Item[] }, blocks: Block[]): Item[][] {
  const pagesOut: Item[][] = [];
  let page: Item[] = [];
  let y = 0;
  let empty = true;
  const start = () => {
    const hd = head(pagesOut.length === 0);
    page = [...hd.items];
    y = area.y + hd.h;
    empty = true;
    pagesOut.push(page);
  };
  start();
  for (const b of blocks) {
    const items = () => b.items(y);
    if (!empty && (y + b.h > area.y + area.h || page.length + items().length > LIMITS.items - 50)) start();
    page.push(...items());
    y += b.h + (b.gap ?? GAP);
    empty = false;
  }
  return pagesOut;
}

/** The title and the set's name on top of each page, with a rule under them. */
function heading(area: Box, title: string, what: string, W: Words): (first: boolean) => { h: number; items: Item[] } {
  return (first) => {
    const size = first ? 5 : 3.6;
    const right = first ? what : `${what} (${W.continued})`;
    const rightW = textWidth(right, 3.2) + 4;
    const items: Item[] = [
      { kind: "text", x: mm(area.x), y: mm(area.y + size), size, bold: true, text: fit(title, size, area.w - rightW, true) },
      { kind: "text", x: mm(area.x + area.w), y: mm(area.y + size), size: 3.2, align: "right", gray: 0.35, text: right },
      { kind: "line", x1: mm(area.x), y1: mm(area.y + size + 2), x2: mm(area.x + area.w), y2: mm(area.y + size + 2), width: 0.3 },
    ];
    return { h: size + 2 + 4, items };
  };
}

/** Paragraph lines, wrapped to the area's width. */
function paragraph(area: Box, text: string, size: number, gray = 0, bold = false): Block {
  const lines = wrap(text, size, area.w, bold);
  const lh = size * 1.35;
  return {
    h: lines.length * lh,
    items: (y) => lines.map((t, i) => ({ kind: "text", x: mm(area.x), y: mm(y + size + i * lh), size, text: t, gray, bold }) as Item),
  };
}

/** A paragraph that may run on to the next page: one block per line. */
function lines(area: Box, text: string, size: number, gray = 0): Block[] {
  const all = wrap(text, size, area.w);
  return all.map((t, i) => ({
    h: size * 1.35,
    gap: i < all.length - 1 ? 0 : GAP,
    items: (y) => [{ kind: "text", x: mm(area.x), y: mm(y + size), size, text: t, gray, bold: false }],
  }));
}

const together = (...blocks: Block[]): Block => ({
  h: blocks.reduce((s, b) => s + b.h, 0) + GAP * (blocks.length - 1),
  items: (y) => {
    const out: Item[] = [];
    for (const b of blocks) {
      out.push(...b.items(y));
      y += b.h + GAP;
    }
    return out;
  },
});

// ---------------------------------------------------------------- cutting diagrams

/** A label and the size under it, centred in a box, as large as the box allows (nothing if it can't be read). */
function boxTexts(x: number, y: number, w: number, h: number, label: string, sub: string, max: number): Item[] {
  const fs = Math.min(max, h * 0.5, sizeToFit(label, max, w * 0.85, true));
  if (fs < 1.4 || textWidth(label, fs, true) > w * 0.95) return [];
  const cx = mm(x + w / 2);
  const fs2 = Math.min(fs * 0.62, sizeToFit(sub, fs, w * 0.9));
  if (sub && fs2 >= 1.2 && h >= (fs + fs2) * 1.25 && textWidth(sub, fs2) <= w * 0.95) {
    const top = y + (h - (fs + fs2) * 1.15) / 2;
    return [
      { kind: "text", x: cx, y: mm(top + fs * 0.85), size: mm(fs), text: label, bold: true, align: "center" },
      { kind: "text", x: cx, y: mm(top + fs * 1.15 + fs2 * 0.85), size: mm(fs2), text: sub, gray: 0.3, align: "center" },
    ];
  }
  return [{ kind: "text", x: cx, y: mm(y + h / 2 + fs * 0.35), size: mm(fs), text: label, bold: true, align: "center" }];
}

/** The four sides of a rectangle as dashed lines (a rect item has no dash). */
const dashedRect = (x: number, y: number, w: number, h: number, gray: number): Item[] =>
  [[x, y, x + w, y], [x + w, y, x + w, y + h], [x + w, y + h, x, y + h], [x, y + h, x, y]].map(
    ([x1, y1, x2, y2]) => ({ kind: "line", x1: mm(x1), y1: mm(y1), x2: mm(x2), y2: mm(y2), width: 0.15, gray, dash: [1.2, 0.8] }) as Item,
  );

function sheetItems(s: SheetLayout, trim: number, x0: number, y0: number, k: number, L: Lengths): Item[] {
  const W = s.width;
  const items: Item[] = [{ kind: "rect", x: mm(x0), y: mm(y0), w: mm(s.length * k), h: mm(W * k), fill: 0.88, stroke: 0, width: 0.3 }];
  if (trim > 0) items.push(...dashedRect(x0 + trim * k, y0 + trim * k, (s.length - 2 * trim) * k, (W - 2 * trim) * k, 0.45));
  const max = 4.5;
  for (const o of s.offcuts) {
    const x = x0 + o.x * k, y = y0 + (W - o.y - o.width) * k, w = o.length * k, h = o.width * k;
    items.push({ kind: "rect", x: mm(x), y: mm(y), w: mm(w), h: mm(h), fill: 0.78, stroke: 0.55, width: 0.1 });
    for (const t of boxTexts(x, y, w, h, L.dims([o.length, o.width]), "", max * 0.6)) items.push({ ...t, bold: false, gray: 0.35 } as Item);
  }
  for (const p of s.parts) {
    const [pw, ph] = p.rotated ? [p.width, p.length] : [p.length, p.width];
    const x = x0 + p.x * k, y = y0 + (W - p.y - ph) * k, w = pw * k, h = ph * k;
    items.push({ kind: "rect", x: mm(x), y: mm(y), w: mm(w), h: mm(h), fill: 1, stroke: 0, width: 0.25 });
    items.push(...boxTexts(x, y, w, h, p.label, L.dims([p.length, p.width]), max));
  }
  return items;
}

function barItems(b: BarLayout, trim: number, x0: number, y0: number, k: number, h: number, L: Lengths): Item[] {
  const items: Item[] = [{ kind: "rect", x: mm(x0), y: mm(y0), w: mm(b.length * k), h: mm(h), fill: 0.88, stroke: 0, width: 0.3 }];
  if (trim > 0) items.push(...dashedRect(x0 + trim * k, y0, (b.length - 2 * trim) * k, h, 0.45));
  for (const p of b.parts) {
    const x = x0 + p.x * k, w = p.length * k;
    items.push({ kind: "rect", x: mm(x), y: mm(y0), w: mm(w), h: mm(h), fill: 1, stroke: 0, width: 0.25 });
    items.push(...boxTexts(x, y0, w, h, p.label, L.show(p.length), 3.5));
  }
  return items;
}

function groupTitle(g: CutGroup, L: Lengths, W: Words): string {
  const what = g.kind === "sheet" ? L.show(g.thickness!) : L.dims(g.section!);
  return `${g.material ?? W.noMaterial}, ${what}`;
}

function groupNote(g: CutGroup, L: Lengths, W: Words): string {
  const t = totals(g);
  const sizes = g.kind === "sheet" ? g.stock.sheets.map((s) => L.dims(s)).join(", ") : g.stock.bars.map(L.show).join(", ");
  const kerf = W.kerf[0].toUpperCase() + W.kerf.slice(1);
  return (
    `${W.count(t.stock, g.kind)} (${W.stock} ${sizes}), ${W.count(t.parts, "part")}. ` +
    `${kerf} ${L.fine(g.stock.kerf)}, ${W.trim} ${L.fine(g.stock.trim)}${g.grain ? `, ${W.grain}` : ""}.`
  );
}

export function diagramPages(data: PrintData, params: PrintParams, L: Lengths = MILLIMETRES): Item[][] {
  const { area } = params;
  const W = words(params.locale);
  const names = new Map(data.cutList.parts.map((p) => [p.label, p.name]));
  const blocks: Block[] = [];
  const legend = (labels: string[]) => {
    const counts = new Map<string, number>();
    for (const l of labels) counts.set(l, (counts.get(l) ?? 0) + 1);
    return [...counts].map(([l, k]) => `${l} ${names.get(l) ?? ""}${k > 1 ? ` ×${k}` : ""}`).join(" · ");
  };
  if (!data.plan.groups.length) blocks.push(paragraph(area, W.nothingToCut, 3.2, 0.3));
  for (const g of data.plan.groups) {
    const head = together(
      paragraph(area, groupTitle(g, L, W), 4, 0, true),
      paragraph(area, groupNote(g, L, W) + (g.stock.guessed ? ` ${W.guessed}` : ""), 2.8, 0.3),
      ...(g.error ? [paragraph(area, `${W.couldNotPlan} ${g.error}`, 2.8)] : []),
      ...(g.tooBig.length ? [paragraph(area, `${W.tooBig} ${g.tooBig.map((x) => `${x.label} ×${x.count}`).join(", ")}`, 2.8)] : []),
    );
    const layouts: Block[] = [];
    if (g.kind === "sheet") {
      g.sheets.forEach((s, i) => {
        const k = Math.min(area.w / s.length, (area.h * 0.62) / s.width);
        const caption = paragraph(area, `${W.sheet} ${i + 1}${s.count > 1 ? ` ×${s.count}` : ""}: ${L.dims([s.length, s.width])}, ${W.used(s.efficiency)}`, 3.2, 0, true);
        const leg = paragraph(area, legend(s.parts.map((p) => p.label)), 2.6, 0.3);
        layouts.push({
          h: caption.h + 1.5 + s.width * k + 1.5 + leg.h,
          items: (y) => [
            ...caption.items(y),
            ...sheetItems(s, g.stock.trim, area.x, y + caption.h + 1.5, k, L),
            ...leg.items(y + caption.h + 1.5 + s.width * k + 1.5),
          ],
        });
      });
    } else {
      const longest = Math.max(...g.bars.map((b) => b.length), 1);
      const k = area.w / longest;
      g.bars.forEach((b, i) => {
        const caption = paragraph(area, `${W.bar} ${i + 1}${b.count > 1 ? ` ×${b.count}` : ""}: ${L.show(b.length)}, ${W.used(b.efficiency)}`, 3.2, 0, true);
        const leg = paragraph(area, legend(b.parts.map((p) => p.label)), 2.6, 0.3);
        const h = 8;
        layouts.push({
          h: caption.h + 1.5 + h + 1.5 + leg.h,
          items: (y) => [...caption.items(y), ...barItems(b, g.stock.trim, area.x, y + caption.h + 1.5, k, h, L), ...leg.items(y + caption.h + 1.5 + h + 1.5)],
        });
      });
    }
    // a group's title stays with its first diagram
    blocks.push(layouts.length ? together(head, layouts[0]) : head, ...layouts.slice(1));
  }
  const head = heading(area, data.title, W.diagrams, W);
  const diagrams = flow(area, head, blocks);
  if (!data.plan.listOnly.length) return diagrams;
  const note = lines(area, `${W.listOnly} ${data.plan.listOnly.map((x) => `${x.label} ×${x.count} (${x.material ?? W.noMaterial})`).join(", ")}.`, 2.8, 0.3);
  // The note goes under the last diagram. When that page is full it would take
  // a page of its own, so it goes above the first diagram instead.
  const after = flow(area, head, [...blocks, ...note]);
  return after.length > diagrams.length ? flow(area, head, [...note, ...blocks]) : after;
}

// ---------------------------------------------------------------- the cut list

type Column = { title: string; share: number; align: "left" | "right"; bold?: boolean; wrap?: boolean };

/** A table: a header row, then rows whose wrapped cells set their height. Rows never split. */
function table(area: Box, columns: Column[], rows: string[][], size: number): { header: Block; rows: Block[] } {
  const total = columns.reduce((s, c) => s + c.share, 0);
  const widths = columns.map((c) => (area.w * c.share) / total);
  const xs = widths.map((_, i) => area.x + widths.slice(0, i).reduce((s, w) => s + w, 0));
  const pad = 1;
  const lh = size * 1.3;
  const cellLines = (text: string, i: number) => {
    const c = columns[i];
    const room = widths[i] - 2 * pad;
    if (!c.wrap) return [fit(text, size, room, c.bold)];
    const lines = wrap(text, size, room, c.bold);
    return lines.length > 3 ? [...lines.slice(0, 2), fit(lines.slice(2).join(" "), size, room, c.bold)] : lines;
  };
  const cells = (texts: string[], opts: { bold?: boolean; gray?: number; size?: number }) => {
    const lines = texts.map(cellLines);
    const n = Math.max(1, ...lines.map((l) => l.length));
    const h = n * lh + 1.2;
    return {
      h,
      items: (y: number): Item[] => {
        const out: Item[] = [];
        lines.forEach((ls, i) =>
          ls.forEach((t, j) => {
            if (!t) return;
            const c = columns[i];
            const x = c.align === "right" ? xs[i] + widths[i] - pad : xs[i] + pad;
            out.push({ kind: "text", x: mm(x), y: mm(y + size + j * lh), size: opts.size ?? size, text: t, align: c.align, bold: opts.bold ?? c.bold ?? false, gray: opts.gray ?? 0 });
          }),
        );
        out.push({ kind: "line", x1: mm(area.x), y1: mm(y + h), x2: mm(area.x + area.w), y2: mm(y + h), width: opts.bold ? 0.3 : 0.1, gray: opts.bold ? 0 : 0.7 });
        return out;
      },
    };
  };
  return {
    header: cells(columns.map((c) => c.title), { bold: true, gray: 0.3 }),
    rows: rows.map((r) => cells(r, {})),
  };
}

export function listPages(data: PrintData, params: PrintParams, L: Lengths = MILLIMETRES): Item[][] {
  const { area } = params;
  const W = words(params.locale);
  const res = data.cutList;
  const C = W.columns;
  const u = L.unit ? ` (${L.unit})` : "";
  const size = 2.9;
  const tight = (b: Block): Block => ({ ...b, gap: 0 }); // a table's rows sit one under the other

  const blocks: Block[] = [];
  const pieces = res.parts.reduce((s, p) => s + p.count, 0);
  blocks.push(paragraph(area, `${W.count(pieces, "part")}, ${W.count(res.parts.length, "row")}.`, 3, 0.3));

  const partNotes = (p: Part) =>
    [
      thicknessNote(p) ? W.thickness(L.show(p.thicknessMismatch!.part), L.show(p.thicknessMismatch!.material)) : "",
      p.mirrored ? W.mirrored : "",
      p.otherNames.length ? `${W.alsoNamed} ${p.otherNames.join(", ")}` : "",
      p.glueUps.length ? `${W.gluedUpIn} ${p.glueUps.join(", ")}` : "",
    ].filter(Boolean).join("; ");
  const parts = table(
    area,
    [
      { title: "", share: 6, align: "left", bold: true },
      { title: C.part, share: 27, align: "left", wrap: true },
      { title: C.qty, share: 5, align: "right" },
      { title: `${C.l}${u}`, share: 10, align: "right" },
      { title: `${C.w}${u}`, share: 10, align: "right" },
      { title: `${C.t}${u}`, share: 9, align: "right" },
      { title: C.material, share: 16, align: "left", wrap: true },
      { title: C.notes, share: 17, align: "left", wrap: true },
    ],
    res.parts.map((p) => [p.label, p.name, String(p.count), ...p.size.map((v) => L.bare(v)), p.material ?? "—", partNotes(p)]),
    size,
  );
  const headed = (h: Block, r: Block): Block => ({ h: h.h + r.h, items: (y) => [...h.items(y), ...r.items(y + h.h)] });
  // the header goes with the first row, and again on top of a new page (below)
  const header = parts.header;
  parts.rows.forEach((r, i) => blocks.push(tight(i === 0 ? headed(header, r) : r)));

  if (res.glueUps.length) {
    const kind = { laminated: W.laminated, "edge-glued": W.edgeGlued, mixed: W.mixed } as const;
    const glue = table(
      area,
      [
        { title: "", share: 6, align: "left", bold: true },
        { title: W.glueUps, share: 29, align: "left", wrap: true },
        { title: C.qty, share: 6, align: "right" },
        { title: W.blank, share: 24, align: "left" },
        { title: W.boards, share: 35, align: "left", wrap: true },
      ],
      res.glueUps.map((g) => [g.label, g.name, String(g.count), L.dims(g.size), `${kind[g.kind]}: ${g.boards.join(" + ")}`]),
      size,
    );
    blocks.push({ h: 2, items: () => [] });
    glue.rows.forEach((r, i) => blocks.push(tight(i === 0 ? headed(glue.header, r) : r)));
  }
  if (data.plan.listOnly.length) {
    blocks.push(...lines(area, `${W.listOnly} ${data.plan.listOnly.map((x) => `${x.label} ×${x.count} (${x.material ?? W.noMaterial})`).join(", ")}.`, 2.8, 0.3));
  }
  if (res.open.length) blocks.push(...lines(area, `${W.notClosed} ${res.open.map((o) => `${o.name ?? o.id} ×${o.count}`).join(", ")}.`, 2.8, 0.3));

  // rows carried to a new page get the header again
  const head = heading(area, data.title, W.cutList, W);
  const out: Item[][] = [];
  let page: Item[] = [];
  let y = 0;
  let first = true;
  const newPage = (repeatHeader: boolean) => {
    const hd = head(out.length === 0);
    page = [...hd.items];
    y = area.y + hd.h;
    out.push(page);
    first = true;
    if (repeatHeader) {
      page.push(...header.items(y));
      y += header.h;
    }
  };
  newPage(false);
  blocks.forEach((b, i) => {
    const isRow = i >= 1 && i <= parts.rows.length; // blocks[1..n] are the parts table
    if (!first && y + b.h > area.y + area.h) newPage(isRow && i > 1);
    page.push(...b.items(y));
    y += b.h + (b.gap ?? GAP);
    first = false;
  });
  return out;
}

// ---------------------------------------------------------------- labels

/** A sheet of labels: its paper, the label size, the first label's corner and the pitch between labels, in mm. */
export type LabelLayout = { paper: [number, number]; cols: number; rows: number; w: number; h: number; left: number; top: number; dx: number; dy: number };

/** The `layout` choices in hew-plugin.json, by value. Sizes are the common office label sheets'. */
export const LABEL_LAYOUTS: Record<string, LabelLayout> = {
  "a4-3x7": { paper: [210, 297], cols: 3, rows: 7, w: 63.5, h: 38.1, left: 7.21, top: 15.15, dx: 66.04, dy: 38.1 },
  "a4-3x8": { paper: [210, 297], cols: 3, rows: 8, w: 70, h: 37, left: 0, top: 4.5, dx: 70, dy: 37 },
  "a4-2x7": { paper: [210, 297], cols: 2, rows: 7, w: 99.1, h: 38.1, left: 4.65, top: 15.15, dx: 101.6, dy: 38.1 },
  "a4-2x4": { paper: [210, 297], cols: 2, rows: 4, w: 99.1, h: 67.7, left: 4.65, top: 13.1, dx: 101.6, dy: 67.7 },
  "letter-3x10": { paper: [215.9, 279.4], cols: 3, rows: 10, w: 66.675, h: 25.4, left: 4.7625, top: 12.7, dx: 69.85, dy: 25.4 },
};
export const DEFAULT_LAYOUT = "a4-3x7";
/** The manifest's `max` for `start`: the most labels any layout has on a sheet. */
export const MAX_START = Math.max(...Object.values(LABEL_LAYOUTS).map((l) => l.cols * l.rows));

/** One label to print: a piece of a part. */
type Piece = { part: Part; copy: number };

/** The layout an option names (the default one for anything else), and the first free label, 1-based, clamped to the sheet. */
export function labelSheet(options: PrintParams["options"]): { layout: LabelLayout; per: number; start: number } {
  const layoutKey = String(options.layout);
  const layout = Object.hasOwn(LABEL_LAYOUTS, layoutKey) ? LABEL_LAYOUTS[layoutKey] : LABEL_LAYOUTS[DEFAULT_LAYOUT];
  const per = layout.cols * layout.rows;
  const n = Number(options.start);
  const start = Number.isFinite(n) ? Math.min(per, Math.max(1, Math.round(n))) : 1;
  return { layout, per, start };
}

/** Line segments scaled into a box, joined where one ends where the next starts, as path items under Hew's limits. */
export function drawingPaths(d: Drawing, box: Box): Item[] {
  if (!d.segments.length || d.w <= 0 || d.h <= 0) return [];
  const k = Math.min(box.w / d.w, box.h / d.h);
  const ox = box.x + (box.w - d.w * k) / 2, oy = box.y + (box.h - d.h * k) / 2;
  const f = (v: number) => String(Math.round(v * 100) / 100);
  const paths: Item[] = [];
  let dd = "";
  let segs = 0;
  let last = "";
  const flush = () => {
    if (dd) paths.push({ kind: "path", d: dd, stroke: 0, width: 0.12 });
    dd = "";
    segs = 0;
    last = "";
  };
  for (const [x1, y1, x2, y2] of d.segments) {
    const a = `${f(ox + x1 * k)} ${f(oy + y1 * k)}`, b = `${f(ox + x2 * k)} ${f(oy + y2 * k)}`;
    const piece = a === last ? `L${b}` : `M${a}L${b}`;
    if (dd.length + piece.length + 30 > LIMITS.pathChars || segs + 1 > LIMITS.pathSegments - 10) flush();
    dd += a === last ? `L${b}` : `M${a}L${b}`;
    segs++;
    last = b;
  }
  flush();
  return paths;
}

function labelItems(piece: Piece, x: number, y: number, lay: LabelLayout, data: PrintData, L: Lengths, W: Words, opts: { outline: boolean; drawing: boolean }): Item[] {
  const items: Item[] = [];
  if (opts.outline) items.push({ kind: "rect", x: mm(x), y: mm(y), w: mm(lay.w), h: mm(lay.h), stroke: 0.6, width: 0.1 });
  const pad = Math.min(3, lay.h * 0.1, lay.w * 0.06);
  const ix = x + pad, iy = y + pad, ih = lay.h - 2 * pad;
  let iw = lay.w - 2 * pad;
  const p = piece.part;
  const drawing = opts.drawing ? data.drawings?.get(p.label) : undefined;
  if (drawing && lay.w >= 60) {
    const dw = Math.min(ih, iw * 0.3);
    items.push(...drawingPaths(drawing, { x: ix + iw - dw, y: iy, w: dw, h: ih }));
    iw -= dw + 2;
  }
  // five lines: label and copy, name, size, material, model; sized to the label's height
  const weights = [1.3, 1.1, 1, 0.9, 0.75];
  const base = Math.min(5, ih / (weights.reduce((s, w) => s + w, 0) * 1.28));
  let ty = iy;
  /** One line: shrunk to fit, down to `least` of its size (the size line all the way), then cut. */
  const line = (i: number, text: string, extra: Partial<Extract<Item, { kind: "text" }>> = {}, least = 0.75) => {
    const room = Math.max(1, base * weights[i]);
    ty += room * 1.05;
    const size = Math.max(1, room * least, sizeToFit(text, room, iw, !!extra.bold));
    const t = fit(text, size, iw, !!extra.bold);
    if (t) items.push({ kind: "text", x: mm(ix), y: mm(ty), size: mm(size), text: t, ...extra });
    ty += room * 0.23;
    return room;
  };
  const s0 = line(0, p.label, { bold: true });
  if (p.count > 1) items.push({ kind: "text", x: mm(ix + iw), y: mm(ty - s0 * 0.23), size: mm(s0 * 0.75), text: `${piece.copy}/${p.count}`, align: "right", gray: 0.3 });
  line(1, p.name, { bold: true });
  line(2, L.dims(p.size), {}, 0);
  line(3, [p.material ?? W.noMaterial, p.mirrored ? W.mirrored : ""].filter(Boolean).join(", "), { gray: 0.25 });
  line(4, data.title, { gray: 0.45 });
  return items;
}

/**
 * The label positions, in the sheet's order, that lie on the paper Hew prints
 * on. A job's pages share one paper: with Hew's drawing pages in it, an A4
 * sheet of labels can come out landscape, and the rows past the paper's edge
 * would be cut off. Those positions are skipped, never printed half.
 */
export function labelSlots(lay: LabelLayout, paper: PrintParams["paper"]): { x: number; y: number; n: number }[] {
  const out: { x: number; y: number; n: number }[] = [];
  for (let n = 0; n < lay.cols * lay.rows; n++) {
    const x = lay.left + (n % lay.cols) * lay.dx, y = lay.top + Math.floor(n / lay.cols) * lay.dy;
    if (x + lay.w <= paper.w + 0.5 && y + lay.h <= paper.h + 0.5) out.push({ x, y, n });
  }
  return out;
}

export function labelPages(data: PrintData, params: PrintParams, L: Lengths = MILLIMETRES): Item[][] {
  const W = words(params.locale);
  const { layout: lay, start } = labelSheet(params.options);
  const opts = { outline: params.options.outline === true, drawing: params.options.drawing !== false };
  const pieces: Piece[] = data.cutList.parts.flatMap((part) => Array.from({ length: part.count }, (_, i) => ({ part, copy: i + 1 })));
  const slots = labelSlots(lay, params.paper);
  if (!pieces.length || !slots.length) return [];
  // the first sheet from the first free label, the next ones from their first label
  // (none left on the paper: start on the next sheet rather than print a blank one)
  const fromStart = slots.filter((s) => s.n >= start - 1);
  const first = fromStart.length ? fromStart : slots;
  const out: Item[][] = [];
  let k = 0;
  while (k < pieces.length && out.length < LIMITS.pages) {
    const page: Item[] = [];
    for (const s of out.length === 0 ? first : slots) {
      if (k >= pieces.length) break;
      page.push(...labelItems(pieces[k++], s.x, s.y, lay, data, L, W, opts));
    }
    out.push(page);
  }
  return out;
}
