import { createEffect, createMemo, createSignal, For, Index, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { createStore, unwrap } from "solid-js/store";
import { api, ApiError, approved, askPass, uid, type Boot, type Bundle, type Sale, type SaleIn, type Shift } from "./api.ts";
import { Art } from "./art.tsx";
import { findReceipt, printSale } from "./History.tsx";
import { setHelp } from "./keys.ts";
import { Paper } from "./Receipt.tsx";
import { takeScans } from "./scanner.ts";
import { buzz, clock, digits, message, Modal, Num, open, say, setToast, useBusy } from "./ui.tsx";
import {
  buildIndex, byBarcode, cashOptions, daysUntil, fairTotal, freeOff, gramsToRupiah, kiloText, lineTotal, nearTier, num, offAmount, rp, rupiahToGrams, search, splitQty, stockText, totals, unitPrice, weight,
  type Line, type Method, type Off, type Product,
} from "./pos.ts";

const PAGE = 60;
type Held = { at: number; lines: Line[]; off?: Off | null; name?: string };
type Saved = { lines: Line[]; off?: Off | null; name?: string; held: Held[]; key: string };
type Dialog = { is: "weigh"; p: Product; line?: Line } | { is: "pay" } | { is: "held" } | { is: "off" } | { is: "bundle"; b: Bundle } | { is: "done"; sale: Sale };

// The unpaid cart survives a reload or a crash. Paid sales live in the database.
const KEY = "pos-cart-v2";
/** Carts that would be left behind when the till closes. */
export function waitingCarts(): number {
  try {
    const s: Saved = JSON.parse(localStorage.getItem(KEY)!);
    return s.held.length + (s.lines.length ? 1 : 0);
  } catch {
    return 0;
  }
}
/** Puts a cancelled sale back in the cart, or on hold when someone else's cart is open. */
export function sellAgain(sale: Sale) {
  let s: Saved;
  try { s = JSON.parse(localStorage.getItem(KEY)!) ?? { lines: [], held: [], key: uid() }; } catch { s = { lines: [], held: [], key: uid() }; }
  let key = Math.max(0, ...s.lines.map((l) => l.key), ...s.held.flatMap((h) => h.lines.map((l) => l.key)));
  const lines: Line[] = sale.lines!.map((l) => ({ key: ++key, id: l.id, qty: l.qty, total: l.kind === "curah" ? l.total : undefined, off: l.disc ? { by: "rp", n: l.disc } : undefined }));
  const off: Off | null = sale.discount ? { by: "rp", n: sale.discount } : null;
  if (s.lines.length) s.held.push({ at: Date.now(), lines, off, name: `Ulang ${sale.no}` });
  else s = { ...s, lines, off, name: "", key: uid() };
  localStorage.setItem(KEY, JSON.stringify(s));
  say(s.lines === lines ? "Betulkan belanjaannya, lalu bayar lagi" : `Masih ada belanjaan lain. ${sale.no} ada di Ditahan.`);
}
function restore(ids: Map<number, Product>): Saved {
  try {
    const s: Saved = JSON.parse(localStorage.getItem(KEY)!);
    const known = (l: Line[]) => l.filter((x) => ids.has(x.id));
    return { lines: known(s.lines), off: s.off, name: s.name, held: s.held.map((h) => ({ ...h, lines: known(h.lines) })).filter((h) => h.lines.length), key: s.key };
  } catch {
    return { lines: [], held: [], key: uid() };
  }
}

/** Most shops ask either for rupiah or for grams, so start with what was used last. */
let weighBy: "rp" | "g" = "rp";
function Weigh(props: { p: Product; line?: Line; onClose: () => void; onSave: (qty: number, total: number) => void }) {
  // Remember which side was typed: "5 ribu" must stay exactly 5.000.
  const [by, setBy] = createSignal<"rp" | "g">(props.line ? "g" : weighBy);
  const [value, setValue] = createSignal(props.line?.qty ?? 0);
  const grams = () => (by() === "g" ? value() : rupiahToGrams(props.p.price, value()));
  const total = () => {
    if (by() === "rp") return value();
    // Reopening a "5 ribu" line and saving it unchanged must not reprice it.
    if (props.line?.total && value() === props.line.qty) return props.line.total;
    return gramsToRupiah(props.p.price, value());
  };
  const ok = () => grams() > 0 && grams() <= 1_000_000 && total() > 0;
  let input!: HTMLInputElement;
  const [kilo, setKilo] = createSignal("");
  const pick = (mode: "rp" | "g", v: number) => { setBy(mode); setKilo(""); setValue(v); input.focus(); };
  const type = (e: InputEvent & { currentTarget: HTMLInputElement }) => {
    const raw = e.currentTarget.value; // read once: the first change below redraws the box
    const k = by() === "g" ? kiloText(raw, e.data) : null;
    setKilo(k?.text ?? "");
    setValue(k ? k.grams : digits(raw));
    e.currentTarget.value = shown();
  };
  const shown = () => kilo() || (value() ? num(value()) : "");
  return (
    <Modal title={props.p.name} onClose={props.onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (ok()) { if (!props.line) weighBy = by(); props.onSave(grams(), total()); } }}>
        <p class="sub">{rp(props.p.price)}/kg, stok {stockText(props.p)}</p>
        <div class="seg">
          <button type="button" data-k={by() === "g" ? "F8" : undefined} aria-pressed={by() === "rp"} onClick={() => pick("rp", total())}>Beli pakai rupiah</button>
          <button type="button" data-k={by() === "rp" ? "F8" : undefined} aria-pressed={by() === "g"} onClick={() => pick("g", grams())}>Beli pakai berat</button>
        </div>
        <label class="big"><span>{by() === "rp" ? "Rp" : kilo() ? "kg" : "gram"}</span>
          <input id="weigh" ref={input} autofocus inputmode="decimal" autocomplete="off" placeholder="0" aria-label={by() === "rp" ? "Jumlah rupiah" : "Berat"} value={shown()} onInput={type} /></label>
        <Show when={by() === "g"}><p class="sub">Boleh juga dalam kg memakai koma, misalnya 0,25.</p></Show>
        <div class="chips even">
          <For each={by() === "rp" ? [2000, 5000, 10000, 20000, 50000] : [50, 100, 250, 500, 1000]}>
            {(v) => <button type="button" onClick={() => pick(by(), v)}>{by() === "rp" ? num(v) : weight(v)}</button>}
          </For>
        </div>
        <div class="answer" aria-live="polite">
          <span>{by() === "rp" ? "Timbang" : "Harga"}</span>
          <strong>{by() === "rp" ? weight(grams()) : rp(total())}</strong>
        </div>
        <Show when={grams() > props.p.stock}><p class="warn">Melebihi stok yang tercatat.</p></Show>
        <button class="go" disabled={!ok()}>{props.line ? "Simpan" : "Masukkan ke keranjang"}</button>
      </form>
    </Modal>
  );
}

