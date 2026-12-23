// Which document `tinycutlist serve --live` last read. Hew tells a plugin when
// its window gets another document; a session over hew-cli has to ask.

import type { Host } from "./host/host.ts";

export type DocumentMark = { id: string | null; title: string | null; generation: number | null };

/** The document the session works on now. Null when Hew can't say. */
export async function documentMark(host: Pick<Host, "query">): Promise<DocumentMark | null> {
  try {
    const { documents } = await host.query("hew.meta.documents", {});
    const d = documents.find((x: any) => x.attached) ?? documents[0];
    const { generation } = await host.query("hew.history.status", {});
    return { id: d?.document_id ?? null, title: d?.title ?? null, generation: typeof generation === "number" ? generation : null };
  } catch {
    return null;
  }
}

/**
 * Whether the document read at `then` is no longer the open one. The id says so
 * between saved files. A document never saved has none: then a new title does, or
 * a history shorter than it was (a new document's starts at 0; an Undo looks the
 * same, and reading again after one is harmless).
 */
export function replaced(then: DocumentMark | null, now: DocumentMark | null): boolean {
  if (!then || !now) return false;
  if (then.id && now.id) return then.id !== now.id;
  return then.title !== now.title || (then.generation !== null && now.generation !== null && now.generation < then.generation);
}
