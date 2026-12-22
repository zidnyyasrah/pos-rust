import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as pos from "./pos.ts";

const list: pos.Product[] = JSON.parse(readFileSync(new URL("../../data/products.json", import.meta.url), "utf8"));
const byId = new Map(list.map((p) => [p.id, p]));
const named = (n: string) => list.find((p) => p.name === n)!;

test("beli 5 ribu: customer pays exactly what they asked", () => {
  assert.equal(pos.rupiahToGrams(145000, 5000), 34);
  assert.equal(pos.gramsToRupiah(145000, 100), 14500);
  assert.equal(pos.gramsToRupiah(38000, 33), 1300);
  assert.equal(pos.gramsToRupiah(11500, 1), 100);
});

test("grosir price starts at its minimum quantity", () => {
  const p = named("Tepung Terigu Serbaguna 1 kg");
  assert.deepEqual([1, 11, 12, 23, 24].map((q) => pos.unitPrice(p, q)), [13500, 13500, 12900, 12900, 12500]);
});

test("cash suggestions are above the total and unique", () => {
  assert.deepEqual(pos.cashOptions(37500), [40000, 50000, 100000]);
  assert.deepEqual(pos.cashOptions(100000), []);
});

test("search finds aliases, all words, and barcodes", () => {
  const ix = pos.buildIndex(list);
  assert.equal(pos.search(ix, "lada")[0].cat, "bumbu");
  assert.equal(pos.search(ix, "1 kg terigu tinggi")[0].name, "Tepung Terigu Protein Tinggi 1 kg");
  assert.equal(pos.search(ix, list[4].barcode)[0].id, list[4].id);
  assert.deepEqual(pos.search(ix, "zzz"), []);
});

test("quantity prefix", () => {
  assert.deepEqual(pos.splitQty("3*ragi"), { qty: 3, query: "ragi" });
  assert.deepEqual(pos.splitQty("ragi"), { qty: 1, query: "ragi" });
  assert.equal(pos.splitQty("0*ragi").qty, 1);
});

test("receipt never exceeds the paper width", () => {
  const lines = list.map((p, i) => ({ key: i, id: p.id, qty: p.kind === "curah" ? 1250 : 24, total: p.kind === "curah" ? pos.gramsToRupiah(p.price, 1250) : undefined }));
  const text = pos.receipt({ no: "K1-0001", at: new Date(), lines, method: "Tunai", paid: 99_000_000 }, byId);
  for (const l of text.split("\n")) assert.ok(l.length <= 32, l);
});

test("search over 20,000 items stays under 30 ms", () => {
  const big = Array.from({ length: 20000 }, (_, i) => ({ ...list[i % list.length], id: i, name: `${list[i % list.length].name} ${i}` }));
  const ix = pos.buildIndex(big);
  pos.search(ix, "warm");
  const qs = ["t", "te", "tepung", "gula aren", "butter tawar 9", "xyz"];
  const worst = Math.max(...qs.map((q) => {
    const runs = Array.from({ length: 7 }, () => { const t = performance.now(); pos.search(ix, q); return performance.now() - t; });
    return runs.sort((a, b) => a - b)[3];
  }));
  console.log(`worst search over 20,000 items: ${worst.toFixed(1)} ms`);
  assert.ok(worst < 30);
});
