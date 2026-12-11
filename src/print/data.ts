// What the printed pages read from Hew besides the cut list: the document's
// name for the headings, and a line drawing of each part for its label.

import type { Host } from "../host/host.ts";
import type { Part } from "../cutlist/count.ts";
import type { Drawing } from "./pages.ts";

/** Extensions Hew's title bar may show: its own file, and the ones it imports. */
const EXTENSION = /\.(hew|skp|step|stp|iges|igs|stl|obj|3mf|dxf|dwg|fbx|gltf|glb)$/i;

/** A document's title as a heading: Hew's title bar shows a saved file with its extension (`Cabinet.hew`). */
export const stripExtension = (title: string) => title.replace(EXTENSION, "").trim();

/**
 * The name of the document the plugin works on, from `hew.meta.documents`
 * (`{ id, title, dirty, document_id, path }`, one entry for a plugin since
 * 1.6.0-pre.2), without its extension. `fallback` when Hew names none.
 */
export async function documentTitle(host: Pick<Host, "query">, fallback = "Hew model"): Promise<string> {
  try {
    const { documents } = await host.query("hew.meta.documents", {});
    const doc = Array.isArray(documents) ? (documents.find((d: any) => d?.attached) ?? documents[0]) : null;
    const t = typeof doc?.title === "string" ? stripExtension(doc.title.replace(/ — Hew( · Preview)?$/, "")) : "";
    return t || fallback;
  } catch {
    return fallback;
  }
}

/**
 * Where the model is now: Hew's history clock (`hew.history.status`), so a
 * reading is reused while the Print dialog asks page after page, and read
 * again once the model changed. Null when Hew can't say: read every time.
 */
export async function modelState(host: Pick<Host, "query">): Promise<string | null> {
  try {
    const s = await host.query("hew.history.status", {});
    return typeof s?.generation === "number" ? `${s.epoch ?? ""}:${s.generation}` : null;
  } catch {
    return null;
  }
}

/**
 * A part's hidden-line drawing for its label: `hew.view.line_drawing` of its
 * first placement, an isometric view in the part's own frame (so every board
 * is drawn the same way however it sits), as segments in mm, y down.
 * Null when Hew can't draw it.
 */
export async function partDrawing(host: Pick<Host, "query">, part: Pick<Part, "placements">): Promise<Drawing | null> {
  const path = part.placements[0];
  if (!path?.length) return null;
  try {
    const f = await host.query("hew.query.part_frame", { path });
    const [ex, ey, ez] = f.extents as number[];
    const centre = [0, 1, 2].map((i) => f.origin[i] + (f.x[i] * ex + f.y[i] * ey + f.z[i] * ez) / 2);
    const dir = [0, 1, 2].map((i) => f.x[i] - f.y[i] + f.z[i]);
    const far = 4 * Math.max(ex, ey, ez, 0.01);
    const eye = centre.map((v, i) => v + dir[i] * far);
    const ld = await host.query("hew.view.line_drawing", {
      selection: [{ path }],
      format: "segments",
      camera: { eye, target: centre, up: f.z, projection: "parallel", parallel_height: Math.max(ex, ey, ez) * 1.5 },
    });
    const segs: number[][] = ld?.segments ?? [];
    if (!segs.length) return null;
    const [x0, y0, x1, y1] = ld.bounds ?? [0, 0, 0, 0];
    // view-plane metres, y up → mm from the drawing's top-left, y down
    const X = (x: number) => (x - x0) * 1000, Y = (y: number) => (y1 - y) * 1000;
    return {
      w: (x1 - x0) * 1000,
      h: (y1 - y0) * 1000,
      segments: segs.map(([a, b, c, d]) => [X(a), Y(b), X(c), Y(d)] as [number, number, number, number]),
    };
  } catch {
    return null;
  }
}
