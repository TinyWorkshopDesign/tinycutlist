// The CSV export and the command line's argument handling: no Hew needed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ReplayHost, type Recording } from "../../src/host/replay.ts";
import { countParts } from "../../src/cutlist/count.ts";
import { formatCsv } from "../../src/cutlist/csv.ts";
import { formatHtml } from "../../src/cutlist/html.ts";
import { clipboardText, exportName } from "../../src/window-commands.ts";

const replay = async (id: string) => {
  const rec: Recording = JSON.parse(readFileSync(new URL(`../fixtures/${id}.json`, import.meta.url), "utf8"));
  return countParts(new ReplayHost(rec));
};
const lines = (csv: string) => csv.trimEnd().split("\r\n");

test("CSV: a header and one row per part, glue-ups named", async () => {
  const res = await replay("S2");
  const rows = lines(formatCsv(res));
  assert.equal(rows[0], "Label,Part,Quantity,Length (mm),Width (mm),Thickness (mm),Material,Mirrored,Glue-ups,Other names,Warnings");
  assert.equal(rows.length, 1 + res.parts.length);
  const a = rows.find((r) => r.includes("Lamination A"))!;
  assert.match(a, /,4,700,50,25,Oak,,G1 Leg \([A-Z] \+ [A-Z]\),,$/);
});

test("CSV and HTML: a thickness mismatch is a warning on its part", async () => {
  const res = await replay("S2");
  res.parts[0].thicknessMismatch = { part: 19, material: 18 };
  const row = lines(formatCsv(res))[1];
  assert.ok(row.endsWith(`,"19 mm thick, but ${res.parts[0].material} is 18 mm"`), row); // quoted: it holds a comma
  const html = formatHtml("S2", res, { groups: [], listOnly: [] });
  assert.match(html, /<p class="warn">The thickness doesn't match the material for <b>A<\/b>/);
  assert.match(html, /<span class="warn">19 mm thick, but/);
});

test("CSV for Italian spreadsheets: semicolons and decimal commas", async () => {
  const res = await replay("S2");
  res.parts[0].size = [700.5, 50, 25];
  const row = lines(formatCsv(res, { sep: ";", decimal: "," }))[1];
  assert.match(row, /;700,5;50;25;/);
});

test("CSV quotes fields that hold the separator or quotes", async () => {
  const res = await replay("S6");
  res.parts[0].name = 'Shelf, "top"';
  const row = lines(formatCsv(res))[1];
  assert.ok(row.includes('"Shelf, ""top"""'), row);
});

test("CSV refuses the same character as separator and decimal mark", async () => {
  assert.throws(() => formatCsv({ parts: [], glueUps: [], open: [], lookAlike: [] }, { sep: ",", decimal: "," }));
});

const cli = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...process.env, HEW_CLI: "/nonexistent/hew-cli" } });

test("command line: help, and usage errors before Hew starts", () => {
  const help = run("--help");
  assert.equal(help.status, 0);
  assert.match(help.stdout, /tinycutlist <model.hew \| model.skp>/);
  assert.equal(run().status, 2, "no model");
  assert.equal(run("a.skp", "b.skp").status, 2, "two models");
  assert.equal(run("--live", "a.skp").status, 2, "--live with a file");
  assert.equal(run("a.skp", "--document", "doc_1").status, 2, "--document without --live");
  assert.equal(run("a.skp", "--format", "xml").status, 2, "unknown format");
  assert.equal(run("a.skp", "--bogus").status, 2, "unknown option");
  const missing = run("/nonexistent/model.skp");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no such file/);
});

test("Clipboard: the CSV's columns, tab-separated, decimal mark as asked", async () => {
  const res = await replay("S2");
  res.parts[0].size = [700.5, 50, 25];
  const rows = lines(clipboardText(res, ","));
  assert.equal(rows[0], "Label\tPart\tQuantity\tLength (mm)\tWidth (mm)\tThickness (mm)\tMaterial\tMirrored\tGlue-ups\tOther names\tWarnings");
  assert.equal(rows.length, 1 + res.parts.length);
  assert.match(rows[1], /\t700,5\t50\t25\t/);
});

test("export names keep accented letters and other alphabets, and lose what a file name can't have", () => {
  assert.equal(exportName("Libreria è già.hew", "csv"), "Libreria_è_già.csv");
  assert.equal(exportName("Libreria e\u0300.skp", "md"), "Libreria_è.md", "one form of è, however the title spells it");
  assert.equal(exportName("Книжный шкаф 2", "json"), "Книжный_шкаф_2.json");
  assert.equal(exportName('a/b\\c:d*e?"f<g>|h', "csv"), "a_b_c_d_e_f_g_h.csv");
  assert.equal(exportName("", "csv"), "cutlist.csv");
});
