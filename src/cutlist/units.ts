// Lengths as the person reads and types them. TinyCutList works in
// millimetres throughout; only what it shows and what it reads back changes.
// On the command line and in a browser that's millimetres. Inside Hew it's
// Hew's own Units setting, through `hew.units`, which is the same object in
// the plugin's background and in its window's page.

/** `hew.units`, as much of it as TinyCutList uses. Hew speaks meters. */
export type HewUnits = {
  format(meters: number, opts?: { precision?: number | "exact"; plain?: boolean }): string;
  parse(text: string): number | null;
  state(): { format: string; precision: number | "exact" };
  onChange?(fn: () => void): () => void;
};

export type Lengths = {
  /** A length to read, as Hew shows it: "18 mm", "~3/4"". */
  show(mm: number): string;
  /** A length that mustn't lose its tenths (a kerf, a field): never coarser than Hew's default precision. */
  fine(mm: number): string;
  /** Several lengths, "850 × 500 × 18 mm" when they share a metric unit. */
  dims(mm: number[]): string;
  /** The person's metric unit, for a column header, or null for feet and inches (each value carries its own). */
  unit: string | null;
  /** A length for a column whose header names the unit: "850" with millimetres, "33 7/16"" with inches. */
  bare(mm: number): string;
  /** A typed length, in mm, or null when it isn't one. A bare number is in the person's unit. */
  read(text: string): number | null;
};

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

/** Joins lengths, writing a metric unit once, at the end. */
function joined(parts: string[], unit: string | null): string {
  if (!unit) return parts.join(" × ");
  const tail = new RegExp(`\\s*${unit}$`);
  return parts.map((p, i) => (i < parts.length - 1 ? p.replace(tail, "") : p)).join(" × ");
}

/** Millimetres: the command line, `tinycutlist serve`, and the CSV and JSON exports. */
export const MILLIMETRES: Lengths = {
  show: (v) => `${r1(v)} mm`,
  fine: (v) => `${r1(v)} mm`,
  dims: (s) => `${s.map(r1).join(" × ")} mm`,
  unit: "mm",
  bare: (v) => String(r1(v)),
  read(text) {
    const m = /^\s*(?:~\s*)?(\d+(?:[.,]\d*)?|[.,]\d+)\s*(mm|cm|m)?\s*$/i.exec(text);
    if (!m) return null;
    const n = Number(m[1].replace(",", "."));
    return r2(n * ({ mm: 1, cm: 10, m: 1000 } as Record<string, number>)[(m[2] ?? "mm").toLowerCase()]);
  },
};

/** The least precision `fine` gives, by Hew's format: Hew's own default rounding. */
const LEAST: Record<string, number> = { m: 3, cm: 2, mm: 1, dec_in: 3, frac_in: 16, arch: 16 };
const METRIC: Record<string, string> = { m: "m", cm: "cm", mm: "mm" };

/**
 * Lengths in the person's units. `files`: for an exported page, every length
 * at least as fine as Hew's default, so a printed cut list doesn't round a
 * board to the nearest centimetre.
 */
export function hewLengths(u: HewUnits, opts: { files?: boolean } = {}): Lengths {
  const finePrecision = () => {
    const st = u.state();
    const least = LEAST[st.format];
    if (st.precision === "exact" || least === undefined) return st.precision;
    return typeof st.precision === "number" ? Math.max(st.precision, least) : least;
  };
  const unit = () => METRIC[u.state().format] ?? null;
  const fine = (v: number) => u.format(v / 1000, { precision: finePrecision() });
  const show = opts.files ? fine : (v: number) => u.format(v / 1000);
  const lengths: Lengths = {
    show,
    fine,
    dims: (s) => joined(s.map(show), unit()),
    get unit() {
      return unit();
    },
    bare(v) {
      const k = unit();
      return k ? show(v).replace(new RegExp(`\\s*${k}$`), "") : show(v);
    },
    read(text) {
      const m = u.parse(text);
      return typeof m === "number" && Number.isFinite(m) ? r2(m * 1000) : null;
    },
  };
  return lengths;
}
