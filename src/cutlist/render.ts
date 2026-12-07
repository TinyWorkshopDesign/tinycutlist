// One cut list, in the format asked for: Markdown, CSV, JSON or the printable
// HTML page. Shared by the command line and the plugin inside Hew. The
// Markdown and the page write lengths in `lengths` (the person's units inside
// Hew); CSV and JSON stay in millimetres, for spreadsheets and scripts.

import type { CutList } from "./count.ts";
import { formatCsv } from "./csv.ts";
import { formatMarkdown, formatPlanMarkdown } from "./format.ts";
import { formatHtml } from "./html.ts";
import type { CutPlan } from "./nesting.ts";
import { MILLIMETRES, type Lengths } from "./units.ts";

export type Format = "md" | "csv" | "json" | "html";

export function render(format: Format, title: string, res: CutList, plan: CutPlan | null, sep?: string, decimal?: string, lengths: Lengths = MILLIMETRES): string {
  if (format === "csv") return formatCsv(res, { sep, decimal });
  if (format === "json") return JSON.stringify(plan ? { ...res, plan } : res, null, 2) + "\n";
  if (format === "html") return formatHtml(title, res, plan!, lengths);
  return formatMarkdown(title, res, lengths) + (plan ? "\n\n" + formatPlanMarkdown(plan, lengths) : "") + "\n";
}
