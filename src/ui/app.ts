// TinyCutList's window: the parts list, the stock, the cutting plans and the
// exports, for the model at hand. Plain DOM, no framework; everything it
// knows comes through a Bridge (src/ui/protocol.ts).

import type { CutList, Part } from "../cutlist/count.ts";
import type { CutGroup, CutPlan } from "../cutlist/nesting.ts";
import { PRESETS } from "../cutlist/presets.ts";
import { BLADE, NO_MATERIAL, bladeEntry, bladeOf, guessEntry, keyOf, resolve, thicknessKey, type Stock, type StockEntry, type ThicknessSheets } from "../cutlist/stock.ts";
import { barSvg, sheetSvg } from "../cutlist/svg.ts";
import { MILLIMETRES, hewLengths, type Lengths } from "../cutlist/units.ts";
import { KOFI_CSS, kofiButtonHtml } from "../support.ts";
import { splitSheets, updateThicknesses } from "./sheet-card.ts";
import { httpBridge } from "./bridge-http.ts";
import { hewBridge, pageHew } from "./bridge-hew.ts";
import type { Bridge, ExportFormat, Info, Summary } from "./protocol.ts";

type Tab = "parts" | "stock" | "plans" | "export";

// inside Hew the page talks to the plugin's background; in a browser, to `tinycutlist serve`
const inHew = pageHew();
const bridge: Bridge = inHew ? hewBridge(inHew) : httpBridge;
/** Lengths as the person reads and types them: Hew's Units setting inside Hew, millimetres in a browser. */
const L: Lengths = inHew?.units ? hewLengths(inHew.units) : MILLIMETRES;
const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T | null;
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/**
 * A length field. It shows the length in the person's units, never coarser
 * than Hew's default precision, and keeps the exact value in `data-mm`, so a
 * field nobody touched reads back exactly what it was given.
 */
const lenInput = (attrs: string, v: number, label: string) => {
  const n = typeof v === "number" && Number.isFinite(v) ? v : 0;
  return `<input type="text" inputmode="decimal" class="len" ${attrs} data-mm="${esc(n)}" value="${esc(L.fine(n))}" aria-label="${esc(label)}" spellcheck="false">`;
};

/** " (mm)" after a column's name when every value is in that unit; nothing for feet and inches, which carry their own. */
const unitNote = () => (L.unit ? ` <span class="muted">(${L.unit})</span>` : "");

/** A length field's value in mm, or null when what's typed isn't a length. */
function readLen(input: HTMLInputElement | null): number | null {
  if (!input) return null;
  if (input.value === input.defaultValue && input.dataset.mm) return Number(input.dataset.mm);
  return L.read(input.value);
}
const plural = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;

const state = {
  info: null as Info | null,
  cutList: null as CutList | null,
  plan: null as CutPlan | null,
  summary: null as Summary | null,
  seconds: 0,
  stock: {} as Stock,
  /** The model keeps its own stock, and the window's changes go to it. */
  inModel: false,
  /** The entries the model keeps itself (with inModel); the others come from the global stock. */
  modelKeys: [] as string[],
  /** Edits not saved yet, by material. */
  drafts: {} as Stock,
  tab: (sessionTab() ?? "parts") as Tab,
  filter: "",
  highlight: null as string | null,
  busy: false,
};

