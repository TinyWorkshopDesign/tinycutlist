// A cut list as a Markdown table, for tools and tests. The plugin's own UI comes with M3.

import { thicknessNote, type CutList } from "./count.ts";
import { totals, type CutPlan } from "./nesting.ts";
import { NO_MATERIAL } from "./stock.ts";
import { MILLIMETRES, type Lengths } from "./units.ts";

/** Text in a table's cell: a "|" would end the cell, a line break the row. */
const cell = (text: string) => text.replace(/\s*[\r\n]+\s*/g, " ").replace(/\|/g, "\\|");

export function formatMarkdown(title: string, res: CutList, L: Lengths = MILLIMETRES): string {
  const u = L.unit ? ` (${L.unit})` : "";
  const out = [`# ${title}`, "", `| | Part | Qty | L${u} | W${u} | T${u} | Material | Notes |`, "|---|---|---:|---:|---:|---:|---|---|"];
  for (const p of res.parts) {
    const notes = [
      thicknessNote(p) ? `⚠ ${thicknessNote(p)}` : "",
      p.mirrored ? "mirrored" : "",
      p.otherNames.length ? `also named ${p.otherNames.join(", ")}` : "",
      p.glueUps.length ? `glued up in ${p.glueUps.join(", ")}` : "",
    ].filter(Boolean).join("; ");
    out.push(`| ${p.label} | ${cell(p.name)} | ${p.count} | ${L.bare(p.size[0])} | ${L.bare(p.size[1])} | ${L.bare(p.size[2])} | ${cell(p.material ?? "—")} | ${cell(notes)} |`);
  }
  if (res.glueUps.length) {
    out.push(
      "",
      "## Glue-ups",
      "",
      "Each glue-up is cut as separate boards, listed above. Pick which boards go together, and how, so the grain matches before gluing.",
      "",
      "| | Glue-up | Qty | Blank | Boards |",
      "|---|---|---:|---|---|",
    );
    for (const g of res.glueUps) out.push(`| ${g.label} | ${cell(g.name)} | ${g.count} | ${L.dims(g.size)} | ${g.kind}: ${g.boards.join(" + ")} |`);
  }
  if (res.open.length) out.push("", "Not closed solids, not measured: " + res.open.map((o) => `${o.name ?? o.id} (${o.kind}) ×${o.count}`).join(", "));
  if (res.lookAlike.length) out.push("", "Look alike but not linked (Hew's \"link them?\" suggestion): " + res.lookAlike.map((g) => g.join(" = ")).join(", "));
  return out.join("\n");
}

/** The cutting plans as a Markdown summary: stock used per material, no drawings. */
export function formatPlanMarkdown(plan: CutPlan, L: Lengths = MILLIMETRES): string {
  const out = ["## Cutting plans", "", "| Material | T or section | Stock | Used | Parts | Notes |", "|---|---|---|---:|---:|---|"];
  for (const g of plan.groups) {
    const t = totals(g);
    const what = g.kind === "sheet" ? L.show(g.thickness!) : L.dims(g.section!);
    const sizes = g.kind === "sheet" ? g.stock.sheets.map((s) => L.dims(s)).join(", ") : g.stock.bars.map(L.show).join(", ");
    const notes = [
      g.stock.guessed ? "stock guessed" : "",
      g.tooBig.length ? `too big: ${g.tooBig.map((x) => `${x.label} ×${x.count}`).join(", ")}` : "",
      g.error ? `error: ${g.error}` : "",
    ].filter(Boolean).join("; ");
    out.push(`| ${cell(g.material ?? NO_MATERIAL)} | ${what} | ${sizes} | ${t.stock} ${g.kind}${t.stock === 1 ? "" : "s"} | ${t.parts} | ${cell(notes)} |`);
  }
  if (plan.listOnly.length) out.push("", "Parts list only: " + plan.listOnly.map((x) => `${x.label} ×${x.count}`).join(", "));
  return out.join("\n");
}
