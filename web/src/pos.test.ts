import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as pos from "./pos.ts";

const list: pos.Product[] = JSON.parse(readFileSync(new URL("../../data/products.json", import.meta.url), "utf8"));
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
  assert.equal(pos.search(ix, "lada")[0].cat, "Bumbu dapur");
  assert.equal(pos.search(ix, "1 kg terigu tinggi")[0].name, "Tepung Terigu Protein Tinggi 1 kg");
  assert.equal(pos.search(ix, list[4].barcode!)[0].id, list[4].id);
  assert.deepEqual(pos.search(ix, "zzz"), []);
});

test("quantity prefix", () => {
  assert.deepEqual(pos.splitQty("3*ragi"), { qty: 3, query: "ragi" });
  assert.deepEqual(pos.splitQty("ragi"), { qty: 1, query: "ragi" });
  assert.equal(pos.splitQty("0*ragi").qty, 1);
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

test("average cost matches the server's examples", () => {
  const p = { ...list[0], stock: 100, cost: 10000 };
  assert.equal(pos.averageCost(p, 100, 1_200_000), 11000);
  assert.equal(pos.averageCost({ ...p, cost: 0 }, 16, 160_000), 10000);
  assert.equal(pos.averageCost({ ...named("Merica Butir"), cost: 0 }, 2500, 300_000), 120000);
});

test("amounts and expiry days", () => {
  assert.equal(pos.parseAmount("2,5"), 2.5);
  assert.ok(Number.isNaN(pos.parseAmount("dua")));
  assert.equal(pos.daysUntil("2027-03-01", new Date(2027, 1, 27, 23, 59)), 2);
  assert.equal(pos.daysUntil("2027-02-27", new Date(2027, 1, 27, 23, 59)), 0);
});
