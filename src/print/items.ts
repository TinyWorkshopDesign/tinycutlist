// What a plugin page is made of in Hew's Print dialog (PLUGINS.md, "Print
// pages"), and the limits Hew checks before it draws one. Everything is in
// millimetres from the paper's top-left corner, y down. One page over a hard
// limit makes the whole set unavailable, so the pages are checked here too:
// in the tests, and before a page leaves the plugin.

export type Item =
  | { kind: "line"; x1: number; y1: number; x2: number; y2: number; width: number; gray?: number; dash?: number[] }
  | { kind: "rect"; x: number; y: number; w: number; h: number; fill?: number; stroke?: number; width?: number }
  | { kind: "text"; x: number; y: number; size: number; text: string; gray?: number; bold?: boolean; align?: "left" | "center" | "right"; rotate?: number }
  | { kind: "path"; d: string; fill?: number; stroke?: number; width?: number }
  | { kind: "image"; x: number; y: number; w: number; h: number; png: string };

export type Box = { x: number; y: number; w: number; h: number };

/** What Hew sends to `count` and `page` (`index` only to `page`). Options by field id; a length in metres. */
export type PrintParams = {
  paper: { w: number; h: number };
  area: Box;
  options: Record<string, boolean | string | number>;
  locale: string;
  index?: number;
};

export const LIMITS = {
  pages: 200,
  items: 2000,
  textSize: [1, 100],
  width: [0.05, 20],
  dash: 8,
  pathChars: 16384,
  pathSegments: 2000,
  images: 8,
  pngChars: 262144,
  pngPixels: 1_000_000,
  pageJson: 900_000,
  /** Not a hard limit: longer text is cut by Hew, with a console line. */
  textChars: 200,
} as const;

const KEYS: Record<Item["kind"], { required: string[]; optional: string[] }> = {
  line: { required: ["x1", "y1", "x2", "y2", "width"], optional: ["gray", "dash"] },
  rect: { required: ["x", "y", "w", "h"], optional: ["fill", "stroke", "width"] },
  text: { required: ["x", "y", "size", "text"], optional: ["gray", "bold", "align", "rotate"] },
  path: { required: ["d"], optional: ["fill", "stroke", "width"] },
  image: { required: ["x", "y", "w", "h", "png"], optional: [] },
};

/** Counts a path's segments as Hew does, one per drawing command (a repeated set of coordinates is one more). Null when `d` isn't M L H V C Q Z data. */
export function pathSegments(d: string): number | null {
  const tokens = d.match(/[MLHVCQZmlhvcqz]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? [];
  if (tokens.join("").length !== d.replace(/[\s,]+/g, "").length) return null;
  const arity: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, q: 4, z: 0 };
  let segs = 0;
  let cmd = "";
  let nums = 0;
  const close = () => {
    if (!cmd) return true;
    const a = arity[cmd.toLowerCase()];
    if (a === 0) return nums === 0;
    if (nums === 0 || nums % a) return false;
    segs += nums / a - (cmd.toLowerCase() === "m" ? 1 : 0);
    return true;
  };
  for (const t of tokens) {
    if (/[a-z]/i.test(t)) {
      if (!close()) return null;
      cmd = t;
      nums = 0;
      if (t.toLowerCase() === "z") segs++;
    } else {
      if (!cmd) return null;
      nums++;
    }
  }
  return close() ? segs : null;
}

/** The problems Hew would refuse a page for, one line each (empty: the page is fine). */
export function checkPage(items: Item[]): string[] {
  const out: string[] = [];
  if (items.length > LIMITS.items) out.push(`${items.length} items, over ${LIMITS.items}`);
  if (JSON.stringify({ items }).length > LIMITS.pageJson) out.push(`the page is over ${LIMITS.pageJson} characters of JSON`);
  let images = 0;
  items.forEach((it, i) => {
    const bad = (why: string) => out.push(`item ${i} (${it.kind}): ${why}`);
    const keys = KEYS[it.kind];
    if (!keys) return bad("unknown kind");
    for (const k of keys.required) if ((it as any)[k] === undefined) bad(`no ${k}`);
    for (const k of Object.keys(it)) if (k !== "kind" && !keys.required.includes(k) && !keys.optional.includes(k)) bad(`unknown key ${k}`);
    for (const [k, v] of Object.entries(it)) {
      if (typeof v === "number" && !Number.isFinite(v)) bad(`${k} is not finite`);
    }
    if ("width" in it && it.width !== undefined && (it.width < LIMITS.width[0] || it.width > LIMITS.width[1])) bad(`width ${it.width}`);
    if (it.kind === "text") {
      if (it.size < LIMITS.textSize[0] || it.size > LIMITS.textSize[1]) bad(`size ${it.size}`);
      if (typeof it.text !== "string") bad("text is not a string");
      if (it.align !== undefined && !["left", "center", "right"].includes(it.align)) bad(`align ${it.align}`);
      if (it.bold !== undefined && typeof it.bold !== "boolean") bad("bold is not a boolean");
    }
    if (it.kind === "line" && it.dash && (it.dash.length > LIMITS.dash || it.dash.some((v) => v < 0))) bad("dash");
    if (it.kind === "path") {
      if (it.d.length > LIMITS.pathChars) bad(`d is ${it.d.length} characters`);
      const segs = pathSegments(it.d);
      if (segs === null) bad("d is not M L H V C Q Z path data");
      else if (segs > LIMITS.pathSegments) bad(`d has ${segs} segments`);
    }
    if (it.kind === "image") {
      images++;
      if (it.png.length > LIMITS.pngChars) bad(`png is ${it.png.length} characters`);
      if (!(it.w > 0 && it.h > 0)) bad("w and h must be above zero");
    }
  });
  if (images > LIMITS.images) out.push(`${images} images, over ${LIMITS.images}`);
  return out;
}

// ---------------------------------------------------------------- text, without measuring it

/**
 * A text's width, estimated: a plugin can't measure text (PLUGINS.md). Average
 * advance widths of a Helvetica-like face, in ems, on the generous side.
 */
export function textWidth(text: string, size: number, bold = false): number {
  let em = 0;
  for (const ch of text) {
    if (/[il.,:;'|!]/.test(ch)) em += 0.3;
    else if (/[fjtrI ()[\]"-]/.test(ch)) em += 0.36;
    else if (/[mwMW@%]/.test(ch)) em += 0.9;
    else if (/[A-Z0-9#&×]/.test(ch)) em += 0.68;
    else em += 0.56;
  }
  return em * size * (bold ? 1.07 : 1);
}

/** `text` cut with an ellipsis so it fits `width` (as estimated). */
export function fit(text: string, size: number, width: number, bold = false): string {
  if (textWidth(text, size, bold) <= width) return text;
  const chars = [...text];
  while (chars.length && textWidth(chars.join("") + "…", size, bold) > width) chars.pop();
  return chars.length ? chars.join("").trimEnd() + "…" : "";
}

/** The largest size, up to `max`, at which `text` fits `width`; at least 1 (Hew's least). */
export function sizeToFit(text: string, max: number, width: number, bold = false): number {
  const w = textWidth(text, 1, bold);
  return Math.max(1, Math.min(max, w > 0 ? width / w : max));
}

/** Words wrapped into lines that fit `width`; a word too long for a line is cut. */
export function wrap(text: string, size: number, width: number, bold = false): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (textWidth(next, size, bold) <= width) line = next;
    else {
      if (line) lines.push(line);
      line = fit(word, size, width, bold);
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Rounded to 0.01 mm: smaller pages, nothing a printer could show. */
export const mm = (v: number) => Math.round(v * 100) / 100;
