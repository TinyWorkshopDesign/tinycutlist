// The window's bridge inside Hew: each command is a `hew.background.call` to
// the plugin's background (src/plugin/main.ts), which answers with the same
// handlers `tinycutlist serve` uses.

import type { HewUnits } from "../cutlist/units.ts";
import { BridgeError } from "./bridge-http.ts";
import type { Bridge, Command, Commands } from "./protocol.ts";

export type PageHew = {
  /** Lengths in the person's units (Settings ▸ Units). */
  units?: HewUnits;
  background: {
    call(name: string, params?: unknown, opts?: { timeout_ms?: number }): Promise<unknown>;
    /** What the background posts to the window (src/plugin/main.ts); returns a function that stops listening. */
    on(event: string, fn: (data: any) => void): () => void;
  };
};

/** The `hew` a plugin window's page has, or null in a browser. */
export function pageHew(): PageHew | null {
  const h = (globalThis as any).hew;
  return h && typeof h.background?.call === "function" ? (h as PageHew) : null;
}

// a cut list of a large model, or an export waiting on the save dialog, takes longer than the default 30 s
const TIMEOUT_MS: Partial<Record<Command, number>> = { cut_list: 300_000, export: 600_000, copy: 300_000 };

export function hewBridge(h: PageHew): Bridge {
  return {
    async call<C extends Command>(command: C, params: Commands[C]["params"]): Promise<Commands[C]["result"]> {
      try {
        return (await h.background.call(command, params ?? {}, { timeout_ms: TIMEOUT_MS[command] ?? 60_000 })) as Commands[C]["result"];
      } catch (e: any) {
        throw new BridgeError(e?.message ?? String(e), typeof e?.name === "string" && e.name !== "Error" ? e.name : null);
      }
    },
  };
}
