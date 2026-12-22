// Selling rules. No UI here, so every rule can be tested on its own.
// Money is whole rupiah, weight is whole grams.

export type Product = {
  id: number;
  barcode: string;
  name: string;
  cat: string;
  /** pcs: price per piece. curah (loose): price per kilogram. */
  kind: "pcs" | "curah";
  price: number;
  unit: string;
  stock: number;
  tiers: { min: number; price: number }[];
  shape: string;
  color: string;
  label: string;
  alias: string;
};

/** qty is pieces, or grams for loose goods. total is set for loose goods only. */
export type Line = { key: number; id: number; qty: number; total?: number };
export type Method = "Tunai" | "QRIS" | "Transfer";
export type Sale = { no: string; at: Date; lines: Line[]; method: Method; paid: number };

const nf = new Intl.NumberFormat("id-ID");
export const num = (n: number) => nf.format(n);
export const rp = (n: number) => "Rp" + nf.format(n);
export const weight = (g: number) =>
  g < 1000 ? `${g} g` : `${nf.format(g / 1000)} kg`;

/** Customer asks for grams: price rounds to the nearest Rp100, never below it. */
export const gramsToRupiah = (perKg: number, g: number) =>
  g > 0 ? Math.max(100, Math.round((perKg * g) / 1000 / 100) * 100) : 0;
/** Customer asks for rupiah: they pay exactly that, grams follow. */
export const rupiahToGrams = (perKg: number, r: number) => Math.round((r * 1000) / perKg);

export function unitPrice(p: Product, qty: number) {
  let price = p.price;
  for (const t of p.tiers) if (qty >= t.min) price = t.price;
  return price;
}
export const lineTotal = (p: Product, l: Line) => l.total ?? unitPrice(p, l.qty) * l.qty;

/** Notes a customer is likely to hand over for this total. */
export function cashOptions(total: number) {
  const next = [5000, 10000, 20000, 50000, 100000].map((n) => Math.ceil(total / n) * n);
  return [...new Set(next)].filter((n) => n > total).sort((a, b) => a - b).slice(0, 4);
}

export type Index = { p: Product; name: string; text: string }[];
export const buildIndex = (list: Product[]): Index =>
  list.map((p) => {
    const name = p.name.toLowerCase();
    return { p, name, text: ` ${name} ${p.alias} ${p.barcode}` };
  });

/** Every word must match; names that start with the query come first. */
export function search(index: Index, query: string, cat = ""): Product[] {
  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const buckets: Product[][] = [[], [], []];
  for (const row of index) {
    if (cat && row.p.cat !== cat) continue;
    let rank = 1;
    for (const w of words) {
      const at = row.text.indexOf(w);
      if (at < 0) { rank = -1; break; }
      if (row.text[at - 1] !== " ") rank = 2;
    }
    if (rank < 0) continue;
    buckets[row.name.startsWith(q) ? 0 : rank].push(row.p);
  }
  return buckets.flat();
}

/** "3*terigu" means three of them. */
export function splitQty(input: string): { qty: number; query: string } {
  const m = /^\s*(\d{1,4})\s*\*\s*(.*)$/.exec(input);
  return m && +m[1] > 0 ? { qty: +m[1], query: m[2] } : { qty: 1, query: input };
}

/** Plain text for a 58 mm printer, 32 characters wide. */
export function receipt(sale: Sale, products: Map<number, Product>, width = 32) {
  const mid = (s: string) => " ".repeat(Math.max(0, (width - s.length) >> 1)) + s;
  const pair = (a: string, b: string) => a + " ".repeat(Math.max(1, width - a.length - b.length)) + b;
  const rule = "-".repeat(width);
  const d = sale.at;
  const two = (n: number) => String(n).padStart(2, "0");
  const out = [
    mid("TOKO BUMBU"),
    mid("Bumbu & Bahan Kue"),
    rule,
    pair(`${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}`, `${two(d.getHours())}:${two(d.getMinutes())}`),
    pair(sale.no, "Kasir 1"),
    rule,
  ];
  let total = 0;
  for (const l of sale.lines) {
    const p = products.get(l.id)!;
    const t = lineTotal(p, l);
    total += t;
    for (let s = p.name; s; s = s.slice(width)) out.push(s.slice(0, width));
    out.push(
      p.kind === "curah"
        ? pair(`  ${weight(l.qty)} (${num(p.price)}/kg)`, num(t))
        : pair(`  ${l.qty} x ${num(unitPrice(p, l.qty))}`, num(t)),
    );
  }
  out.push(rule, pair("TOTAL", rp(total)), pair(sale.method, num(sale.paid)));
  if (sale.method === "Tunai") out.push(pair("Kembalian", num(sale.paid - total)));
  out.push(rule, mid("Terima kasih"));
  return out.join("\n");
}
