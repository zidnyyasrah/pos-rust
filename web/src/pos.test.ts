import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bars, isEan13 } from "./barcode.ts";
import * as pos from "./pos.ts";
import * as scanner from "./scanner.ts";

const list: pos.Product[] = JSON.parse(readFileSync(new URL("../../data/products.json", import.meta.url), "utf8"));
const named = (n: string) => list.find((p) => p.name === n)!;

test("beli 5 ribu: customer pays exactly what they asked", () => {
  assert.equal(pos.rupiahToGrams(145000, 5000), 34);
  assert.equal(pos.gramsToRupiah(145000, 100), 14500);
  assert.equal(pos.gramsToRupiah(38000, 33), 1300);
  assert.equal(pos.gramsToRupiah(11500, 1), 100);
});

test("a weighed line keeps its price until that product's price changes", () => {
  assert.equal(pos.gramsToRupiah(145000, 34), 4900);
  assert.ok(pos.fairTotal(145000, 34, 5000), "5 ribu stays 5.000");
  assert.ok(pos.fairTotal(145000, 100, 14500));
  assert.ok(!pos.fairTotal(160000, 34, 5000));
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
  const odd = pos.buildIndex([{ ...list[0], alias: "Lada Hitam", barcode: "KM-12" }]);
  assert.ok(pos.search(odd, "lada").length && pos.search(odd, "km-12").length, "capitals do not matter");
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

test("discounts by line and for the whole sale", () => {
  const byId = new Map(list.map((p) => [p.id, p]));
  const lines: pos.Line[] = [{ key: 1, id: 1, qty: 2, off: { by: "rp", n: 2000 } }, { key: 2, id: 2, qty: 1 }];
  assert.deepEqual(pos.totals(lines, byId, { by: "rp", n: 3000 }), { full: 42500, whole: 3000, off: 5000, total: 37500 });
  assert.equal(pos.totals(lines, byId, { by: "pct", n: 10 }).whole, 4100);
  assert.equal(pos.offAmount(5550, { by: "pct", n: 100 }), 5550);
  assert.equal(pos.offAmount(5000, { by: "rp", n: 9000 }), 5000);
});

test("barcodes have valid shapes", () => {
  assert.ok(isEan13("2000000000015") && !isEan13("2000000000016"));
  assert.equal(bars("2000000000015")!.length, 95);
  assert.equal(bars("KM-12")!.length, 11 * 7 + 13);
  assert.equal(bars("kopi é"), null);
});

test("amounts and expiry days", () => {
  assert.equal(pos.parseAmount("2,5"), 2.5);
  assert.ok(Number.isNaN(pos.parseAmount("dua")));
  assert.deepEqual(["1.500", "1.250.000", "2.5", "0.125"].map((s) => pos.parseAmount(s)), [1500, 1250000, 2.5, 0.125]);
  const pcs = { kind: "pcs" as const }, loose = { kind: "curah" as const };
  assert.deepEqual([pos.parseStock(pcs, "1.500"), pos.parseStock(pcs, "2,5"), pos.parseStock(pcs, "")], [1500, NaN, 0]);
  assert.deepEqual([pos.parseStock(loose, "1.500"), pos.parseStock(loose, "2,5"), pos.parseStock(loose, "25")], [1500, 2500, 25000]);
  assert.equal(pos.daysUntil("2027-03-01", new Date(2027, 1, 27, 23, 59)), 2);
  assert.equal(pos.daysUntil("2027-02-27", new Date(2027, 1, 27, 23, 59)), 0);
});

test("a scan is told apart from typing", () => {
  const code = "8990000000013";
  // Times of n keys with the given gap, after a first moment.
  const keys = (from: number, n: number, gap: number) => Array.from({ length: n }, (_, i) => from + i * gap);
  assert.equal(scanner.scanStart(code, keys(0, 14, 5)), 0);
  const stalled = keys(0, 14, 5).map((t, i) => (i ? t + 90 : t));
  assert.equal(scanner.scanStart(code, stalled), 0, "the screen paused after the first digit");
  assert.equal(scanner.scanStart("200000" + code, [...keys(0, 6, 5), ...keys(95, 14, 5)]), 6, "an amount typed just before");
  assert.equal(scanner.scanStart("200000" + code, [...keys(0, 6, 120), ...keys(730, 14, 5)]), 6);
  assert.equal(scanner.scanStart("12345678", keys(0, 9, 5)), 0, "shop codes without a check digit");
  assert.equal(scanner.scanStart("10000000", keys(0, 9, 100)), -1, "ten million typed by hand");
  assert.equal(scanner.scanStart(code, keys(0, 14, 120)), -1);
});

test("weight typed the way a scale shows it", () => {
  assert.deepEqual(pos.kiloText("0,255"), { text: "0,255", grams: 255 });
  assert.deepEqual(pos.kiloText("1.", "."), { text: "1,", grams: 1000 });
  assert.deepEqual(pos.kiloText("2,5"), { text: "2,5", grams: 2500 });
  assert.deepEqual(pos.kiloText("0,2555"), { text: "0,255", grams: 255 });
  assert.deepEqual(pos.kiloText("0"), { text: "0", grams: 0 });
  for (const plain of ["250", "1.500", "1.5006", ""]) assert.equal(pos.kiloText(plain, "6"), null);
});
test("a percent discount within the limit needs nobody", () => {
  for (const full of [8500, 13500, 45300, 700]) assert.ok(pos.offAmount(full, { by: "pct", n: 10 }) <= pos.freeOff(full, 10), String(full));
  assert.equal(pos.freeOff(50000, 0), 0);
  assert.equal(pos.freeOff(50000, 10), 5000);
});

test("a barcode is found without its leading zeros", () => {
  const two = [{ ...list[0], id: 1, barcode: "12345678905" }, { ...list[0], id: 2, barcode: "8990000000013" }] as pos.Product[];
  assert.equal(pos.byBarcode(two, "012345678905")?.id, 1);
  assert.equal(pos.byBarcode(two, "0012345678905")?.id, 1);
  assert.equal(pos.byBarcode(two, "8990000000013")?.id, 2);
  assert.equal(pos.byBarcode(two, "8990000000020"), undefined);
});

test("a wholesale price is suggested only when it is close", () => {
  const p = { ...list[0], kind: "pcs", price: 13500, tiers: [{ min: 12, price: 12900 }, { min: 24, price: 12500 }] } as pos.Product;
  assert.deepEqual([1, 8, 9, 11, 12, 17, 18, 24].map((n) => pos.nearTier(p, n)?.min), [undefined, undefined, 12, 12, undefined, undefined, 24, undefined]);
  assert.equal(pos.nearTier({ ...p, tiers: [] }, 11), undefined);
});

test("the scanner test names what is wrong", () => {
  const keys = (n: number, gap: number) => Array.from({ length: n }, (_, i) => i * gap);
  const at = (code: string, gap = 8, enter = true) => scanner.judge(code, keys(code.length + 1, gap), enter);
  assert.equal(at("8990000000013")?.level, "ok");
  assert.equal(at("ABC-1234")?.level, "ok");
  assert.match(at("8990000000013", 8, false)!.text, /Enter/);
  assert.match(at("8990000000013", 120)!.text, /lambat/);
  assert.match(at("990000000013")!.text, /tidak cocok/);
  assert.match(at("*((!@#$%")!.text, /simbol/);
  assert.equal(at("12"), null);
});

test("price rounds end on prices people use", () => {
  assert.equal(pos.raise(13500, 5, true, 100), 14200);
  assert.equal(pos.raise(13500, 5, true, 500), 14500);
  assert.equal(pos.raise(10000, 7, true, 100), 10700); // no stray cent from the division
  assert.equal(pos.raise(13500, 1000, false, 500), 14500);
  assert.equal(pos.raise(13500, -10, true, 100), 12200);
  assert.equal(pos.raise(500, -500, false, 100), 0);
});