function Pay(props: { total: number; prints: boolean; onClose: () => void; onPaid: (m: Method, paid: number) => Promise<void> }) {
  const [method, setMethod] = createSignal<Method>("Tunai");
  const [cash, setCash] = createSignal(0);
  const [busy, run] = useBusy();
  const cashy = () => method() === "Tunai";
  const ok = () => !cashy() || cash() >= props.total;
  let input: HTMLInputElement | undefined;
  let done!: HTMLButtonElement;
  const put = (v: number) => { setCash(v); input?.focus(); };
  // Enter must finish the sale, whichever method was picked last.
  const choose = (m: Method) => { setMethod(m); if (m === "Tunai") input?.focus(); else done.focus(); };
  onMount(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.repeat || busy()) return;
      if (e.key === "F9") { choose("Tunai"); put(props.total); }
      else if (e.key === "F8") choose("QRIS");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", keys);
    onCleanup(() => window.removeEventListener("keydown", keys));
  });
  return (
    <Modal title="Pembayaran" onClose={() => { if (!busy()) props.onClose(); }}>
      <form data-own onSubmit={(e) => { e.preventDefault(); if (ok()) run(() => props.onPaid(method(), cashy() ? cash() : props.total)); }}>
        <div class="due"><span>Total belanja</span><strong>{rp(props.total)}</strong></div>
        <div class="seg">
          <For each={["Tunai", "QRIS", "Transfer"] as Method[]}>
            {(m) => <button type="button" data-k={m === "Transfer" ? "F7" : undefined} aria-pressed={method() === m} onClick={() => choose(m)}>{m}<Show when={m === "QRIS"}> <kbd>F8</kbd></Show></button>}
          </For>
        </div>
        <Show when={cashy()} fallback={<p class="sub">Cek dulu uangnya sudah masuk, baru tekan tombol di bawah.</p>}>
          <Num big id="cash" ref={(e) => (input = e)} autofocus before="Rp" label="Uang diterima" placeholder="Uang diterima" value={cash()} onValue={setCash} />
          <div class="chips even">
            <button type="button" class="full" onClick={() => put(props.total)}>Uang pas <kbd>F9</kbd></button>
            <For each={cashOptions(props.total)}>{(v) => <button type="button" onClick={() => put(v)}>{num(v)}</button>}</For>
          </div>
          <div class="answer" aria-live="polite">
            <span>{cash() && !ok() ? "Kurang" : "Kembalian"}</span>
            <strong classList={{ short: !!cash() && !ok() }}>{rp(cash() ? Math.abs(cash() - props.total) : 0)}</strong>
          </div>
        </Show>
        <button ref={done} class="go" disabled={!ok() || busy()}>{cashy() ? props.prints ? "Selesai & cetak struk" : "Selesai" : `${method()} sudah masuk`}</button>
      </form>
    </Modal>
  );
}

function Discount(props: { lines: Line[]; byId: Map<number, Product>; off?: Off | null; onClose: () => void; onSave: (key: number, off: Off | null) => Promise<void> }) {
  const [key, setKey] = createSignal(0); // 0 is the whole sale
  const line = () => props.lines.find((l) => l.key === key());
  const now = () => (key() ? line()?.off : props.off) ?? null;
  const base = () => { const l = line(); return l ? lineTotal(props.byId.get(l.id)!, l) : totals(props.lines, props.byId).total; };
  const [by, setBy] = createSignal<Off["by"]>(now()?.by ?? "rp");
  const [n, setN] = createSignal(now()?.n ?? 0);
  const [busy, run] = useBusy();
  let input!: HTMLInputElement;
  const target = (k: number) => { setKey(k); setBy(now()?.by ?? "rp"); setN(now()?.n ?? 0); input.focus(); };
  const off = (): Off => ({ by: by(), n: by() === "pct" ? Math.min(n(), 100) : n() });
  return (
    <Modal title="Diskon" onClose={props.onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (n()) run(() => props.onSave(key(), off())); }}>
        <label class="field"><span>Untuk</span><select id="off-for" data-k="F6" aria-label="Diskon untuk" onChange={(e) => target(+e.currentTarget.value)}>
          <option value="0">Seluruh belanjaan</option>
          <For each={props.lines}>{(l) => <option value={l.key}>{props.byId.get(l.id)!.name}</option>}</For>
        </select></label>
        <div class="seg">
          <button type="button" data-k={by() === "pct" ? "F8" : undefined} aria-pressed={by() === "rp"} onClick={() => { setBy("rp"); setN(0); input.focus(); }}>Rupiah</button>
          <button type="button" data-k={by() === "rp" ? "F8" : undefined} aria-pressed={by() === "pct"} onClick={() => { setBy("pct"); setN(0); input.focus(); }}>Persen</button>
        </div>
        <Num big id="off" ref={(e) => (input = e)} autofocus before={by() === "rp" ? "Rp" : "%"} label="Besar diskon" value={n()} onValue={setN} />
        <div class="chips"><For each={by() === "rp" ? [1000, 2000, 5000, 10000] : [5, 10, 15, 20]}>{(v) => <button type="button" onClick={() => { setN(v); input.focus(); }}>{by() === "rp" ? num(v) : `${v}%`}</button>}</For></div>
        <div class="answer"><span>Dari {rp(base())} jadi</span><strong>{rp(base() - offAmount(base(), off()))}</strong></div>
        <div class="row">
          <Show when={now()}><button type="button" class="soft bad" data-k="Ctrl+Delete" onClick={() => run(() => props.onSave(key(), null))}>Hapus diskon</button></Show>
          <button class="go" disabled={!n() || busy()}>Pakai diskon</button>
        </div>
      </form>
    </Modal>
  );
}