function sessionTab(): Tab | null {
  try {
    const t = sessionStorage.getItem("tcl-tab");
    return t === "parts" || t === "stock" || t === "plans" || t === "export" ? t : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- status

let statusTimer = 0;
function status(text: string, error = false) {
  const el = $("#status")!;
  el.textContent = text;
  el.className = `status on${error ? " err" : ""}`;
  clearTimeout(statusTimer);
  statusTimer = window.setTimeout(() => (el.className = "status"), error ? 6000 : 2500);
}

async function run<T>(what: string, f: () => Promise<T>): Promise<T | undefined> {
  try {
    return await f();
  } catch (e: any) {
    status(`${what}: ${e?.message ?? e}`, true);
    return undefined;
  }
}

// ---------------------------------------------------------------- loading

/** Counts the loads, so an answer about a document replaced meanwhile is dropped. */
let loads = 0;

async function load(refresh: boolean) {
  const mine = ++loads;
  state.busy = true;
  renderHeader();
  // the document open in Hew may be another one, or have a new name
  const info = state.info?.live ? await run("Couldn't reach TinyCutList", () => bridge.call("info", {})) : null;
  if (mine !== loads) return;
  if (info) {
    state.info = info;
    document.title = `${info.title} — TinyCutList`;
    renderHeader();
  }
  const r = await run("Couldn't read the model", () => bridge.call("cut_list", { refresh }));
  // reading the model again also reads its stock again: an Undo in Hew may have changed it
  if (refresh) {
    const st = await run("Couldn't read the stock", () => bridge.call("get_stock", {}));
    if (mine !== loads) return;
    if (st) {
      state.stock = st.stock;
      state.inModel = st.inModel;
      state.modelKeys = st.modelKeys ?? [];
    }
  }
  if (mine !== loads) return;
  state.busy = false;
  if (r) {
    state.cutList = r.cutList;
    state.plan = r.plan;
    state.summary = r.summary;
    state.seconds = r.seconds;
  }
  render();
}

/** Hew put another document in this window: nothing on screen is about it, unsaved stock edits included. */
async function documentReplaced() {
  loads++; // an answer on its way is about the old one
  Object.assign(state, { cutList: null, plan: null, summary: null, seconds: 0, drafts: {}, filter: "", highlight: null, busy: true });
  render();
  await load(true);
}

async function boot() {
  const info = await run("Couldn't reach TinyCutList", () => bridge.call("info", {}));
  if (!info) {
    $("#app")!.innerHTML = `<div class="busy">TinyCutList isn't answering. Is <code>tinycutlist serve</code> still running?</div>`;
    return;
  }
  state.info = info;
  // a change to Hew's Units setting redraws the window in the new units, unsaved edits included
  inHew?.units?.onChange?.(() => render());
  document.title = `${info.title} — TinyCutList`;
  const st = await run("Couldn't read the stock", () => bridge.call("get_stock", {}));
  state.stock = st?.stock ?? {};
  state.inModel = !!st?.inModel;
  state.modelKeys = st?.modelKeys ?? [];
  $("#app")!.innerHTML = `
    <header id="header"></header>
    <main id="main"></main>
    <footer class="support"><span>TinyCutList is free and open source.</span>${kofiButtonHtml()}</footer>`;
  const style = document.createElement("style");
  style.textContent = KOFI_CSS;
  document.head.append(style);
  wire();
  render();
  // Hew says it more than once for one document (replaced, then opened): load it once
  let soon = 0;
  inHew?.background.on("document_replaced", () => {
    clearTimeout(soon);
    soon = window.setTimeout(documentReplaced, 150);
  });
  await load(false);
}

// ---------------------------------------------------------------- rendering

function render() {
  // wider length columns when lengths carry feet and inches
  document.documentElement.dataset.len = L.unit ? "metric" : "imperial";
  renderHeader();
  renderMain();
}

function renderHeader() {
  const h = $("#header");
  if (!h || !state.info) return;
  const s = state.summary;
  const chips = s
    ? [
        `<span class="chip"><b>${s.parts}</b> parts in ${s.rows} rows</span>`,
        s.sheets ? `<span class="chip"><b>${s.sheets}</b> ${s.sheets === 1 ? "sheet" : "sheets"}</span>` : "",
        s.bars ? `<span class="chip"><b>${s.bars}</b> ${s.bars === 1 ? "bar" : "bars"}</span>` : "",
        s.glueUps ? `<span class="chip"><b>${s.glueUps}</b> ${s.glueUps === 1 ? "glue-up" : "glue-ups"}</span>` : "",
        s.guessed ? `<button class="chip warn" data-go="stock">Stock guessed for ${plural(s.guessed, "group", "groups")}: check it</button>` : "",
        s.open ? `<button class="chip warn" data-go="parts-open">${plural(s.open, "object", "objects")} not closed</button>` : "",
      ].join("")
    : "";
  const tabs: [Tab, string][] = [["parts", "Parts"], ["stock", "Stock"], ["plans", "Cutting plans"], ["export", "Export"]];
  h.innerHTML = `
    <div class="head">
      <h1 title="${esc(state.info.title)}">${esc(state.info.title)}</h1>
      <span class="src">${state.info.live ? "open in Hew" : "file"}${state.summary ? ` · ${state.seconds.toFixed(1)} s` : ""}</span>
      <span class="spacer"></span>
      <button class="btn" data-action="refresh" ${state.busy ? "disabled" : ""} title="Read the model again">${state.busy ? "Reading…" : "Refresh"}</button>
    </div>
    <div class="chips">${chips}</div>
    <nav role="tablist">${tabs.map(([id, label]) => `<button role="tab" data-tab="${id}" aria-selected="${state.tab === id}">${label}</button>`).join("")}</nav>`;
}

function renderMain() {
  const m = $("#main");
  if (!m) return;
  if (!state.cutList || !state.plan) {
    m.innerHTML = `<div class="busy">${state.busy ? "Reading the model…" : "Nothing to show yet."}</div>`;
    return;
  }
  if (state.tab === "parts") m.innerHTML = partsView(state.cutList);
  else if (state.tab === "stock") m.innerHTML = stockView(state.cutList, state.plan);
  else if (state.tab === "plans") m.innerHTML = plansView(state.plan);
  else m.innerHTML = exportView();
  if (state.tab === "parts") {
    const input = $<HTMLInputElement>("#filter");
    if (input && document.activeElement !== input && state.filter) input.value = state.filter;
  }
}

// ---------------------------------------------------------------- parts

function partsView(cl: CutList): string {
  const q = state.filter.trim().toLowerCase();
  const match = (p: Part) =>
    !q || [p.label, p.name, ...p.otherNames, p.material ?? NO_MATERIAL].some((s) => s.toLowerCase().includes(q));
  const shown = cl.parts.filter(match);
  const groups = new Map<string, Part[]>();
  for (const p of shown) {
    const k = `${keyOf(p.material)}\u0000${p.size[2]}`;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  const canShow = !!state.info?.canShow;
  const sections = [...groups.entries()].map(([k, parts]) => {
    const [mat, t] = k.split("\u0000");
    const count = parts.reduce((s, p) => s + p.count, 0);
    const rows = parts.map((p) => {
      const notes = [
        p.mirrored ? `<span class="badge">mirrored</span>` : "",
        p.grain ? `<span class="badge">grain</span>` : "",
        ...p.glueUps.map((g) => `<span class="badge">glue-up ${esc(g)}</span>`),
        p.thicknessMismatch ? `<span class="badge warn">drawn ${esc(L.show(p.thicknessMismatch.part))}, material ${esc(L.show(p.thicknessMismatch.material))}</span>` : "",
      ].join("");
      return `<tr class="part${state.highlight === p.label ? " hl" : ""}" data-part="${esc(p.label)}">
        <td class="lab">${esc(p.label)}</td>
        <td>${esc(p.name)}${p.otherNames.length ? `<div class="other">also named ${p.otherNames.map(esc).join(", ")}</div>` : ""}<div class="narrow-only">${notes}</div></td>
        <td class="num">${p.count}</td>
        ${p.size.map((v) => `<td class="num wide-only">${esc(L.bare(v))}</td>`).join("")}
        <td class="num narrow-only">${esc(L.dims(p.size))}</td>
        <td class="wide-only">${notes}</td>
        <td class="num">${canShow ? `<button class="btn small" data-show="${esc(p.label)}" title="Select it in Hew">Show</button>` : ""}</td>
      </tr>`;
    });
    return `<section class="group"><h3>${esc(mat)} <span class="muted">${esc(L.show(Number(t)))} · ${plural(count, "part", "parts")}</span></h3>
      <div class="table-wrap"><table class="parts">
        <colgroup><col class="c-lab"><col><col class="c-qty"><col class="c-dim"><col class="c-dim"><col class="c-dim"><col class="c-size"><col class="c-notes"><col class="c-show"></colgroup>
        <thead><tr><th></th><th>Part</th><th class="num">Qty</th><th class="num wide-only">L${unitNote()}</th><th class="num wide-only">W${unitNote()}</th><th class="num wide-only">T${unitNote()}</th><th class="num narrow-only">L × W × T</th><th class="wide-only">Notes</th><th></th></tr></thead>
        <tbody>${rows.join("")}</tbody></table></div></section>`;
  });
  const glue = cl.glueUps.length
    ? `<section class="group"><h3>Glue-ups <span class="muted">boards glued into one blank: choose how their grain matches before gluing</span></h3>
        <div class="table-wrap"><table><thead><tr><th></th><th>Glue-up</th><th class="num">Qty</th><th>Blank</th><th>Boards</th></tr></thead><tbody>
        ${cl.glueUps.map((g) => `<tr><td class="lab">${esc(g.label)}</td><td>${esc(g.name)}</td><td class="num">${g.count}</td><td>${esc(L.dims(g.size))}</td><td>${esc(g.kind)}: ${g.boards.map(esc).join(" + ")}</td></tr>`).join("")}
        </tbody></table></div></section>`
    : "";
  const look = cl.lookAlike.length
    ? `<div class="note">Look alike but not linked: ${cl.lookAlike.map((g) => g.map(esc).join(" = ")).join(", ")}. In Hew, Object ▸ Link identical copies would count them as one part.</div>`
    : "";
  const open = cl.open.length
    ? `<details class="note warn" id="parts-open"><summary>${plural(cl.open.length, "object isn't", "objects aren't")} a closed solid, so ${cl.open.length === 1 ? "it isn't" : "they aren't"} measured</summary>
        <p>${cl.open.map((o) => `${esc(o.name ?? o.id)}${o.count > 1 ? ` ×${o.count}` : ""}`).join(", ")}</p>
        <p class="muted">Hew's Model Health shows what's open. Downloaded hardware is often open and can be left as it is.</p></details>`
    : "";
  return `
    <div class="toolbar">
      <input id="filter" type="search" placeholder="Filter by name, label or material" value="${esc(state.filter)}" aria-label="Filter parts">
      <span class="muted">${q ? `${shown.length} of ` : ""}${plural(cl.parts.length, "row", "rows")}</span>
    </div>
    ${sections.join("") || `<div class="note">No part matches “${esc(state.filter)}”.</div>`}
    ${glue}${look}${open}`;
}

// ---------------------------------------------------------------- stock

type MaterialRow = { key: string; name: string | null; type: Part["materialType"]; parts: number; thicknesses: number[] };

function materialsOf(cl: CutList): MaterialRow[] {
  const m = new Map<string, MaterialRow>();
  for (const p of cl.parts) {
    const k = keyOf(p.material);
    const row = m.get(k) ?? { key: k, name: p.material, type: p.materialType, parts: 0, thicknesses: [] };
    row.parts += p.count;
    if (!row.thicknesses.includes(p.size[2])) row.thicknesses.push(p.size[2]);
    m.set(k, row);
  }
  return [...m.values()].sort((a, b) => b.parts - a.parts);
}

/**
 * A card's kerf. With the blade kept the same for every material, a card
 * that follows it shows the blade's kerf and a link to give its own; a card
 * with its own shows the field, marked, and a link back to the blade's.
 */
function kerfField(blade: ReturnType<typeof bladeOf>, own: number | undefined, kerf: number): string {
  const input = lenInput(`data-f="kerf"`, kerf, "Kerf");
  if (!blade?.sync) return `<label>Kerf</label>${input}`;
  if (own === undefined)
    return `<label>Kerf</label><span class="follows" title="The blade's kerf, the same for every material">${esc(L.fine(blade.kerf))} <span class="muted">blade</span></span><button class="link" data-act="own-kerf" title="Give this material a kerf of its own">change</button>`;
  return `<label>Kerf</label>${input}<button class="link" data-act="blade-kerf" title="Go back to the blade's ${esc(L.fine(blade.kerf))}">use the blade's</button>`;
}

/** Where the stock is saved: the global stock, or the model's own (inside Hew). */
function stockWhereView(): string {
  const where = `<code>${esc(state.info?.stockWhere ?? "")}</code>`;
  const text = state.inModel && !state.info?.modelStock
    ? `This model keeps its own stock, saved in it by TinyCutList in Hew: its entries are marked “in the model” and can't be changed here, only in Hew (or with <code>serve --live</code>). The others are saved to ${where}.`
    : state.inModel
    ? `Sheets and bars each material is cut from, saved in this model: they go with it, and Undo in Hew takes a change back. A material the model doesn't list uses the stock in ${where}.`
    : `Sheets and bars each material is cut from. Saved to ${where}, so the next model with the same material starts from it.`;
  const toggle = state.info?.modelStock
    ? `<label class="check"><input type="checkbox" data-model-stock ${state.inModel ? "checked" : ""}><span>Keep this model's stock in the model</span></label>`
    : "";
  return `<div class="note">${text}${toggle ? `<div>${toggle}</div>` : ""}</div>`;
}

async function keepInModel(on: boolean) {
  const r = await run(on ? "Couldn't save the stock in the model" : "Couldn't take the stock out of the model", () => bridge.call("keep_in_model", { on }));
  if (!r) return renderMain();
  state.stock = r.stock;
  state.inModel = r.inModel;
  state.modelKeys = r.modelKeys ?? [];
  status(on ? "The model keeps its own stock: changes are saved in it" : `The model's stock is removed: it uses the stock in ${state.info?.stockWhere ?? "TinyCutList"} again (Undo in Hew brings it back)`);
  await load(false);
}

/** The blade, above the cards: its kerf, and whether every material keeps it. */
function bladeView(cl: CutList): string {
  const blade = bladeOf(state.stock);
  const kerf = blade?.kerf ?? 3.2;
  const own = blade?.sync ? materialsOf(cl).filter((m) => Object.hasOwn(state.stock, m.key) && state.stock[m.key]?.kind !== "list" && state.stock[m.key]?.kerf !== undefined).length : 0;
  return `<div class="card blade">
    <div class="row"><label for="blade-kerf">Blade kerf</label>${lenInput(`id="blade-kerf" data-blade="kerf"`, kerf, "Blade kerf")}
      <label class="check"><input type="checkbox" data-blade="sync" ${blade?.sync ? "checked" : ""}><span>Same kerf for every material</span></label></div>
    <div class="muted">${blade?.sync
      ? own ? `${plural(own, "material in this model has", "materials in this model have")} a kerf of ${own === 1 ? "its" : "their"} own.` : "Every material is cut with this blade. A material can still have its own: “change” on its card."
      : "The kerf a material starts from. Tick the box to keep one kerf for every material."}</div>
  </div>`;
}

async function saveBlade() {
  const kerf = readLen($<HTMLInputElement>('[data-blade="kerf"]'));
  const sync = !!$<HTMLInputElement>('[data-blade="sync"]')?.checked;
  if (kerf === null || !(kerf >= 0 && kerf < 20)) return status(`The kerf is the blade's width: 0 to ${L.show(20)}`, true);
  const was = bladeOf(state.stock);
  const changes: Record<string, StockEntry | null> = { [BLADE]: bladeEntry({ kerf, sync }) };
  // ticking the box makes every material follow the blade; a kerf set afterwards still wins
  if (sync && !was?.sync) {
    for (const [k, e] of Object.entries(state.stock)) {
      if (k === BLADE || e.kerf === undefined) continue;
      const { kerf: _, ...rest } = e;
      changes[k] = rest;
    }
    for (const k of Object.keys(state.drafts)) delete state.drafts[k].kerf;
  }
  const r = await run("Couldn't save the blade", () => bridge.call("set_stock", { stock: changes }));
  if (!r) return;
  state.stock = r.stock;
  state.inModel = r.inModel;
  state.modelKeys = r.modelKeys ?? [];
  status(sync ? `Every material is cut with a ${L.fine(kerf)} kerf` : `Each material keeps its own kerf; new ones start from ${L.fine(kerf)}`);
  await load(false);
}

function stockView(cl: CutList, plan: CutPlan): string {
  const shown = { ...state.stock, ...state.drafts };
  const blade = bladeOf(state.stock);
  const cards = materialsOf(cl).map((mat) => {
    const r = resolve(shown, mat.name, mat.type);
    const own = Object.hasOwn(state.stock, mat.key) ? state.stock[mat.key] : undefined;
    // with the model keeping its stock: its own entries, and the global ones it falls back to
    const inModel = state.inModel && state.modelKeys.includes(mat.key);
    const fromGlobal = state.inModel && !!own && !inModel;
    const draft = Object.hasOwn(state.drafts, mat.key);
    const guessed = !draft && resolve(state.stock, mat.name, mat.type).guessed;
    const entry = (Object.hasOwn(shown, mat.key) ? shown[mat.key] : undefined) ?? guessEntry(mat.name, mat.type);
    const ths = [...mat.thicknesses].sort((a, b) => b - a);
    // several thicknesses: one set of sheets each, unless the material is set to the same for all
    const split = r.kind === "sheet" && splitSheets(entry, ths);
    const sizes =
      r.kind === "sheet"
        ? (ths.length > 1 ? `<label class="check"><input type="checkbox" data-act="same-sheets" ${split ? "" : "checked"}><span>Same sheets for every thickness</span></label>` : "") +
          (split
            ? ths.map((t) => { const rt = resolve(shown, mat.name, mat.type, t); return sheetBlock(thicknessKey(t), esc(L.show(t)), rt.preset, rt.sheets); }).join("")
            : sheetBlock("", null, r.preset, r.sheets))
        : r.kind === "bar"
          ? `<div class="sizes" data-th="">${r.bars.map((b, i) => `<div class="row" data-size="${i}">${lenInput(`data-f="l"`, b, "length")}<button class="btn small" data-act="del-size" title="Remove this length">−</button></div>`).join("")}<div class="row"><button class="btn small" data-act="add-size">+ length</button></div></div>`
          : "";
    const groups = plan.groups.filter((g) => keyOf(g.material) === mat.key);
    const used = groups.reduce((s, g) => s + (g.kind === "sheet" ? g.sheets : g.bars).reduce((n, l) => n + l.count, 0), 0);
    return `<div class="card" data-mat="${esc(mat.key)}" data-ths="${ths.map(thicknessKey).join(" ")}">
      <h4>${esc(mat.key)} ${draft ? `<span class="badge warn">not saved</span>` : guessed ? `<span class="badge warn">guessed</span>` : inModel ? `<span class="badge model" title="Saved in this model">in the model</span>` : fromGlobal ? `<span class="badge" title="From ${esc(state.info?.stockWhere ?? "the global stock")}${state.info?.modelStock ? ": saving puts it in the model" : ""}">global</span>` : own ? `<span class="badge">set</span>` : ""}</h4>
      <div class="muted">${plural(mat.parts, "part", "parts")}, ${mat.thicknesses.map((t) => esc(L.show(t))).join(", ")}${used ? ` · ${used} ${r.kind === "bar" ? (used === 1 ? "bar" : "bars") : used === 1 ? "sheet" : "sheets"} in the plan` : ""}</div>
      <div class="row"><span class="seg" role="group" aria-label="Cut from">
        ${(["sheet", "bar", "list"] as const).map((k) => `<button data-act="kind" data-kind="${k}" aria-pressed="${r.kind === k}">${k === "sheet" ? "Sheets" : k === "bar" ? "Bars" : "List only"}</button>`).join("")}
      </span></div>
      ${r.kind !== "list" ? `${sizes}
      <div class="row">${kerfField(blade, (Object.hasOwn(state.drafts, mat.key) ? state.drafts[mat.key] : own)?.kerf, r.kerf)}<label>Trim</label>${lenInput(`data-f="trim"`, r.trim, "Trim")}</div>` : `<div class="muted">Listed, not planned: hardware, edging, anything bought by the piece.</div>`}
      ${r.kind === "sheet" ? `<label class="check"><input type="checkbox" data-f="grain" ${r.grain ? "checked" : ""}><span>Parts follow the grain (along the sheet's length)</span></label>` : ""}
      <div class="actions">${draft ? `<button class="btn small" data-act="undo">Undo changes</button>` : inModel ? (state.info?.modelStock ? `<button class="btn small" data-act="forget" title="Take it out of the model: back to the global stock, or the guess">Reset</button>` : "") : own && !fromGlobal ? `<button class="btn small" data-act="forget" title="Go back to the guess">Reset</button>` : ""}<button class="btn primary small" data-act="save">${guessed && !draft ? "Use these sizes" : "Save and replan"}</button></div>
    </div>`;
  });
  return `${stockWhereView()}
    ${bladeView(cl)}
    <div class="stock-grid">${cards.join("")}</div>`;
}

/** One set of sheet sizes on a card: the material's (th ""), or one thickness's. */
function sheetBlock(th: string, label: string | null, preset: string | null, sheets: [number, number][]): string {
  const opts = [`<option value="">Custom sizes</option>`, ...PRESETS.map((p) => `<option value="${p.id}" ${preset === p.id ? "selected" : ""}>${esc(p.name)}</option>`)].join("");
  const rows = sheets.map((s, i) => `<div class="row" data-size="${i}">${lenInput(`data-f="l"`, s[0], "length")}<span class="x">×</span>${lenInput(`data-f="w"`, s[1], "width")}<button class="btn small" data-act="del-size" title="Remove this size">−</button></div>`).join("");
  return `<div class="sizes${label ? " by-th" : ""}" data-th="${th}">
    <div class="row">${label ? `<span class="th">${label}</span>` : `<label>Sizes from</label>`}<select data-act="preset" aria-label="Sizes from">${opts}</select></div>
    ${rows}<div class="row"><button class="btn small" data-act="add-size">+ size</button></div></div>`;
}

/** The sheets a block of a card shows: its sizes and preset. */
function sheetsOf(block: HTMLElement): ThicknessSheets {
  const num = (f: string, el: ParentNode) => readLen($<HTMLInputElement>(`[data-f="${f}"]`, el)) ?? NaN;
  const out: ThicknessSheets = {
    sheets: [...block.querySelectorAll<HTMLElement>("[data-size]")].map((r) => [num("l", r), num("w", r)] as [number, number]).filter(([l, w]) => l > 0 && w > 0),
  };
  const preset = $<HTMLSelectElement>('[data-act="preset"]', block)?.value;
  if (preset) out.preset = preset;
  return out;
}

/** The entry a card shows now, read back from its inputs. */
function entryFromCard(card: HTMLElement): StockEntry {
  const kind = ($<HTMLButtonElement>('[data-act="kind"][aria-pressed="true"]', card)?.dataset.kind ?? "sheet") as StockEntry["kind"];
  const num = (f: string, el: ParentNode = card) => readLen($<HTMLInputElement>(`[data-f="${f}"]`, el)) ?? NaN;
  if (kind === "list") return { kind };
  // no kerf field: the card follows the blade
  const entry: StockEntry = { kind, trim: num("trim") };
  if ($('[data-f="kerf"]', card)) entry.kerf = num("kerf");
  const blocks = [...card.querySelectorAll<HTMLElement>(".sizes[data-th]")];
  if (kind === "sheet") {
    entry.grain = !!$<HTMLInputElement>('[data-f="grain"]', card)?.checked;
    const matKey = card.dataset.mat!;
    const prev = (Object.hasOwn(state.drafts, matKey) ? state.drafts[matKey] : undefined) ?? (Object.hasOwn(state.stock, matKey) ? state.stock[matKey] : undefined);
    const shared = blocks.find((b) => !b.dataset.th);
    if (shared) {
      Object.assign(entry, sheetsOf(shared));
      if ($<HTMLInputElement>('[data-act="same-sheets"]', card)?.checked ?? prev?.sameSheets) entry.sameSheets = true;
    }
    else {
      Object.assign(entry, updateThicknesses(prev, blocks.map((b) => [b.dataset.th!, sheetsOf(b)])));
    }
  } else {
    entry.bars = [...card.querySelectorAll<HTMLElement>("[data-size]")].map((r) => num("l", r)).filter((l) => l > 0);
  }
  return entry;
}

/**
 * Keeps what's typed on a card, so drawing the cards again (another card was
 * touched, a plan came back) doesn't lose it. The card itself isn't drawn again:
 * the person is typing in it, or about to press one of its buttons.
 */
function keepTyped(card: HTMLElement) {
  if ([...card.querySelectorAll<HTMLInputElement>("input.len")].some((i) => readLen(i) === null)) return; // half typed
  state.drafts = { ...state.drafts, [card.dataset.mat!]: entryFromCard(card) };
  const title = $("h4", card)!;
  const badge = $(".badge", title) ?? title.appendChild(document.createElement("span"));
  badge.className = "badge warn";
  badge.textContent = "not saved";
  badge.removeAttribute("title");
  const actions = $(".actions", card)!;
  const undo = $<HTMLButtonElement>('[data-act="undo"], [data-act="forget"]', actions) ?? actions.insertBefore(document.createElement("button"), actions.firstChild);
  undo.className = "btn small";
  undo.dataset.act = "undo";
  undo.textContent = "Undo changes";
  undo.removeAttribute("title");
}

async function saveStock(key: string, entry: StockEntry | null) {
  if (entry && entry.kind === "sheet" && !entry.sheets?.length) return status("Give at least one sheet size", true);
  const bare = entry?.byThickness && Object.entries(entry.byThickness).find(([, t]) => !t.sheets?.length && !t.preset);
  if (bare) return status(`Give at least one sheet size for ${L.show(Number(bare[0]))}`, true);
  if (entry && entry.kind === "bar" && !entry.bars?.length) return status("Give at least one bar length", true);
  const r = await run("Couldn't save the stock", () => bridge.call("set_stock", { stock: { [key]: entry } }));
  if (!r) return;
  state.stock = r.stock;
  state.inModel = r.inModel;
  state.modelKeys = r.modelKeys ?? [];
  delete state.drafts[key];
  status(entry ? `Saved ${key}${r.inModel ? " in the model" : ""}` : `${key} goes back to ${r.inModel && Object.hasOwn(r.stock, key) ? "the global stock" : "the guess"}`);
  await load(false);
}

// ---------------------------------------------------------------- plans

function plansView(plan: CutPlan): string {
  if (!plan.groups.length && !plan.listOnly.length) return `<div class="note">Nothing to plan.</div>`;
  const names = new Map(state.cutList!.parts.map((p) => [p.label, p.name]));
  const groups = plan.groups.map((g, gi) => {
    const layouts = g.kind === "sheet" ? g.sheets : g.bars;
    const count = layouts.reduce((n, l) => n + l.count, 0);
    const eff = layouts.length ? Math.round(layouts.reduce((s, l) => s + l.efficiency * l.count, 0) / Math.max(1, count)) : 0;
    const head = `${esc(keyOf(g.material))} <span class="muted">${esc(g.kind === "sheet" ? L.show(g.thickness!) : L.dims(g.section!))} · ${count} ${g.kind === "sheet" ? (count === 1 ? "sheet" : "sheets") : count === 1 ? "bar" : "bars"} · ${eff}% used on average · kerf ${esc(L.fine(g.stock.kerf))}, trim ${esc(L.fine(g.stock.trim))}</span>${g.stock.guessed ? ` <button class="badge warn" data-go="stock">stock guessed</button>` : ""}`;
    const cards = layouts.map((l, li) => {
      const counts = new Map<string, number>();
      for (const p of l.parts) counts.set(p.label, (counts.get(p.label) ?? 0) + 1);
      const legend = [...counts].map(([lab, k]) => `<b>${esc(lab)}</b> ${esc(names.get(lab) ?? "")}${k > 1 ? ` ×${k}` : ""}`).join(" · ");
      if (g.kind === "sheet") {
        const s = g.sheets[li];
        return `<div class="sheet" data-view="${gi}:${li}"><div class="cap"><b>${li + 1}${s.count > 1 ? ` ×${s.count}` : ""}</b> ${esc(L.dims([s.length, s.width]))} <span class="muted">${s.efficiency}% used</span></div>
          ${sheetSvg(s, g)}<div class="legend">${legend}</div></div>`;
      }
      const b = g.bars[li];
      return `<div class="bar" data-view="${gi}:${li}"><div class="cap"><b>${li + 1}${b.count > 1 ? ` ×${b.count}` : ""}</b> ${esc(L.show(b.length))} <span class="muted">${b.efficiency}% used</span></div>
        ${barSvg(b, { trim: g.stock.trim, section: g.section })}<div class="legend">${legend}</div></div>`;
    });
    const notes = [
      g.error ? `<div class="note warn">Couldn't plan this group: ${esc(g.error)}</div>` : "",
      g.tooBig.length ? `<div class="note warn">Too big for this stock: ${g.tooBig.map((x) => `${esc(x.label)} ×${x.count}`).join(", ")}. Add a bigger size in Stock.</div>` : "",
    ].join("");
    return `<section class="group"><h3>${head}</h3>${notes}<div class="${g.kind === "sheet" ? "sheets" : "bars"}">${cards.join("")}</div></section>`;
  });
  const list = plan.listOnly.length
    ? `<div class="note">Listed only, no plan: ${plan.listOnly.map((x) => `${esc(x.label)} ×${x.count} (${esc(x.material ?? NO_MATERIAL)})`).join(", ")}.</div>`
    : "";
  return groups.join("") + list;
}

function openViewer(gi: number, li: number) {
  const g: CutGroup | undefined = state.plan?.groups[gi];
  if (!g) return;
  const names = new Map(state.cutList!.parts.map((p) => [p.label, p]));
  const layout = g.kind === "sheet" ? g.sheets[li] : g.bars[li];
  const svg = g.kind === "sheet" ? sheetSvg(g.sheets[li], g) : barSvg(g.bars[li], { trim: g.stock.trim, section: g.section });
  const labels = [...new Set(layout.parts.map((p) => p.label))];
  const d = $<HTMLDialogElement>("#viewer")!;
  d.innerHTML = `<div class="viewer-head"><b>${esc(keyOf(g.material))}</b><span class="muted">${esc(g.kind === "sheet" ? L.dims([(layout as any).length, (layout as any).width]) : L.show(layout.length))} · ${layout.efficiency}% used${layout.count > 1 ? ` · cut ${layout.count} like this` : ""}</span><span class="spacer"></span><button class="btn" data-act="close">Close</button></div>
    <div class="viewer-body">${svg}
    <div class="table-wrap" style="margin-top:12px"><table><thead><tr><th></th><th>Part</th><th class="num">On this ${g.kind}</th><th>Size</th></tr></thead><tbody>
    ${labels.map((lab) => { const p = names.get(lab); const k = layout.parts.filter((x) => x.label === lab).length; return `<tr><td class="lab">${esc(lab)}</td><td>${esc(p?.name ?? "")}</td><td class="num">${k}</td><td>${p ? esc(L.dims(p.size)) : ""}</td></tr>`; }).join("")}
    </tbody></table></div></div>`;
  d.showModal();
}

// ---------------------------------------------------------------- export

function exportView(): string {
  const card = (title: string, text: string, buttons: string) => `<div class="card"><h4>${title}</h4><p>${text}</p><div class="row">${buttons}</div></div>`;
  return `<div class="export-grid">
    ${card("Spreadsheet (CSV)", "One row per part, for Excel, Numbers or LibreOffice.", `<button class="btn" data-export="csv" data-sep="," data-decimal=".">CSV</button><button class="btn" data-export="csv" data-sep=";" data-decimal=",">CSV, decimal comma</button>`)}
    ${card("Printable page", "The parts list, the glue-ups and every cutting plan, ready to print for the workshop.", `<button class="btn primary" data-export="html">${inHew ? "Save the page" : "Open the page"}</button>`)}
    ${card("Clipboard", "The parts list as a table: paste it straight into a spreadsheet.", `<button class="btn" data-copy=".">Copy</button><button class="btn" data-copy=",">Copy, decimal comma</button>`)}
    ${card("Markdown", "The parts list and plans as text, for notes or an issue.", `<button class="btn" data-export="md">Markdown</button>`)}
    ${card("JSON", "Everything above as data, for your own tools.", `<button class="btn" data-export="json">JSON</button>`)}
  </div>`;
}

async function doCopy(decimal?: string) {
  const r = await run("Couldn't copy", () => bridge.call("copy", { decimal }));
  if (!r) return;
  // inside Hew the background has copied it (the plugin's clipboard permission)
  if ("text" in r) {
    try {
      await navigator.clipboard.writeText(r.text);
    } catch (e: any) {
      return status(`Couldn't copy: ${e?.message ?? e}`, true);
    }
  }
  status(`Copied ${r.rows} ${r.rows === 1 ? "part" : "parts"}: paste them into a spreadsheet`);
}

async function doExport(format: ExportFormat, sep?: string, decimal?: string) {
  // open the page's tab now: a browser only allows it in the click itself (Hew's window has no tabs)
  const tab = format === "html" && !inHew ? window.open("about:blank", "_blank") : null;
  const r = await run("Couldn't export", () => bridge.call("export", { format, sep, decimal }));
  if (!r || "cancelled" in r) {
    tab?.close();
    return;
  }
  // inside Hew the background asked where to save it, and wrote it
  if ("saved" in r) return status(`Saved ${r.name}`);
  const blob = new Blob([r.text], { type: r.mime });
  const url = URL.createObjectURL(blob);
  if (tab) {
    tab.opener = null;
    tab.location.href = url;
  } else {
    const a = document.createElement("a");
    a.href = url;
    a.download = r.name;
    document.body.append(a);
    a.click();
    a.remove();
    status(`Saved ${r.name}`);
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ---------------------------------------------------------------- events

function wire() {
  document.addEventListener("click", async (ev) => {
    const t = ev.target as HTMLElement;
    const tab = t.closest<HTMLElement>("[data-tab]")?.dataset.tab as Tab | undefined;
    if (tab) {
      state.tab = tab;
      window.scrollTo(0, 0);
      try {
        sessionStorage.setItem("tcl-tab", tab);
      } catch {
        // no storage: the tab just isn't remembered
      }
      return render();
    }
    const go = t.closest<HTMLElement>("[data-go]")?.dataset.go;
    if (go) {
      state.tab = go === "stock" ? "stock" : "parts";
      render();
      if (go === "parts-open") {
        const d = $<HTMLDetailsElement>("#parts-open");
        if (d) {
          d.open = true;
          d.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }
      return;
    }
    const action = t.closest<HTMLElement>("[data-action]")?.dataset.action;
    if (action === "refresh") return load(true);

    const show = t.closest<HTMLElement>("[data-show]")?.dataset.show;
    if (show) {
      const p = state.cutList?.parts.find((x) => x.label === show);
      if (!p) return;
      const r = await run("Couldn't show it in Hew", () => bridge.call("show", { placements: p.placements.slice(0, 1) }));
      if (r?.how === "part") status(`${p.label} ${p.name}: selected in Hew${p.placements.length > 1 ? ` (1 of ${p.placements.length})` : ""}`);
      else if (r?.how === "outer") status(`${p.label} ${p.name}: Hew couldn't open its component, so the whole component is selected`);
      return;
    }
    const row = t.closest<HTMLElement>("tr.part");
    if (row) {
      state.highlight = state.highlight === row.dataset.part ? null : row.dataset.part ?? null;
      document.querySelectorAll("tr.part").forEach((r) => r.classList.toggle("hl", (r as HTMLElement).dataset.part === state.highlight));
      return;
    }
    const view = t.closest<HTMLElement>("[data-view]")?.dataset.view;
    if (view) {
      const [gi, li] = view.split(":").map(Number);
      return openViewer(gi, li);
    }
    const exp = t.closest<HTMLElement>("[data-export]");
    if (exp) return doExport(exp.dataset.export as ExportFormat, exp.dataset.sep, exp.dataset.decimal);
    const copy = t.closest<HTMLElement>("[data-copy]");
    if (copy) return doCopy(copy.dataset.copy);

    const act = t.closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "close") return $<HTMLDialogElement>("#viewer")!.close();
    const card = t.closest<HTMLElement>(".card[data-mat]");
    if (!card || !act) return;
    const key = card.dataset.mat!;
    if (act === "kind") {
      const kind = (t.closest<HTMLElement>("[data-kind]")!.dataset.kind) as StockEntry["kind"];
      const cur = entryFromCard(card);
      state.drafts = { ...state.drafts, [key]: kind === cur.kind ? cur : kind === "list" ? { kind } : kind === "bar" ? { kind, bars: [3000], trim: 10 } : { kind, sheets: [[2800, 2070]], trim: 10 } };
      return renderMain();
    }
    if (act === "add-size" || act === "del-size") {
      const cur = entryFromCard(card);
      const th = t.closest<HTMLElement>("[data-th]")?.dataset.th;
      // the sizes this button belongs to: the material's, or one thickness's
      const target: { sheets?: [number, number][]; preset?: string } = th && cur.byThickness?.[th] ? cur.byThickness[th] : cur;
      const i = act === "del-size" ? Number(t.closest<HTMLElement>("[data-size]")!.dataset.size) : -1;
      if (cur.kind === "sheet") target.sheets = act === "add-size" ? [...(target.sheets ?? []), [2500, 1250]] : target.sheets!.filter((_, j) => j !== i);
      if (cur.kind === "bar") cur.bars = act === "add-size" ? [...(cur.bars ?? []), 3000] : cur.bars!.filter((_, j) => j !== i);
      delete target.preset;
      state.drafts = { ...state.drafts, [key]: cur };
      return renderMain();
    }
    if (act === "own-kerf" || act === "blade-kerf") {
      const cur = entryFromCard(card);
      if (act === "own-kerf") cur.kerf = bladeOf(state.stock)?.kerf ?? 3.2;
      else delete cur.kerf;
      state.drafts = { ...state.drafts, [key]: cur };
      renderMain();
      if (act === "own-kerf") $<HTMLInputElement>(`.card[data-mat="${CSS.escape(key)}"] [data-f="kerf"]`)?.select();
      return;
    }
    if (act === "undo") {
      delete state.drafts[key];
      return renderMain();
    }
    if (act === "save") {
      const bad = [...card.querySelectorAll<HTMLInputElement>("input.len")].find((i) => readLen(i) === null);
      if (bad) {
        bad.focus();
        bad.select();
        return status(`“${bad.value}” isn't a length`, true);
      }
      return saveStock(key, entryFromCard(card));
    }
    if (act === "forget") return saveStock(key, null);
  });

  document.addEventListener("change", (ev) => {
    const t = ev.target as HTMLElement;
    if (t.dataset?.blade) return void saveBlade();
    if (t.dataset && "modelStock" in t.dataset) return void keepInModel((t as HTMLInputElement).checked);
    if (t.dataset?.act === "same-sheets") {
      // ticked: one set of sheets for all; unticked (the default): each thickness starts from the material's
      const card = t.closest<HTMLElement>(".card[data-mat]")!;
      const cur = entryFromCard(card);
      if ((t as HTMLInputElement).checked) {
        delete cur.byThickness;
        cur.sameSheets = true;
      } else {
        delete cur.sameSheets;
        const base: ThicknessSheets = { sheets: cur.sheets, ...(cur.preset ? { preset: cur.preset } : {}) };
        cur.byThickness = Object.fromEntries((card.dataset.ths ?? "").split(" ").filter(Boolean).map((k) => [k, structuredClone(base)]));
      }
      state.drafts = { ...state.drafts, [card.dataset.mat!]: cur };
      return renderMain();
    }
    if ((t as HTMLSelectElement).dataset?.act === "preset") {
      const card = t.closest<HTMLElement>(".card[data-mat]")!;
      const p = PRESETS.find((x) => x.id === (t as HTMLSelectElement).value);
      const cur = entryFromCard(card);
      const th = t.closest<HTMLElement>("[data-th]")?.dataset.th;
      if (th && cur.byThickness?.[th]) {
        // one thickness: its sizes only; the grain stays the material's
        cur.byThickness[th] = p ? { preset: p.id, sheets: p.sheets } : { sheets: cur.byThickness[th].sheets };
      } else if (p) {
        cur.preset = p.id;
        cur.sheets = p.sheets;
        cur.grain = p.grain;
      } else delete cur.preset;
      state.drafts = { ...state.drafts, [card.dataset.mat!]: cur };
      renderMain();
    }
  });

  document.addEventListener("input", (ev) => {
    const t = ev.target as HTMLInputElement;
    if (t.id === "filter") {
      state.filter = t.value;
      const pos = t.selectionStart;
      renderMain();
      const again = $<HTMLInputElement>("#filter");
      again?.focus();
      if (again && pos !== null) again.setSelectionRange(pos, pos);
      return;
    }
    const card = t.dataset?.f ? t.closest<HTMLElement>(".card[data-mat]") : null;
    if (card) keepTyped(card);
  });

  $<HTMLDialogElement>("#viewer")!.addEventListener("click", (ev) => {
    if (ev.target === ev.currentTarget) (ev.currentTarget as HTMLDialogElement).close();
  });
}

boot();
