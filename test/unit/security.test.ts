// Security regressions: untrusted model stock, HTTP server checks, CSV formula
// injection, prototype-key collisions, ReDoS, CSP and export filenames.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CutList } from "../../src/cutlist/count.ts";
import { formatCsv } from "../../src/cutlist/csv.ts";
import { formatHtml } from "../../src/cutlist/html.ts";
import { readMaterials } from "../../src/cutlist/materials.ts";
import { planCuts } from "../../src/cutlist/nesting.ts";
import { presetFor } from "../../src/cutlist/presets.ts";
import { resolve, sanitizeStock, sanitizeStockChanges } from "../../src/cutlist/stock.ts";
import { MILLIMETRES } from "../../src/cutlist/units.ts";
import { readModelStock, STOCK_KEY, STOCK_NS } from "../../src/model-stock.ts";
import { labelSheet } from "../../src/print/pages.ts";
import { words } from "../../src/print/strings.ts";
import { createServeServer, type Handlers } from "../../src/serve.ts";
import { addMissing, loadStock } from "../../src/stock-file.ts";
import { kofiButtonHtml } from "../../src/support.ts";
import { clipboardText, exportName, mergeStock } from "../../src/window-commands.ts";

test("stock sanitization: strips non-numeric / XSS payloads, out-of-range numbers and prototype keys", async () => {
  const malicious = JSON.parse(
    `{
      "__proto__": { "kind": "list", "polluted": true },
      "constructor": { "kind": "list" },
      "prototype": { "kind": "list" },
      "*": { "kerf": 3.2, "sync": true },
      "Oak": {
        "kind": "sheet",
        "preset": "nonexistent-preset",
        "trim": "\\"><img src=x onerror=alert(1)>",
        "kerf": -5,
        "sheets": [[2400, 1200], ["\\"><svg onload=alert(1)>", 1200], [0, 500], [1e9, 100]],
        "bars": ["bad", -10, 3000],
        "byThickness": {
          "__proto__": { "sheets": [[1000, 500]] },
          "18": { "sheets": [[2500, 1250], ["bad", 100]] }
        }
      },
      "Broken": { "trim": "not-a-number" }
    }`,
  );
  const cleaned = sanitizeStock(malicious);
  assert.equal(({} as any).polluted, undefined);
  assert.equal(Object.hasOwn(cleaned, "__proto__"), false);
  assert.equal(Object.hasOwn(cleaned, "constructor"), false);
  assert.equal(Object.hasOwn(cleaned, "prototype"), false);
  assert.equal(Object.hasOwn(cleaned, "Broken"), false);
  assert.deepEqual(cleaned.Oak, {
    kind: "sheet",
    sheets: [[2400, 1200]],
    bars: [3000],
    byThickness: { "18": { sheets: [[2500, 1250]] } },
  });

  // readModelStock applies the same sanitization to untrusted .hew document attributes
  const modelStock = await readModelStock({
    async query(): Promise<any> {
      return { [STOCK_NS]: { [STOCK_KEY]: malicious } };
    },
  });
  assert.deepEqual(modelStock, cleaned);

  // sanitizeStockChanges rejects malformed entries and preserves null deletions
  assert.throws(() => sanitizeStockChanges({ Oak: { trim: "bad" } as any }), /invalid stock entry/);
  assert.throws(() => sanitizeStockChanges({ "*": { kerf: -1 } as any }), /invalid stock entry/);
  assert.throws(() => sanitizeStockChanges("not-an-object"), /stock must be an object/);
  assert.deepEqual(sanitizeStockChanges(JSON.parse('{"__proto__":{"kind":"list"},"Oak":null}')), { Oak: null });
});

