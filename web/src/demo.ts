// Stands in for the Rust server in the clickable preview only. Nothing is kept.
import type { Boot, Sale, SaleIn, Settings, Shift } from "./api.ts";
import { ApiError } from "./api.ts";
import { lineTotal, num, unitPrice, type Product } from "./pos.ts";

const products: Product[] = JSON.parse(document.getElementById("products")!.textContent!).map((p: Product) => ({ ...p, cost: Math.round((p.price * 0.85) / 100) * 100, photo: 0 }));
const sales: Sale[] = [];
let shift: Shift | null = null;
const shop: Settings["shop"] = {
  name: "Toko Bumbu", address: "Bumbu & Bahan Kue", footer: "Terima kasih", backup_dir: "",
  printer: { kind: "virtual", target: "", baud: 9600, paper: 58, cut: true, drawer: true, pin: 0, pulse: 100 },
};
const only = () => { throw new ApiError(400, "Hanya bisa di program aslinya, bukan di contoh ini"); };

function receipt(s: Sale, lines: SaleIn["lines"]) {
  const W = 32;
  const mid = (t: string) => " ".repeat(Math.max(0, (W - t.length) >> 1)) + t;
  const pair = (a: string, b: string) => a + " ".repeat(Math.max(1, W - a.length - b.length)) + b;
  const rule = "-".repeat(W);
  const d = new Date(s.at), two = (n: number) => String(n).padStart(2, "0");
  return [
    mid(shop.name), mid(shop.address), rule,
    pair(`${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}`, `${two(d.getHours())}:${two(d.getMinutes())}`),
    pair(s.no, s.cashier), rule,
    ...lines.flatMap((l) => {
      const p = products.find((p) => p.id === l.id)!;
      const left = p.kind === "curah" ? `  ${num(l.qty)} g (${num(p.price)}/kg)` : `  ${l.qty} x ${num(unitPrice(p, l.qty))}`;
      return [p.name, pair(left, num(lineTotal(p, { key: 0, ...l })))];
    }),
    rule, pair("TOTAL", "Rp" + num(s.total)), pair(s.method, num(s.paid)),
    ...(s.method === "Tunai" ? [pair("Kembalian", num(s.paid - s.total))] : []), rule, mid(shop.footer),
  ].join("\n");
}

export function demo(method: string, path: string, body: any): unknown {
  const [, what, a, b] = path.split("?")[0].split("/");
  const at = `${method} ${what}${a && isNaN(+a) ? "/" + a : ""}${b ? "/" + b : ""}`;
  const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));
  switch (at) {
    case "GET boot": return copy({ setup: false, register: 1, shift, products, shop: { name: shop.name, virtual: true } } satisfies Boot);
    case "GET products": return copy(products);
    case "GET shift": return copy(shift);
    case "POST shift/open":
      if (!body.cashier.trim()) throw new ApiError(400, "Isi nama kasir dan modal awal");
      shift = { id: 1, cashier: body.cashier, opened_at: Date.now(), opening: body.opening, closed_at: null, counted: null, cash: 0, qris: 0, transfer: 0, count: 0, expected: body.opening, moves: [] };
      return copy(shift);
    case "POST shift/move":
      shift!.moves.push({ at: Date.now(), ...body }); shift!.expected += body.amount;
      return copy(shift);
    case "POST shift/close": { const s = { ...shift!, closed_at: Date.now(), counted: body.counted }; shift = null; return s; }
    case "POST sales": {
      const s = body as SaleIn;
      const sale: Sale = { id: sales.length + 1, no: `K1-${String(sales.length + 1).padStart(6, "0")}`, at: Date.now(), method: s.method, total: s.total, paid: s.paid, voided_at: null, void_reason: null, cashier: shift!.cashier, items: s.lines.map((l) => products.find((p) => p.id === l.id)!.name).join(", ") };
      sale.receipt = receipt(sale, s.lines);
      for (const l of s.lines) products.find((p) => p.id === l.id)!.stock -= l.qty;
      shift!.count++;
      if (s.method === "Tunai") { shift!.cash += s.total; shift!.expected += s.total; } else if (s.method === "QRIS") shift!.qris += s.total; else shift!.transfer += s.total;
      sales.unshift(sale);
      return copy(sale);
    }
    case "GET sales": return a ? copy(sales.find((s) => s.id === +a)) : copy(sales);
    case "POST sales/print": case "POST printer/test": return { virtual: true };
    case "PUT products": {
      const p = body as Product;
      if (!p.name.trim() || p.price <= 0) throw new ApiError(400, "Isi nama dan harga");
      const i = products.findIndex((x) => x.id === p.id);
      const saved = { ...p, id: p.id || Math.max(...products.map((x) => x.id)) + 1, shape: p.shape || (p.kind === "curah" ? "heap" : "pouch"), color: p.color || "#3f8f5a", label: p.label || p.name.split(" ")[0].toUpperCase().slice(0, 10) };
      if (i < 0) products.push(saved); else products[i] = saved;
      return copy(saved);
    }
    case "DELETE products": products.splice(products.findIndex((p) => p.id === +a), 1); return {};
    case "GET settings": return { shop: copy(shop), samples: products.length, printers: ["Contoh Printer Thermal"], ports: ["COM3"], backup: null, folder: "(contoh)", windows: true, autostart: false } satisfies Settings;
    case "PUT settings": Object.assign(shop, body); return {};
    default: return only();
  }
}
