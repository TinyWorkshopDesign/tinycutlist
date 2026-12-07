// Lengths in the person's units: millimetres by default, Hew's Units setting inside Hew.

import { test } from "node:test";
import assert from "node:assert/strict";
import { MILLIMETRES, hewLengths, type HewUnits } from "../../src/cutlist/units.ts";

/** A stand-in for hew.units: millimetres or decimal inches, rounded to `precision` places. */
function fakeUnits(format: "mm" | "dec_in", precision: number | "exact"): HewUnits & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    state: () => ({ format, precision }),
    format(m, opts) {
      calls.push(opts);
      const p = opts?.precision ?? precision;
      const v = format === "mm" ? m * 1000 : m / 0.0254;
      const t = p === "exact" ? String(v) : v.toFixed(p as number);
      const tilde = !opts?.plain && Number(t) !== v ? "~" : "";
      return format === "mm" ? `${tilde}${t} mm` : `${tilde}${t}"`;
    },
    parse(text) {
      const m = /^~?\s*([\d.]+)\s*(mm|")?$/.exec(text.trim());
      if (!m) return null;
      const unit = m[2] ?? (format === "mm" ? "mm" : '"');
      return unit === "mm" ? Number(m[1]) / 1000 : Number(m[1]) * 0.0254;
    },
  };
}

test("millimetres: shown with the unit once, read back with or without it", () => {
  assert.equal(MILLIMETRES.show(18), "18 mm");
  assert.equal(MILLIMETRES.dims([850, 500, 18.04]), "850 × 500 × 18 mm");
  assert.equal(MILLIMETRES.bare(3.25), "3.3");
  assert.equal(MILLIMETRES.read("3,2"), 3.2);
  assert.equal(MILLIMETRES.read(" 2.5 cm "), 25);
  assert.equal(MILLIMETRES.read("1 m"), 1000);
  assert.equal(MILLIMETRES.read("three"), null);
  assert.equal(MILLIMETRES.read(""), null);
});

test("Hew's units: shown as Hew does, a kerf never coarser than Hew's default", () => {
  const u = fakeUnits("mm", 0);
  const L = hewLengths(u);
  assert.equal(L.show(18), "18 mm");
  assert.equal(L.show(3.2), "~3 mm", "the person's precision, as Hew shows it");
  assert.equal(L.fine(3.2), "3.2 mm", "at least Hew's default precision");
  assert.equal(L.unit, "mm");
  assert.equal(L.dims([850, 500, 18]), "850 × 500 × 18 mm");
  assert.equal(L.bare(850), "850");
  assert.equal(L.read("12"), 12, "a bare number is in the person's unit");
  assert.equal(L.read("nope"), null);
  assert.equal(hewLengths(u, { files: true }).show(3.2), "3.2 mm", "a file never rounds coarser than the default");
});

test("Hew's units in inches: each length carries its unit, typed inches come back in mm", () => {
  const L = hewLengths(fakeUnits("dec_in", 3));
  assert.equal(L.unit, null);
  assert.equal(L.dims([25.4, 50.8]), '1.000" × 2.000"');
  assert.equal(L.bare(25.4), '1.000"');
  assert.equal(L.read("0.75"), 19.05);
  assert.equal(L.read("18 mm"), 18);
});
