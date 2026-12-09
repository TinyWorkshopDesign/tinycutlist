// A model's own stock, kept as an attribute on the document: no Hew, a fake host.

import { test } from "node:test";
import assert from "node:assert/strict";
import { STOCK_KEY, STOCK_NS, layered, readModelStock, stockAnswer, stockForModel, writeModelStock } from "../../src/model-stock.ts";
import type { Command, TransactOptions } from "../../src/host/host.ts";
import type { CutList } from "../../src/cutlist/count.ts";
import type { Stock } from "../../src/cutlist/stock.ts";

/** Answers hew.attr.get on the document as Hew does, and records the transactions. */
function fakeHost(dicts: Record<string, Record<string, unknown>> = {}) {
  const sent: { commands: Command[]; options?: TransactOptions }[] = [];
  return {
    sent,
    async query(method: string, params: any): Promise<any> {
      assert.equal(method, "hew.attr.get");
      assert.equal(params.target, "document");
      return params.ns ? (dicts[params.ns] ? { [params.ns]: dicts[params.ns] } : {}) : dicts;
    },
    async transact(commands: Command[], options?: TransactOptions) {
      sent.push({ commands, options });
      return commands.map(() => ({}));
    },
  };
}

const birch = { kind: "sheet", sheets: [[2500, 1250]], trim: 10 } as Stock[string];
const pine = { kind: "bar", bars: [3000], trim: 10 } as Stock[string];

test("model stock: read from the plugin's namespace, null when the model has none", async () => {
  assert.equal(await readModelStock(fakeHost()), null);
  assert.equal(await readModelStock(fakeHost({ [STOCK_NS]: { other: 1 } })), null);
  assert.equal(await readModelStock(fakeHost({ [STOCK_NS]: { [STOCK_KEY]: [1, 2] } })), null);
  assert.deepEqual(await readModelStock(fakeHost({ [STOCK_NS]: { [STOCK_KEY]: { Birch: birch } } })), { Birch: birch });
});

test("model stock: saved and removed in one labelled step each", async () => {
  const h = fakeHost();
  await writeModelStock(h, { Birch: birch });
  await writeModelStock(h, null);
  assert.deepEqual(h.sent[0].commands, [{ method: "hew.attr.set", params: { target: "document", ns: STOCK_NS, key: STOCK_KEY, value: { Birch: birch } } }]);
  assert.equal(h.sent[0].options?.label, "TinyCutList stock");
  assert.deepEqual(h.sent[1].commands, [{ method: "hew.attr.delete", params: { target: "document", ns: STOCK_NS, key: STOCK_KEY } }]);
  assert.ok(!h.sent.some((t) => t.options?.dry_run), "a write is not a dry run");
});

test("model stock: lies over the global stock, material by material", () => {
  const global: Stock = { Birch: { ...birch, sheets: [[2800, 2070]] }, Pine: pine };
  assert.deepEqual(layered(global, null), global);
  assert.deepEqual(layered(global, { Birch: birch }), { Birch: birch, Pine: pine });
});

test("model stock: starts from the entries the model's materials use, the blade included, guesses left out", () => {
  const cutList = { parts: [{ material: "Birch" }, { material: null }], glueUps: [], open: [], lookAlike: [] } as unknown as CutList;
  const effective: Stock = {
    "*": { kerf: 3.2, sync: true } as unknown as Stock[string],
    Birch: birch,
    Pine: pine,
    "(no material)": { ...pine, guessed: true },
  };
  assert.deepEqual(stockForModel(effective, cutList), { "*": effective["*"], Birch: birch });
});

test("model stock: the window learns which entries the model keeps itself", () => {
  const global: Stock = { Birch: { ...birch, sheets: [[2800, 2070]] }, Pine: pine };
  assert.deepEqual(stockAnswer(global, null), { stock: global, inModel: false, modelKeys: [] });
  assert.deepEqual(stockAnswer(global, { Birch: birch }), { stock: { Birch: birch, Pine: pine }, inModel: true, modelKeys: ["Birch"] });
  assert.deepEqual(stockAnswer(global, {}), { stock: global, inModel: true, modelKeys: [] });
});