function AddBundle(props: { b: Bundle; byId: Map<number, Product>; onClose: () => void; onAdd: (parts: { p: Product; qty: number }[]) => void }) {
  const [n, setN] = createSignal(1);
  const [skip, setSkip] = createSignal<number[]>([]);
  const parts = () => props.b.lines.filter((l) => props.byId.has(l.id)).map((l) => ({ p: props.byId.get(l.id)!, qty: l.qty * n() }));
  const chosen = () => parts().filter((x) => !skip().includes(x.p.id));
  const price = (x: { p: Product; qty: number }) => (x.p.kind === "curah" ? gramsToRupiah(x.p.price, x.qty) : unitPrice(x.p, x.qty) * x.qty);
  return (
    <Modal title={props.b.name} onClose={props.onClose}>
      <form onKeyDown={(e) => { const d = e.ctrlKey ? 0 : e.key === "+" ? 1 : e.key === "-" ? -1 : 0; if (d) { e.preventDefault(); setN(Math.max(1, Math.min(50, n() + d))); } }} onSubmit={(e) => { e.preventDefault(); if (chosen().length) props.onAdd(chosen()); }}>
        <div class="due"><span>Berapa resep</span><div class="qty tinted"><button type="button" aria-label="Kurangi" onClick={() => setN(Math.max(1, n() - 1))}>−</button><b>{n()}</b><button type="button" aria-label="Tambah" onClick={() => setN(Math.min(50, n() + 1))}>+</button></div></div>
        <ul class="docs">
          <For each={props.b.lines.filter((l) => props.byId.has(l.id))}>
            {(l) => {
              const x = () => ({ p: props.byId.get(l.id)!, qty: l.qty * n() });
              return <li><label class="check part"><input type="checkbox" checked onChange={(e) => setSkip((s) => (e.currentTarget.checked ? s.filter((i) => i !== l.id) : [...s, l.id]))} /><span class="grow">{x().p.name}<small classList={{ warn: x().p.stock < x().qty }}>{x().p.kind === "curah" ? weight(x().qty) : `${x().qty} ${x().p.unit}`}{x().p.stock < x().qty ? `, stok ${stockText(x().p)}` : ""}</small></span><b>{rp(price(x()))}</b></label></li>;
            }}
          </For>
        </ul>
        <div class="answer"><span>Jumlah</span><strong>{rp(chosen().reduce((s, x) => s + price(x), 0))}</strong></div>
        <button class="go" autofocus disabled={!chosen().length}>Masukkan ke keranjang</button>
      </form>
    </Modal>
  );
}

