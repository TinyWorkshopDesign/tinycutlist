// Draws TinyCutList's print pages for a model as one HTML file of SVG pages,
// without Hew's Print dialog: a quick look while changing src/print/. Hew's
// own preview is the reference (fonts, the title block, clipping).
//
//   node tools/print-preview.ts model.skp [-o pages.html] [--set labels]
//        [--paper 210x297] [--start 5] [--layout a4-3x7] [--outline] [--locale it]

import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { countParts } from "../src/cutlist/count.ts";
import { planCuts } from "../src/cutlist/nesting.ts";
import { HewCliHost } from "../src/host/hew-cli.ts";
import { documentTitle, partDrawing } from "../src/print/data.ts";
import { checkPage, type Item, type PrintParams } from "../src/print/items.ts";
import { pages, type Drawing, type PageSet } from "../src/print/pages.ts";
import { loadSolver } from "../src/solver.ts";
import { globalStockPath, loadStock } from "../src/stock-file.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string", short: "o", default: "print-preview.html" },
    set: { type: "string", multiple: true },
    paper: { type: "string", default: "210x297" },
    start: { type: "string", default: "1" },
    layout: { type: "string", default: "a4-3x7" },
    outline: { type: "boolean", default: false },
    "no-drawing": { type: "boolean", default: false },
    locale: { type: "string", default: "en" },
  },
});
if (!positionals[0]) {
  console.error("usage: node tools/print-preview.ts model.skp [-o pages.html] [--set diagrams|list|labels]");
  process.exit(2);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const grey = (g: number | undefined) => `rgb(${Array(3).fill(Math.round((g ?? 0) * 255)).join(",")})`;

function svg(items: Item[], w: number, h: number): string {
  const out = items.map((it) => {
    switch (it.kind) {
      case "line":
        return `<line x1="${it.x1}" y1="${it.y1}" x2="${it.x2}" y2="${it.y2}" stroke="${grey(it.gray)}" stroke-width="${it.width}"${it.dash ? ` stroke-dasharray="${esc(it.dash.join(" "))}"` : ""}/>`;
      case "rect":
      case "path": {
        const paint: { fill?: number; stroke?: number } = it.fill === undefined && it.stroke === undefined ? { stroke: 0 } : it;
        const attrs = `fill="${paint.fill === undefined ? "none" : grey(paint.fill)}" stroke="${paint.stroke === undefined ? "none" : grey(paint.stroke)}" stroke-width="${it.width ?? 0.2}"`;
        return it.kind === "rect" ? `<rect x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" ${attrs}/>` : `<path d="${esc(it.d)}" ${attrs}/>`;
      }
      case "text": {
        const anchor = { left: "start", center: "middle", right: "end" }[it.align ?? "left"];
        const rot = it.rotate ? ` transform="rotate(${it.rotate} ${it.x} ${it.y})"` : "";
        return `<text x="${it.x}" y="${it.y}" font-size="${it.size}" text-anchor="${anchor}" fill="${grey(it.gray)}"${it.bold ? ' font-weight="bold"' : ""}${rot}>${esc(it.text)}</text>`;
      }
      case "image":
        return `<image x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" href="data:image/png;base64,${esc(it.png)}"/>`;
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}" style="background:#fff;font-family:Helvetica,Arial,sans-serif">${out.join("")}</svg>`;
}

const [pw, ph] = values.paper.split("x").map(Number);
const host = await HewCliHost.start();
try {
  await host.open(positionals[0]);
  const title = await documentTitle(host);
  const cutList = await countParts(host, {});
  const plan = await planCuts(cutList, loadStock([globalStockPath()]), await loadSolver());
  const drawings = new Map<string, Drawing>();
  if (!values["no-drawing"]) for (const p of cutList.parts) {
    const d = await partDrawing(host, p);
    if (d) drawings.set(p.label, d);
  }
  const sets = (values.set ?? ["diagrams", "list", "labels"]) as PageSet[];
  const body: string[] = [];
  for (const set of sets) {
    const paperArea = set === "labels";
    const area = paperArea ? { x: 0, y: 0, w: pw, h: ph } : { x: 10, y: 10, w: pw - 20, h: ph - 45 };
    const params: PrintParams = {
      paper: { w: pw, h: ph },
      area,
      options: set === "labels" ? { start: Number(values.start), layout: values.layout, drawing: !values["no-drawing"], outline: values.outline } : {},
      locale: values.locale,
    };
    const all = pages(set, { title, cutList, plan, drawings }, params);
    all.forEach((items, i) => {
      const problems = checkPage(items);
      if (problems.length) console.error(`${set} page ${i}: ${problems.join("; ")}`);
      // Hew's drawing area, as a guide: the title block goes under it
      const guide: Item[] = paperArea ? [] : [{ kind: "rect", ...area, stroke: 0.85, width: 0.1 }];
      body.push(`<h3>${esc(set)} ${i + 1}/${all.length} · ${items.length} items</h3>${svg([...guide, ...items], pw, ph)}`);
    });
    console.log(`${set}: ${all.length} pages`);
  }
  writeFileSync(values.out, `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><body style="background:#ccc;font:13px sans-serif">${body.join("\n")}</body>`);
  console.log(`→ ${values.out}`);
} finally {
  host.close();
  process.exit(0);
}