test("prototype-key collisions: materials named constructor or toString never resolve to Object.prototype", async () => {
  const r = resolve({}, "constructor");
  assert.equal(r.guessed, true);
  assert.equal(r.kind, "sheet");

  const r2 = resolve({ Oak: { kind: "sheet", byThickness: {} } }, "Oak", "unknown", 18);
  assert.equal(r2.kind, "sheet");

  const dir = mkdtempSync(join(tmpdir(), "tcl-sec-stock-"));
  try {
    const file = join(dir, "stock.json");
    writeFileSync(file, '{"__proto__":{"kind":"list"},"Oak":{"kind":"sheet","sheets":[[2400,1200]]}}');
    const loaded = loadStock([file]);
    assert.equal(Object.getPrototypeOf(loaded), Object.prototype);
    assert.equal(Object.hasOwn(loaded, "__proto__"), false);
    assert.equal(resolve(loaded, "Unknown").guessed, true);

    // addMissing ignores unsafe keys and handles safe ones atomically
    const added = addMissing(file, [{ name: "constructor", type: "unknown" }, { name: "Birch", type: "unknown" }]);
    assert.deepEqual(added, ["Birch"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // mergeStock ignores __proto__ without mutating prototype
  const merged = mergeStock({ Oak: { kind: "sheet" } }, JSON.parse('{"__proto__":{"kind":"list"},"Birch":{"kind":"bar","bars":[3000]}}'));
  assert.equal(Object.getPrototypeOf(merged), Object.prototype);
  assert.deepEqual(Object.keys(merged), ["Birch", "Oak"]);

  // readMaterials ignores Object.prototype methods when material name matches one
  const mats = await readMaterials({
    async query(): Promise<any> {
      return { materials: [{ id: "m1", name: "toString" }] };
    },
    async transact() {
      return [];
    },
    async read() {
      return [{ ok: false, error: new Error("none") as any }];
    },
  });
  assert.equal(mats.type("m1"), "unknown");

  // print helpers fall back safely on prototype keys
  assert.equal(labelSheet({ layout: "constructor" }).per, 21);
  assert.equal(labelSheet({ layout: "toString" }).per, 21);
  assert.equal(words("constructor").cutList, "Cut list");
  assert.equal(words("toString").cutList, "Cut list");
});

test("CSV and clipboard neutralise spreadsheet formula prefixes in text fields but leave numbers alone", () => {
  const cl: CutList = {
    parts: [
      {
        label: "A",
        name: '=HYPERLINK("http://evil.example","click")',
        object: "o1",
        material: "+Oak",
        materialType: "solid_wood",
        size: [700.5, 50, 25],
        mirrored: false,
        count: 2,
        placements: [],
        otherNames: ["-copy", "  @SUM(1,1)"],
        glueUps: [],
      },
    ],
    glueUps: [],
    open: [],
    lookAlike: [],
  };
  const csv = formatCsv(cl);
  const row = csv.trimEnd().split("\r\n")[1];
  assert.ok(row.includes(`"'=HYPERLINK(""http://evil.example"",""click"")"`), row);
  assert.ok(row.includes(",2,700.5,50,25,'+Oak,"), row);
  assert.ok(row.includes("'-copy;   @SUM(1,1)"), row);

  const clip = clipboardText(cl, ",");
  const clipRow = clip.trimEnd().split("\r\n")[1];
  assert.ok(clipRow.includes(`'=HYPERLINK`), clipRow);
  assert.ok(clipRow.includes("\t2\t700,5\t50\t25\t'+Oak\t"), clipRow);
});

test("HTML export CSP, Ko-fi noreferrer, and exportName dotfile/length hardening", () => {
  const html = formatHtml("Test", { parts: [], glueUps: [], open: [], lookAlike: [] }, { groups: [], listOnly: [] });
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">/);
  assert.match(kofiButtonHtml(), /rel="noopener noreferrer"/);

  assert.equal(exportName("..", "csv"), "cutlist.csv");
  assert.equal(exportName(".hidden", "csv"), "hidden.csv");
  assert.equal(exportName("...dots.hew", "md"), "dots.md");
  const longName = exportName("a".repeat(300), "json");
  assert.equal(longName.length, 180 + ".json".length);

  // lenInput in src/ui/app.ts always coerces and escapes data-mm
  const appSrc = readFileSync(new URL("../../src/ui/app.ts", import.meta.url), "utf8");
  assert.doesNotMatch(appSrc, /data-mm="\$\{v\}"/);
});

test("ReDoS: preset matching and millimetre parser run in linear time on long adversarial inputs", () => {
  const t0 = performance.now();
  assert.equal(presetFor("fenolic" + "a".repeat(50_000)), null);
  assert.equal(presetFor("multistrat" + "a".repeat(50_000)), presetFor("multistrat"));
  assert.equal(presetFor("bilaminat" + "a".repeat(50_000)), null);
  assert.equal(presetFor("lamellar" + "a".repeat(50_000)), presetFor("lamellar"));
  assert.equal(MILLIMETRES.read(" ".repeat(50_000) + "x"), null);
  assert.ok(performance.now() - t0 < 200, "regex matching stayed fast");
});

test("nesting: bars shorter than trim report tooBig instead of calling the solver with -Infinity", async () => {
  let called = 0;
  const cl: CutList = {
    parts: [{ label: "A", name: "Rail", object: "o1", material: "Pine", materialType: "dimensional", size: [500, 40, 20], mirrored: false, count: 1, placements: [], otherNames: [], glueUps: [] }],
    glueUps: [],
    open: [],
    lookAlike: [],
  };
  const plan = await planCuts(cl, { Pine: { kind: "bar", bars: [10], trim: 10 } }, () => {
    called++;
    return "{}";
  });
  assert.equal(called, 0);
  assert.deepEqual(plan.groups[0].tooBig, [{ label: "A", count: 1 }]);
});

test("serve HTTP security: Host, Origin, Content-Type, CSP, prototype commands and body limit", async () => {
  const handlers: Handlers = {
    info: async () => ({ title: "M", live: false, canShow: false, stockWhere: "~/.config/tinycutlist/stock.json", modelStock: false, version: "0.0.0" }),
    cut_list: async () => { throw new Error("unused"); },
    get_stock: async () => ({ stock: {}, inModel: false, modelKeys: [] }),
    set_stock: async () => ({ stock: {}, inModel: false, modelKeys: [] }),
    keep_in_model: async () => ({ stock: {}, inModel: false, modelKeys: [] }),
    show: async () => ({ shown: 0, how: "none" }),
    export: async () => { throw new Error("unused"); },
    copy: async () => ({ text: "", rows: 0 }),
  };

  let port = 0;
  const server = createServeServer({ html: "<!doctype html><title>T</title>", js: "console.log(1);", handlers, port: () => port });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => {
    port = (server.address() as AddressInfo).port;
    ok();
  }));

  const rawReq = (opts: { method: string; path: string; headers?: Record<string, string>; body?: string }) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolveReq, rejectReq) => {
      const req = http.request({ host: "127.0.0.1", port, method: opts.method, path: opts.path, headers: opts.headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolveReq({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      });
      req.on("error", rejectReq);
      if (opts.body) req.write(opts.body);
      req.end();
    });

  try {
    const origin = `http://127.0.0.1:${port}`;
    const host = `127.0.0.1:${port}`;

    // GET / sets CSP and Referrer-Policy
    const page = await rawReq({ method: "GET", path: "/", headers: { Host: host } });
    assert.equal(page.status, 200);
    assert.match(String(page.headers["content-security-policy"]), /default-src 'self'/);
    assert.equal(page.headers["referrer-policy"], "no-referrer");

    // DNS rebinding: mismatched Host is rejected on GET and POST
    assert.equal((await rawReq({ method: "GET", path: "/", headers: { Host: `evil.example:${port}` } })).status, 403);
    assert.equal((await rawReq({ method: "POST", path: "/api/info", headers: { Host: `evil.example:${port}`, Origin: origin, "Content-Type": "application/json" }, body: "{}" })).status, 403);

    // Missing or foreign Origin is rejected on POST /api/*
    assert.equal((await rawReq({ method: "POST", path: "/api/info", headers: { Host: host, "Content-Type": "application/json" }, body: "{}" })).status, 403);
    assert.equal((await rawReq({ method: "POST", path: "/api/info", headers: { Host: host, Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" })).status, 403);

    // Non-JSON Content-Type is rejected
    assert.equal((await rawReq({ method: "POST", path: "/api/info", headers: { Host: host, Origin: origin, "Content-Type": "text/plain" }, body: "{}" })).status, 415);

    // Prototype properties are not valid commands
    assert.equal((await rawReq({ method: "POST", path: "/api/toString", headers: { Host: host, Origin: origin, "Content-Type": "application/json" }, body: "{}" })).status, 404);
    assert.equal((await rawReq({ method: "POST", path: "/api/constructor", headers: { Host: host, Origin: origin, "Content-Type": "application/json" }, body: "{}" })).status, 404);

    // Non-object JSON body is rejected
    assert.equal((await rawReq({ method: "POST", path: "/api/info", headers: { Host: host, Origin: origin, "Content-Type": "application/json" }, body: "[]" })).status, 400);

    // Valid request succeeds
    const ok = await rawReq({ method: "POST", path: "/api/info", headers: { Host: host, Origin: origin, "Content-Type": "application/json" }, body: "{}" });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.body).title, "M");

    // Oversized body is aborted/rejected without buffering unbounded data
    const huge = "a".repeat(1_100_000);
    let oversizedRejected = false;
    try {
      const r = await rawReq({ method: "POST", path: "/api/info", headers: { Host: host, Origin: origin, "Content-Type": "application/json" }, body: huge });
      oversizedRejected = r.status === 413;
    } catch {
      oversizedRejected = true; // req.destroy() closed the socket mid-upload
    }
    assert.ok(oversizedRejected, "oversized request rejected or destroyed");
  } finally {
    server.close();
  }
});

test("manifest schema: stock properties are closed and typed", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../hew-plugin.json", import.meta.url), "utf8"));
  for (const id of ["cut_list", "set_stock"]) {
    const cmd = manifest.contributes.commands.find((c: any) => c.id === id);
    const entry = cmd.params.properties.stock.additionalProperties;
    assert.equal(entry.additionalProperties, false, `${id} stock entry schema is closed`);
    assert.equal(entry.properties.kerf.minimum, 0);
    assert.equal(entry.properties.trim.minimum, 0);
    assert.equal(entry.properties.byThickness.additionalProperties.additionalProperties, false);
  }
});
