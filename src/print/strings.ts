// The words on the printed pages, in the language Hew sends with each page
// (`locale`: the first tag of the plugin's language chain, or Hew's own). The
// manifest's own texts are in locales/*.json; these go on paper.

export type Words = {
  diagrams: string;
  cutList: string;
  continued: string;
  sheet: string;
  bar: string;
  used: (pct: number) => string;
  /** "3 sheets", "1 bar". */
  count: (n: number, kind: "sheet" | "bar" | "part" | "row") => string;
  stock: string;
  kerf: string;
  trim: string;
  grain: string;
  guessed: string;
  tooBig: string;
  couldNotPlan: string;
  nothingToCut: string;
  listOnly: string;
  notClosed: string;
  columns: { part: string; qty: string; l: string; w: string; t: string; material: string; notes: string };
  glueUps: string;
  blank: string;
  boards: string;
  mirrored: string;
  alsoNamed: string;
  gluedUpIn: string;
  thickness: (part: string, material: string) => string;
  laminated: string;
  edgeGlued: string;
  mixed: string;
  noMaterial: string;
  madeWith: string;
};

const EN: Words = {
  diagrams: "Cutting diagrams",
  cutList: "Cut list",
  continued: "continued",
  sheet: "Sheet",
  bar: "Bar",
  used: (p) => `${p}% used`,
  count: (n, k) => `${n} ${k}${n === 1 ? "" : "s"}`,
  stock: "stock",
  kerf: "kerf",
  trim: "trim",
  grain: "parts follow the grain",
  guessed: "Stock guessed: check the sizes.",
  tooBig: "Too big for this stock:",
  couldNotPlan: "Couldn't plan this group:",
  nothingToCut: "Nothing to cut: every material is set to the parts list only.",
  listOnly: "Parts list only, no plan:",
  notClosed: "Not closed solids, not measured:",
  columns: { part: "Part", qty: "Qty", l: "L", w: "W", t: "T", material: "Material", notes: "Notes" },
  glueUps: "Glue-ups",
  blank: "Blank",
  boards: "Boards",
  mirrored: "mirrored",
  alsoNamed: "also named",
  gluedUpIn: "glued up in",
  thickness: (p, m) => `drawn ${p}, material ${m}`,
  laminated: "laminated",
  edgeGlued: "edge-glued",
  mixed: "mixed",
  noMaterial: "(no material)",
  madeWith: "TinyCutList",
};

const IT: Words = {
  diagrams: "Schemi di taglio",
  cutList: "Distinta di taglio",
  continued: "segue",
  sheet: "Pannello",
  bar: "Barra",
  used: (p) => `${p}% usato`,
  count: (n, k) =>
    `${n} ${({ sheet: ["pannello", "pannelli"], bar: ["barra", "barre"], part: ["pezzo", "pezzi"], row: ["riga", "righe"] } as const)[k][n === 1 ? 0 : 1]}`,
  stock: "grezzo",
  kerf: "lama",
  trim: "rifilo",
  grain: "i pezzi seguono la venatura",
  guessed: "Grezzo stimato: controlla le misure.",
  tooBig: "Troppo grandi per questo grezzo:",
  couldNotPlan: "Impossibile pianificare questo gruppo:",
  nothingToCut: "Niente da tagliare: ogni materiale è impostato solo in distinta.",
  listOnly: "Solo in distinta, senza schema:",
  notClosed: "Solidi non chiusi, non misurati:",
  columns: { part: "Pezzo", qty: "Q.tà", l: "L", w: "La", t: "S", material: "Materiale", notes: "Note" },
  glueUps: "Incollaggi",
  blank: "Grezzo",
  boards: "Tavole",
  mirrored: "speculare",
  alsoNamed: "anche",
  gluedUpIn: "incollato in",
  thickness: (p, m) => `disegnato ${p}, materiale ${m}`,
  laminated: "laminato",
  edgeGlued: "incollato di costa",
  mixed: "misto",
  noMaterial: "(nessun materiale)",
  madeWith: "TinyCutList",
};

const BY_LANGUAGE: Record<string, Words> = { en: EN, it: IT };

/** The words for a tag such as `it-IT`, by its first part; English when there are none. */
export function words(locale: string | undefined): Words {
  const lang = (locale ?? "en").toLowerCase().split(/[-_]/)[0];
  return Object.hasOwn(BY_LANGUAGE, lang) ? BY_LANGUAGE[lang] : EN;
}

export const LANGUAGES = Object.keys(BY_LANGUAGE);
