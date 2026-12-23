// The hew-cli host when hew-cli misbehaves: a stand-in script takes its place.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HewCliHost } from "../../src/host/hew-cli.ts";
import { documentMark, replaced } from "../../src/live-document.ts";

const skip = process.platform === "win32" ? "the stand-in is a script" : false;

async function withCli(script: string, f: (cli: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "tcl-cli-"));
  try {
    const cli = join(dir, "hew-cli");
    writeFileSync(cli, `#!${process.execPath}\n${script}`, { mode: 0o755 });
    await f(cli);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("hew-cli that quits at once is an error with its reason, not a crash", { skip, timeout: 20_000 }, async () => {
  await withCli(`process.stdin.destroy(); console.log("not JSON"); console.error("no display"); process.exitCode = 3;`, async (cli) => {
    await assert.rejects(HewCliHost.start(cli), /hew-cli exited \(code 3\): no display/);
  });
});

test("hew-cli that quits after the first answer: the next call is refused", { skip, timeout: 20_000 }, async () => {
  await withCli(
    `process.stdin.once("data", () => { process.stdout.write(JSON.stringify({ id: 1, result: {} }) + "\\n", () => process.exit(1)); });`,
    async (cli) => {
      const host = await HewCliHost.start(cli);
      // far more than a pipe holds, so the write itself fails
      await assert.rejects(host.query("hew.query.scene", { pad: "x".repeat(4_000_000) }), /hew-cli/);
      await assert.rejects(host.query("hew.query.scene"), /hew-cli/);
    },
  );
});

test("no hew-cli at that path is an error too", { skip }, async () => {
  await assert.rejects(HewCliHost.start("/nowhere/hew-cli"), /ENOENT/);
});

test("serve --live tells when Hew has another document open", async () => {
  const at = (d: { document_id?: string | null; title: string }, generation: number) =>
    documentMark({ query: async (m: string) => (m === "hew.meta.documents" ? { documents: [{ title: "Other", document_id: "z" }, { ...d, attached: true }] } : { generation }) } as any);
  const saved = await at({ document_id: "a", title: "A.hew" }, 5);
  assert.equal(replaced(saved, await at({ document_id: "a", title: "A.hew" }, 9)), false, "edited");
  assert.equal(replaced(saved, await at({ document_id: "a", title: "B.hew" }, 5)), false, "renamed");
  assert.equal(replaced(saved, await at({ document_id: "b", title: "A.hew" }, 5)), true);
  const fresh = await at({ document_id: null, title: "Untitled" }, 5);
  assert.equal(replaced(fresh, await at({ document_id: null, title: "Untitled" }, 6)), false);
  assert.equal(replaced(fresh, await at({ document_id: null, title: "Untitled" }, 0)), true);
  assert.equal(replaced(fresh, saved), true);
  const silent = await documentMark({ query: async () => { throw new Error("no such method"); } } as any);
  assert.equal(replaced(saved, silent), false, "a Hew that can't say changes nothing");
});
