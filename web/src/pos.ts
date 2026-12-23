// Selling rules. No UI here, so every rule can be tested on its own.
// Money is whole rupiah, weight is whole grams.

export type Product = {
  id: number;
  barcode: string | null;
  name: string;
  cat: string;
  /** pcs: price per piece. curah (loose): price per kilogram. */
  kind: "pcs" | "curah";
  price: number;
  /** Kept by the server; not shown anywhere. */
  cost: number;
  unit: string;
  /** Pieces, or grams for loose goods. */
  stock: number;
  tiers: { min: number; price: number }[];
  shape: string;
  color: string;
  label: string;
  alias: string;
  /** Version of the uploaded photo, 0 for none. */
  photo: number;
  /** Reorder at or below this; 0 lets recent sales decide. */
  min_stock: number;
  /** Net weight of one piece in grams, 0 when unknown. */
  grams: number;
  /** Nearest expiry date still in stock, as 2027-03-01. */
  expires: string | null;
};

/** qty is pieces, or grams for loose goods. total is set for loose goods only. */
export type Line = { key: number; id: number; qty: number; total?: number; off?: Off };
/** A discount, in rupiah or percent. Percent follows when the amount changes. */
export type Off = { by: "rp" | "pct"; n: number };
export type Method = "Tunai" | "QRIS" | "Transfer";

const nf = new Intl.NumberFormat("id-ID");
export const num = (n: number) => nf.format(n);
export const rp = (n: number) => (n < 0 ? "−Rp" : "Rp") + nf.format(Math.abs(n));
export const amountText = (p: Product, n: number) => (p.kind === "curah" ? `${nf.format(n / 1000)} kg` : `${nf.format(n)} ${p.unit}`);
export const stockText = (p: Product) => amountText(p, p.stock);

/**
 * People type 2,5 or 2.5 for two and a half, but 1.500 pieces or grams is
 * fifteen hundred. Only kilograms have three decimals. Unclear is NaN, blank is 0.
 */
export function parseAmount(s: string, kg = false) {
  const t = s.trim();
  return Number(!kg && /^[1-9]\d{0,2}(\.\d{3})+$/.test(t) ? t.replaceAll(".", "") : t.replace(",", "."));
}
/**
 * Scales show kilograms, so 0,255 typed as grams means 255 grams. Gives the text to
 * keep and its grams, or null when it is plain grams. `typed` is the key just pressed.
 */
export function kiloText(raw: string, typed?: string | null): { text: string; grams: number } | null {
  if (typed === ".") raw = raw.replace(/^(\d{1,3})\.$/, "$1,"); // other dots are thousands
  const m = /^(\d{0,3}),(\d*)$/.exec(raw);
  if (!m) return raw === "0" ? { text: "0", grams: 0 } : null;
  const text = `${m[1]},${m[2].slice(0, 3)}`;
  return { text, grams: +m[1] * 1000 + +m[2].slice(0, 3).padEnd(3, "0") };
}
/** Typed stock as it is kept: grams for loose goods, whole pieces for the rest. */
export function parseStock(p: Pick<Product, "kind">, s: string) {
  if (p.kind === "curah") return Math.round(parseAmount(s, true) * 1000);
  const n = parseAmount(s);
  return Number.isInteger(n) ? n : NaN;
}

const localDay = (d: string) => { const [y, m, day] = d.split("-").map(Number); return new Date(y, m - 1, day); };
export function daysUntil(date: string, now = new Date()) {
  return Math.round((localDay(date).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86400000);
}
export const dayText = (date: string) => localDay(date).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
export const weight = (g: number) =>
  g < 1000 ? `${g} g` : `${nf.format(g / 1000)} kg`;

/** Customer asks for grams: price rounds to the nearest Rp100, never below it. */
export const gramsToRupiah = (perKg: number, g: number) =>
  g > 0 ? Math.max(100, Math.round((perKg * g) / 1000 / 100) * 100) : 0;
/** Customer asks for rupiah: they pay exactly that, grams follow. */
export const rupiahToGrams = (perKg: number, r: number) => Math.round((r * 1000) / perKg);

/** Whether a weighed line still has a right price: typed as weight, or as rupiah. The same check as sell.rs. */
export const fairTotal = (perKg: number, g: number, total: number) => total === gramsToRupiah(perKg, g) || g === rupiahToGrams(perKg, total);

export function unitPrice(p: Product, qty: number) {
  let price = p.price;
  for (const t of p.tiers) if (qty >= t.min) price = t.price;
  return price;
}
export const lineTotal = (p: Product, l: Line) => l.total ?? unitPrice(p, l.qty) * l.qty;

/** Percent discounts round to Rp100; no discount is larger than the price. */
export const offAmount = (base: number, o?: Off | null) =>
  o ? Math.min(base, o.by === "pct" ? Math.round((base * o.n) / 10000) * 100 : o.n) : 0;

/** Largest discount a cashier may give alone. Rounds up to Rp100, as a percent discount may too. */
export const freeOff = (full: number, percent: number) => Math.ceil((full * Math.min(Math.max(percent, 0), 100)) / 10000) * 100;

export function totals(lines: Line[], byId: Map<number, Product>, off?: Off | null) {
  let full = 0, net = 0;
  for (const l of lines) {
    const p = byId.get(l.id);
    if (!p) continue;
    const t = lineTotal(p, l);
    full += t;
    net += t - offAmount(t, l.off);
  }
  const whole = offAmount(net, off);
  return { full, whole, off: full - net + whole, total: net - whole };
}

/** The next wholesale price when the buyer is only a few pieces away from it. */
export function nearTier(p: Product, qty: number) {
  const now = unitPrice(p, qty);
  return p.tiers.filter((t) => t.min > qty && t.price < now && (t.min - qty) * 4 <= t.min).sort((a, b) => a.min - b.min)[0];
}

/** Notes a customer is likely to hand over for this total. */
export function cashOptions(total: number) {
  const next = [5000, 10000, 20000, 50000, 100000].map((n) => Math.ceil(total / n) * n);
  return [...new Set(next)].filter((n) => n > total).sort((a, b) => a - b).slice(0, 4);
}

/** Excel and some scanners drop or add zeros in front of a barcode. */
export function byBarcode(list: Iterable<Product>, code: string): Product | undefined {
  const bare = (s: string) => (/^\d{8,}$/.test(s) ? s.replace(/^0+/, "") : s);
  let near: Product | undefined;
  for (const p of list) {
    if (p.barcode === code) return p;
    if (p.barcode && !near && bare(p.barcode) === bare(code)) near = p;
  }
  return near;
}

export type Index = { p: Product; name: string; text: string }[];
export const buildIndex = (list: Product[]): Index =>
  list.map((p) => {
    const name = p.name.toLowerCase();
    return { p, name, text: ` ${name} ${p.alias} ${p.barcode ?? ""}`.toLowerCase() };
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

/** A new price from an old one: `by` percent or rupiah more (or less), rounded up to a price people use. */
export const raise = (price: number, by: number, percent: boolean, step: number) => Math.ceil((percent ? (price * (100 + by)) / 100 : price + by) / step) * step;