const BUNDLES = "@paket";
const POPULAR = "@laris";
const Bowl = () => (
  <svg viewBox="0 0 100 80" aria-hidden="true"><path d="M58 40L78 8" stroke="#8a5a2b" stroke-width="6" stroke-linecap="round" /><path d="M18 36h64q0 36-32 36T18 36z" fill="#fff" /><path d="M18 36h64l-1 8H19z" fill="#00804a" /><path d="M26 36q8-14 20-6 10-10 24 6z" fill="#f3dfa8" /></svg>
);
export function Sell(props: { boot: Boot; mayDiscount: boolean; products: Product[]; shift: Shift | null; onNew?: (code: string) => void; onReceipt: (id: number) => void; onProducts: (p: Product[]) => void; onRefresh: () => Promise<void> }) {
  const byId = createMemo(() => new Map(props.products.map((p) => [p.id, p])));
  const byCode = createMemo(() => new Map(props.products.filter((p) => p.barcode).map((p) => [p.barcode!, p])));
  const index = createMemo(() => buildIndex(props.products));
  const cats = createMemo(() => {
    const m = new Map<string, { first: Product; n: number }>();
    for (const p of props.products) { const c = m.get(p.cat); if (c) c.n++; else m.set(p.cat, { first: p, n: 1 }); }
    return [...m].map(([name, c]) => ({ name, ...c }));
  });
  const saved = untrack(() => restore(byId()));

  const [query, setQuery] = createSignal("");
  const [cat, setCat] = createSignal("");
  const [limit, setLimit] = createSignal(PAGE);
  const [mark, setMark] = createSignal(0); // counts recipe cards first, as on the screen
  const [browse, setBrowse] = createSignal(false); // the arrows are walking through the cards
  const [cart, setCart] = createStore({ lines: saved.lines });
  const [off, setOff] = createSignal<Off | null>(saved.off ?? null);
  const [buyer, setBuyer] = createSignal(saved.name ?? "");
  const [last, setLast] = createSignal<Sale | null>(null);
  const [held, setHeld] = createSignal<Held[]>(saved.held);
  // Names this cart to the server, so paying twice can never record two sales.
  const [saleKey, setSaleKey] = createSignal(saved.key);
  const [dialog, setDialog] = createSignal<Dialog | null>(null);
  const [touched, setTouched] = createSignal(0);
  const [cartOpen, setCartOpen] = createSignal(false);
  let searchBox!: HTMLInputElement;
  let cartList!: HTMLUListElement;
  let nextKey = Math.max(0, ...saved.lines.map((l) => l.key), ...saved.held.flatMap((h) => h.lines.map((l) => l.key))) + 1;

  // The grid follows the search box once per frame, so the burst of digits
  // from a scanner does not redraw it 13 times.
  const [settled, setSettled] = createSignal("");
  let frame = 0;
  createEffect(on(query, (q) => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => setSettled(q));
  }, { defer: true }));
  onCleanup(() => cancelAnimationFrame(frame));
  const parsed = createMemo(() => splitQty(settled()));
  const popular = createMemo(() => props.boot.popular.flatMap((id) => byId().get(id) ?? []));
  const hits = createMemo(() => (cat() !== POPULAR ? search(index(), parsed().query, cat()) : parsed().query.trim() ? search(index(), parsed().query) : popular()));
  // A product may vanish from the list while it is still in a cart.
  const lines = createMemo(() => cart.lines.filter((l) => byId().has(l.id)));
  const sums = createMemo(() => totals(lines(), byId(), off()));
  const total = () => sums().total;
  // Loose goods are one bag each, whatever they weigh.
  const pieces = () => lines().reduce((n, l) => n + (byId().get(l.id)!.kind === "curah" ? 1 : l.qty), 0);
  const bundleHits = createMemo(() => {
    const words = parsed().query.toLowerCase().split(/\s+/).filter(Boolean);
    return cat() === BUNDLES || (!cat() && words.length) ? props.boot.bundles.filter((b) => b.lines.length && words.every((w) => b.name.toLowerCase().includes(w))) : [];
  });
  const counts = createMemo(() => { const m = new Map<number, string>(); for (const l of lines()) m.set(l.id, byId().get(l.id)!.kind === "curah" ? weight(l.qty) : String(l.qty)); return m; });
  const as = <K extends Dialog["is"]>(k: K) => {
    const d = dialog();
    return d?.is === k ? (d as Extract<Dialog, { is: K }>) : undefined;
  };

  createEffect(on([settled, cat], () => { setLimit(PAGE); setMark(hits().length ? bundleHits().length : 0); setBrowse(false); }, { defer: true }));
  createEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ lines: cart.lines, off: off(), name: buyer(), held: held(), key: saleKey() }));
    } catch { /* storage may be off; the sale still works */ }
  });

  const copy = () => unwrap(cart.lines).map((l) => ({ ...l }));
  const show = (key: number) => {
    setTouched(key);
    queueMicrotask(() => cartList?.querySelector(`[data-key="${key}"]`)?.scrollIntoView({ block: "nearest" }));
  };
  const fresh = (ls: Line[], o: Off | null = null, name = "") => { setCart("lines", ls); setOff(o); setBuyer(name); setSaleKey(uid()); };

  const stale = (p: Product) => p.stock > 0 && !!p.expires && daysUntil(p.expires) < 0;
  function add(p: Product, qty = 1) {
    if (stale(p)) say(`Cek tanggal ${p.name}, ada yang sudah kedaluwarsa`);
    if (p.kind === "curah") return void setDialog({ is: "weigh", p });
    const i = cart.lines.findIndex((l) => l.id === p.id);
    if (i >= 0) {
      setCart("lines", i, "qty", (q) => Math.min(q + qty, 9999));
      show(cart.lines[i].key);
    } else {
      const key = nextKey++;
      setCart("lines", cart.lines.length, { key, id: p.id, qty });
      show(key);
    }
    if (cart.lines.find((l) => l.id === p.id)!.qty > p.stock) say(`Stok ${p.name} tercatat ${stockText(p)}`);
  }
  function remove(key: number) {
    const i = cart.lines.findIndex((l) => l.key === key);
    const line = { ...unwrap(cart.lines)[i] };
    const sale = saleKey();
    const had = { off: off(), name: buyer() };
    setCart("lines", (ls) => ls.filter((l) => l.key !== key));
    // The next customer must not inherit this one's discount or name.
    const last = !cart.lines.length;
    if (last) { setOff(null); setBuyer(""); }
    // Puts back this one line, keeping whatever was added meanwhile.
    const undo = () => {
      if (saleKey() !== sale) return say("Belanjaan itu sudah selesai");
      if (last && !cart.lines.length) { setOff(had.off); setBuyer(had.name); }
      const again = line.total === undefined ? cart.lines.findIndex((l) => l.id === line.id) : -1;
      if (again >= 0) setCart("lines", again, "qty", (n) => Math.min(n + line.qty, 9999));
      else setCart("lines", (ls) => [...ls.slice(0, i), line, ...ls.slice(i)]);
    };
    say(`${byId().get(line.id)!.name} dihapus`, { name: "Batalkan", run: undo });
  }
  const now = (): Held => ({ at: Date.now(), lines: copy(), off: off(), name: buyer() });
  function empty() {
    const old = now();
    fresh([]);
    searchBox.focus();
    say("Keranjang dikosongkan", { name: "Batalkan", run: () => (cart.lines.length ? setHeld((h) => [...h, old]) : fresh(old.lines, old.off, old.name)) });
  }
  function drop(h: Held) {
    setHeld((all) => all.filter((x) => x !== h));
    say("Belanjaan ditahan dihapus", { name: "Batalkan", run: () => setHeld((all) => [...all, h]) });
  }
  const setQty = (key: number, qty: number) =>
    qty < 1 ? remove(key) : setCart("lines", (l) => l.key === key, "qty", Math.min(qty, 9999));

  function hold() {
    if (!cart.lines.length) return;
    setHeld((h) => [...h, now()]);
    fresh([]);
    setCartOpen(false);
    say("Belanjaan ditahan", { name: "Beri nama", run: () => { setDialog({ is: "held" }); queueMicrotask(() => document.querySelector<HTMLElement>(".held li:last-child input")?.focus()); } });
  }
  function resume(h: Held) {
    const current = now();
    setHeld((all) => all.filter((x) => x !== h).concat(current.lines.length ? [current] : []));
    fresh(h.lines, h.off, h.name);
    setDialog(null);
    if (current.lines.length) say("Belanjaan tadi ikut ditahan");
  }
  function addBundle(parts: { p: Product; qty: number }[]) {
    for (const { p, qty } of parts) {
      if (p.kind === "pcs") add(p, qty);
      else setCart("lines", cart.lines.length, { key: nextKey++, id: p.id, qty, total: gramsToRupiah(p.price, qty) });
    }
    setDialog(null);
    setCat("");
    setQuery("");
    searchBox.focus();
  }
  async function discount(key: number, o: Off | null) {
    // Try it on a copy first: someone may have to approve it.
    const next = copy().map((l) => (l.key === key ? { ...l, off: o ?? undefined } : l));
    const whole = key ? off() : o;
    const t = totals(next, byId(), whole);
    const needs = !props.mayDiscount && t.off > freeOff(t.full, props.boot.shop.free_discount);
    if (o && needs && !(await askPass("discount", t.off))) return;
    if (key) setCart("lines", (l) => l.key === key, "off", o ?? undefined);
    else setOff(o);
    setDialog(null);
    searchBox.focus();
  }
  async function paid(method: Method, amount: number) {
    const sold = lines().map((l) => ({ id: l.id, qty: l.qty, total: l.total, disc: offAmount(lineTotal(byId().get(l.id)!, l), l.off) }));
    let sale: Sale;
    try {
      const body: SaleIn = { key: saleKey(), lines: sold, discount: sums().whole, total: total(), method, paid: amount };
      sale = await approved("discount", sums().off, () => api<Sale>("POST", "/sales", body));
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e;
      // Prices changed since this screen loaded: show the new total and ask again.
      await props.onRefresh();
      setCart("lines", (ls) => ls.filter((l) => byId().has(l.id)).map((l) => {
        // "5 ribu" stays 5.000 unless the price of that very product changed.
        const perKg = byId().get(l.id)!.price;
        return l.total && !fairTotal(perKg, l.qty, l.total) ? { ...l, total: gramsToRupiah(perKg, l.qty) } : l;
      }));
      setDialog(null);
      throw new Error(`${message(e)}. Keranjang sudah diperbarui, cek total lalu bayar lagi.`);
    }
    fresh([]);
    setCartOpen(false);
    setLast(sale);
    setDialog({ is: "done", sale });
    // In the background; the cashier carries on.
    if (auto() || method === "Tunai") printSale(sale.id, method === "Tunai", auto());
    const minus = new Map<number, number>();
    for (const l of sold) minus.set(l.id, (minus.get(l.id) ?? 0) + l.qty);
    props.onProducts(props.products.map((p) => (minus.has(p.id) ? { ...p, stock: p.stock - minus.get(p.id)! } : p)));
  }
  const auto = () => props.boot.shop.auto_print !== false;
  const pay = () => { if (lines().length) setDialog({ is: "pay" }); };
  const clearSearch = () => { setQuery(""); searchBox.focus(); };

  /** Adds the card at this place, or opens it when it is a recipe. */
  function take(at: number, qty = 1) {
    const recipe = bundleHits()[at], p = hits()[at - bundleHits().length];
    if (recipe) setDialog({ is: "bundle", b: recipe });
    else if (p) add(p, qty);
    return !!p;
  }
  const catNames = () => ["", ...(popular().length ? [POPULAR] : []), ...(props.boot.bundles.some((b) => b.lines.length) ? [BUNDLES] : []), ...cats().map((c) => c.name)];
  function nextCat(d: number) {
    const all = catNames();
    setCat(all[Math.max(0, Math.min(all.length - 1, all.indexOf(cat()) + d))]);
    document.querySelector(".cats [aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  const chosen = () => lines().find((l) => l.key === touched()) ?? lines().at(-1);
  function chooseLine(d: number) {
    const ls = lines();
    if (ls.length) show(ls[Math.max(0, Math.min(ls.length - 1, ls.indexOf(chosen()!) + d))].key);
  }
  /** Lets the amount of the chosen cart line be typed. */
  function amend() {
    const l = chosen();
    if (!l) return;
    show(l.key);
    if (byId().get(l.id)!.kind === "curah") return setDialog({ is: "weigh", p: byId().get(l.id)!, line: { ...unwrap(l) } });
    cartList.querySelector<HTMLInputElement>(`[data-key="${l.key}"] input`)?.focus();
  }
  function onSearchKey(e: KeyboardEvent) {
    if (e.key.length === 1) return void setBrowse(false);
    setSettled(query()); // act on what is typed now, not on the last frame
    const list = hits(), recipes = bundleHits(), n = recipes.length + list.length;
    if (e.ctrlKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); return chooseLine(e.key === "ArrowDown" ? 1 : -1); }
    if (e.altKey || e.ctrlKey) return;
    if (e.key === "PageDown" || e.key === "PageUp") { e.preventDefault(); return nextCat(e.key === "PageDown" ? 1 : -1); }
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || (browse() && (e.key === "ArrowLeft" || e.key === "ArrowRight"))) {
      e.preventDefault();
      if (!n) return;
      const start = !browse() && !query();
      const wide = getComputedStyle(document.querySelector(".grid")!).gridTemplateColumns.split(" ").length;
      const by = { ArrowDown: wide, ArrowUp: -wide, ArrowLeft: -1, ArrowRight: 1 }[e.key]!;
      setBrowse(true);
      if (start) setMark(0);
      else {
        // Down with nothing below goes to the next card, so two results are one key apart.
        const to = mark() + by;
        setMark((m) => (to >= n ? Math.min(n - 1, m + 1) : to < 0 ? Math.max(0, m - 1) : to));
        if (mark() >= recipes.length + limit()) setLimit((l) => l + PAGE);
      }
      document.querySelector(".card.mark")?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && !query().trim() && browse()) {
      e.preventDefault();
      take(mark());
    } else if (e.key === "Enter" && query().trim()) {
      e.preventDefault();
      const { qty, query: q } = parsed();
      if (!q.trim() && !browse()) return; // "3*" alone does not say three of what
      const p = byCode().get(q.trim());
      if (p) add(p, qty);
      else if (!take(mark(), qty)) return;
      setQuery("");
    }
  }

  // An undo button only works while this page is here.
  onCleanup(() => setToast((t) => (t?.act ? null : t)));
  onMount(() => {
    if (!open()) searchBox.focus();
    onCleanup(takeScans((code, before) => {
      if (as("done")) setDialog(null); // the next customer is already here
      if (open()) { buzz(); return say("Selesaikan dulu jendela ini, lalu scan lagi"); }
      const p = byCode().get(code) ?? byBarcode(props.products, code);
      setQuery("");
      if (p) add(p, /^\d{1,4}\*$/.test(before.trim()) ? splitQty(before).qty : 1);
      else if (/^29\d{11}$/.test(code)) findReceipt(code).then((id) => say("Ini barcode struk belanja", { name: "Buka transaksinya", run: () => props.onReceipt(id) }), (e) => { buzz(); say(message(e)); });
      else {
        buzz();
        say(`Barcode ${code} belum terdaftar`, props.onNew && { name: "Tambah barang", run: () => props.onNew!(code) });
      }
    }));
    const keys = (e: KeyboardEvent) => {
      const plain = e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.altKey && !e.metaKey;
      if (plain && as("done")) { setDialog(null); return searchBox.focus(); } // typing starts the next sale
      if (e.key === "F7" && last() && (!open() || as("done"))) { e.preventDefault(); return printSale(last()!.id, false); }
      if (open()) return;
      const idle = !query() && (e.target === searchBox || !(e.target instanceof HTMLInputElement));
      if (e.ctrlKey && e.key === "Delete") {
        const at = (e.target as HTMLElement).closest<HTMLElement>(".cart li");
        if (at) remove(+at.dataset.key!);
        else if (lines().length) empty();
        searchBox.focus();
      } else if (e.target === document.body && /^(Arrow|Page)/.test(e.key)) { searchBox.focus(); onSearchKey(e); }
      else if (!e.ctrlKey && idle && lines().length && (e.key === "+" || e.key === "-" || e.key === "Delete")) {
        const l = chosen()!;
        if (e.key === "Delete") remove(l.key);
        else if (byId().get(l.id)!.kind === "pcs") setQty(l.key, l.qty + (e.key === "+" ? 1 : -1));
        else setDialog({ is: "weigh", p: byId().get(l.id)!, line: { ...unwrap(l) } });
        show(l.key);
      } else if (e.key === "Escape") { setBrowse(false); clearSearch(); }
      else if (e.key === "F2") searchBox.focus();
      else if (e.key === "F3") amend();
      else if (e.key === "F4" && !e.altKey) hold();
      else if (e.key === "F6") { if (lines().length) setDialog({ is: "off" }); }
      else if (e.key === "F8") setDialog({ is: "held" });
      else if (e.key === "F9") pay();
      else {
        // Typing anywhere goes to the search box.
        if (plain && !(e.target instanceof HTMLInputElement)) searchBox.focus();
        return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", keys);
    onCleanup(() => window.removeEventListener("keydown", keys));
  });
  // Opening the till leaves the cashier ready to scan.
  createEffect(on(() => props.shift?.id, (id) => { if (id) queueMicrotask(() => searchBox.focus()); }, { defer: true }));

  return (
    <div class="sell" classList={{ "cart-open": cartOpen() }}>
      <nav class="cats" aria-label="Kategori">
        <button aria-current={!cat() ? "true" : undefined} onClick={() => { setCat(""); searchBox.focus(); }}>
          <span class="dot all"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="8" r="3.5" /><circle cx="16" cy="8" r="3.5" /><circle cx="8" cy="16" r="3.5" /><circle cx="16" cy="16" r="3.5" /></svg></span>Semua
        </button>
        <Show when={popular().length}>
          <button aria-current={cat() === POPULAR ? "true" : undefined} onClick={() => { setCat(POPULAR); searchBox.focus(); }}><span class="dot hot"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.700 5.600 6.100.8-4.500 4.300 1.100 6.100L12 16.900 6.600 19.800l1.100-6.100L3.200 9.400l6.100-.8z" /></svg></span>Sering laku</button>
        </Show>
        <Show when={props.boot.bundles.some((b) => b.lines.length)}>
          <button aria-current={cat() === BUNDLES ? "true" : undefined} onClick={() => { setCat(BUNDLES); searchBox.focus(); }}><span class="dot recipe"><Bowl /></span>Paket resep</button>
        </Show>
        <For each={cats()}>
          {(c) => (
            <button aria-current={cat() === c.name ? "true" : undefined} onClick={() => { setCat(c.name); searchBox.focus(); }}>
              <span class="dot" style={{ "--c": c.first.color }}><Art p={c.first} /></span>{c.name}
            </button>
          )}
        </For>
      </nav>

      <main class="shelf">
        <div class="search">
          <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="M13 13l4.500 4.5" /></svg>
          <input id="search" ref={searchBox} value={query()} onInput={(e) => setQuery(e.currentTarget.value)} onKeyDown={onSearchKey}
            placeholder="Cari barang atau scan barcode" aria-label="Cari barang atau scan barcode" autocomplete="off" spellcheck={false} />
          <Show when={query()}><button class="x" aria-label="Hapus pencarian" onClick={clearSearch}>×</button></Show>
        </div>
        <Show when={hits().length || bundleHits().length} fallback={
          <div class="none"><p>{props.products.length ? "Barang tidak ditemukan." : "Belum ada barang. Tambahkan di halaman Barang."}</p>
            <Show when={cat()}><button class="link" onClick={() => setCat("")}>Cari di semua barang</button></Show></div>}>
          <div class="grid">
            <For each={bundleHits()}>
              {(b, i) => <button class="card" classList={{ mark: (!!query() || browse()) && mark() === i() }} onClick={() => setDialog({ is: "bundle", b })}><span class="tile recipe"><Bowl /></span><span class="name">{b.name}</span><span class="meta">{b.lines.length} bahan</span></button>}
            </For>
            <For each={hits().slice(0, limit())}>
              {(p, i) => (
                <button class="card" classList={{ mark: (!!query() || browse()) && mark() === i() + bundleHits().length, empty: p.stock <= 0 }} onClick={() => add(p, parsed().qty)}>
                  <span class="tile" style={{ "--c": p.color }}>
                    <Art p={p} />
                    <Show when={counts().get(p.id)}>{(n) => <span class="count">{n()}</span>}</Show>
                    <Show when={stale(p)}><span class="stale">Cek tanggal</span></Show>
                  </span>
                  <span class="name">{p.name}</span>
                  <span class="price">{rp(p.price)}<Show when={p.kind === "curah"}><small>/kg</small></Show></span>
                  <Show when={p.stock > 0 && p.tiers[0]} fallback={<span class="meta" classList={{ low: p.stock <= 0 }}>{p.stock > 0 ? `Stok ${stockText(p)}` : "Stok habis"}</span>}>
                    {(t) => <span class="promo">{num(t().price)} mulai {t().min}</span>}
                  </Show>
                </button>
              )}
            </For>
          </div>
          <Show when={hits().length > limit()}><button class="soft more" onClick={() => setLimit((n) => n + PAGE)}>Tampilkan lagi</button></Show>
        </Show>
      </main>

      <aside class="cart" aria-label="Keranjang">
        <div class="cart-head">
          <h2>{buyer() || "Keranjang"}</h2>
          <Show when={lines().length}><button class="link" onClick={empty}>Kosongkan</button></Show>
          <button class="link" classList={{ waiting: held().length > 0 }} onClick={() => setDialog({ is: "held" })}>Ditahan ({held().length}) <kbd>F8</kbd></button>
          <button class="x close" aria-label="Tutup keranjang" onClick={() => setCartOpen(false)}>×</button>
        </div>
        <Show when={lines().length} fallback={
          <div class="none"><svg viewBox="0 0 80 64" aria-hidden="true"><path d="M8 26h64l-7 28q-1 5-6 5H21q-5 0-6-5z" fill="#cfe5d6" /><path d="M24 26L34 8M56 26L46 8" stroke="#8fbfa1" stroke-width="5" stroke-linecap="round" /><path d="M30 36v14M40 36v14M50 36v14" stroke="#fff" stroke-width="4" stroke-linecap="round" /></svg>
            <p>Scan barcode, ketik nama, atau pilih barang.</p><button class="link" onClick={() => setHelp(true)}>Tombol cepat <kbd>F1</kbd></button></div>}>
          <ul ref={cartList}>
            <For each={lines()}>
              {(l) => {
                const p = () => byId().get(l.id) ?? ({ name: "", price: 0, tiers: [], kind: "pcs" } as unknown as Product);
                const price = () => unitPrice(p(), l.qty);
                return (
                  <li data-key={l.key} classList={{ fresh: touched() === l.key }}>
                    <div class="l-name">{p().name}</div>
                    <div class="l-total">{rp(lineTotal(p(), l) - offAmount(lineTotal(p(), l), l.off))}</div>
                    <div class="l-price">{rp(price())}{p().kind === "curah" ? "/kg" : ""}<Show when={price() < p().price}><em>Grosir</em></Show><Show when={l.off}><em>Diskon {num(offAmount(lineTotal(p(), l), l.off))}</em></Show><Show when={nearTier(p(), l.qty)}>{(t) => <span class="near">Tambah {t().min - l.qty} lagi, jadi {rp(t().price)}</span>}</Show></div>
                    <Show when={p().kind === "pcs"} fallback={<button class="w" aria-label={`Ubah berat ${p().name}`} onClick={() => setDialog({ is: "weigh", p: p(), line: { ...unwrap(l) } })}>{weight(l.qty)}</button>}>
                      <div class="qty">
                        <button aria-label={`Kurangi ${p().name}`} onClick={() => setQty(l.key, l.qty - 1)}>−</button>
                        <input inputmode="numeric" aria-label={`Jumlah ${p().name}`} value={l.qty} onFocus={(e) => e.currentTarget.select()}
                          onKeyDown={(e) => { if (e.key === "Enter") searchBox.focus(); }}
                          onChange={(e) => { const n = digits(e.currentTarget.value); if (n) setQty(l.key, n); e.currentTarget.value = String(l.qty); }} />
                        <button aria-label={`Tambah ${p().name}`} onClick={() => setQty(l.key, l.qty + 1)}>+</button>
                      </div>
                    </Show>
                    <button class="x" aria-label={`Hapus ${p().name}`} onClick={() => remove(l.key)}>×</button>
                  </li>
                );
              }}
            </For>
          </ul>
        </Show>
        <footer>
          <Show when={last()}>{(x) => <button class="last" onClick={() => setDialog({ is: "done", sale: x() })}><span>Transaksi tadi</span><b>{x().method === "Tunai" ? `Kembalian ${rp(x().paid - x().total)}` : `${x().method} ${rp(x().total)}`}</b></button>}</Show>
          <div class="off-row"><button class="link" disabled={!lines().length} onClick={() => setDialog({ is: "off" })}>{sums().whole ? "Ubah diskon" : "Beri diskon"} <kbd>F6</kbd></button><Show when={sums().whole}><b>−{num(sums().whole)}</b></Show></div>
          <div class="sum"><span>Total<Show when={lines().length}><small> {num(pieces())} barang</small></Show></span><strong>{rp(total())}</strong></div>
          <div class="acts">
            <button class="soft hold" disabled={!lines().length} onClick={hold}>Tahan <kbd>F4</kbd></button>
            <button class="go" disabled={!lines().length} onClick={pay}>Bayar <kbd>F9</kbd></button>
          </div>
        </footer>
      </aside>

      <button class="peek" onClick={() => setCartOpen(true)}><span>Keranjang ({lines().length})</span><strong>{rp(total())}</strong></button>

      <Show when={as("weigh")} keyed>
        {(d) => <Weigh p={d.p} line={d.line} onClose={() => setDialog(null)} onSave={(qty, t) => {
          const key = d.line?.key ?? nextKey++;
          if (d.line) setCart("lines", (l) => l.key === key, { qty, total: t });
          else setCart("lines", cart.lines.length, { key, id: d.p.id, qty, total: t });
          setDialog(null);
          show(key);
          searchBox.focus();
        }} />}
      </Show>
      <Show when={as("off")}><Discount lines={lines()} byId={byId()} off={off()} onClose={() => setDialog(null)} onSave={discount} /></Show>
      <Show when={as("bundle")} keyed>{(d) => <AddBundle b={d.b} byId={byId()} onClose={() => setDialog(null)} onAdd={addBundle} />}</Show>
      <Show when={as("pay")}><Pay prints={auto()} total={total()} onClose={() => setDialog(null)} onPaid={paid} /></Show>
      <Show when={as("held")}>
        <Modal wide title="Belanjaan ditahan" onClose={() => setDialog(null)}>
          <Show when={held().length} fallback={<p class="pad sub">Tidak ada yang ditahan. Tekan Tahan saat pembeli masih mau ambil barang lain.</p>}>
            <ul class="rows pad held">
              <Index each={held()}>
                {(h) => (
                  <li>
                    <button onClick={() => resume(h())}>
                      <span>{clock(h().at)}</span>
                      <span class="grow"><Show when={h().name}><b>{h().name}</b></Show><small>{h().lines.map((l) => byId().get(l.id)?.name ?? "").join(", ")}</small></span>
                      <strong>{rp(totals(h().lines, byId(), h().off).total)}</strong>
                    </button>
                    <input aria-label="Nama pembeli" placeholder="Nama pembeli" maxlength="30" autocomplete="off" value={h().name ?? ""}
                      onInput={(e) => { const old = h(), name = e.currentTarget.value; setHeld((all) => all.map((x) => (x === old ? { ...x, name } : x))); }}
                      onKeyDown={(e) => { if (e.key === "Enter") { setDialog(null); searchBox.focus(); } }} />
                    <button class="x" aria-label="Hapus belanjaan ini" onClick={() => drop(h())}>×</button>
                  </li>
                )}
              </Index>
            </ul>
          </Show>
        </Modal>
      </Show>
      <Show when={as("done")} keyed>
        {({ sale }) => (
          <Modal title="Transaksi selesai" wide onClose={() => { setDialog(null); searchBox.focus(); }}>
            <div class="done">
              <div>
                <span>{sale.method === "Tunai" ? "Kembalian" : `Dibayar ${sale.method}`}</span>
                <strong>{rp(sale.method === "Tunai" ? sale.paid - sale.total : sale.total)}</strong>
                <Show when={sale.method === "Tunai"}><p>Total {rp(sale.total)}, uang diterima {rp(sale.paid)}</p></Show>
                <Show when={props.boot.shop.virtual}><p class="sub">Printer virtual: struk hanya tampil di layar. Pilih printer di Pengaturan.</p></Show>
                <button class="go" autofocus onClick={() => { setDialog(null); searchBox.focus(); }}>Transaksi baru</button>
                <button class="soft" onClick={() => printSale(sale.id, false)}>{auto() ? "Cetak struk lagi" : "Cetak struk"} <kbd>F7</kbd></button>
                <p class="sub">Atau langsung scan barang pembeli berikutnya.</p>
              </div>
              <Paper rows={sale.receipt!} />
            </div>
          </Modal>
        )}
      </Show>
    </div>
  );
}
