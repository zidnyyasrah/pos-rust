import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { createStore, unwrap } from "solid-js/store";
import { api, ApiError, uid, type Boot, type Sale, type SaleIn, type Shift } from "./api.ts";
import { Art } from "./art.tsx";
import { printSale } from "./History.tsx";
import { takeScans } from "./scanner.ts";
import { clock, digits, message, Modal, Num, open, say, useBusy } from "./ui.tsx";
import {
  buildIndex, cashOptions, daysUntil, gramsToRupiah, lineTotal, num, rp, rupiahToGrams, search, splitQty, stockText, unitPrice, weight,
  type Line, type Method, type Product,
} from "./pos.ts";

const PAGE = 60;
type Held = { at: number; lines: Line[] };
type Saved = { lines: Line[]; held: Held[]; key: string };
type Dialog = { is: "weigh"; p: Product; line?: Line } | { is: "pay" } | { is: "held" } | { is: "done"; sale: Sale };

// The unpaid cart survives a reload or a crash. Paid sales live in the database.
const KEY = "pos-cart-v2";
function restore(ids: Map<number, Product>): Saved {
  try {
    const s: Saved = JSON.parse(localStorage.getItem(KEY)!);
    const known = (l: Line[]) => l.filter((x) => ids.has(x.id));
    return { lines: known(s.lines), held: s.held.map((h) => ({ ...h, lines: known(h.lines) })).filter((h) => h.lines.length), key: s.key };
  } catch {
    return { lines: [], held: [], key: uid() };
  }
}

function Weigh(props: { p: Product; line?: Line; onClose: () => void; onSave: (qty: number, total: number) => void }) {
  // Remember which side was typed: "5 ribu" must stay exactly 5.000.
  const [by, setBy] = createSignal<"rp" | "g">(props.line ? "g" : "rp");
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
  const pick = (mode: "rp" | "g", v: number) => { setBy(mode); setValue(v); input.focus(); };
  return (
    <Modal title={props.p.name} onClose={props.onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (ok()) props.onSave(grams(), total()); }}>
        <p class="sub">{rp(props.p.price)}/kg, stok {stockText(props.p)}</p>
        <div class="seg">
          <button type="button" aria-pressed={by() === "rp"} onClick={() => pick("rp", total())}>Beli pakai rupiah</button>
          <button type="button" aria-pressed={by() === "g"} onClick={() => pick("g", grams())}>Beli pakai berat</button>
        </div>
        <Num big id="weigh" ref={(e) => (input = e)} autofocus before={by() === "rp" ? "Rp" : "gram"} label={by() === "rp" ? "Jumlah rupiah" : "Berat dalam gram"} value={value()} onValue={setValue} />
        <div class="chips">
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

function Pay(props: { total: number; onClose: () => void; onPaid: (m: Method, paid: number) => Promise<void> }) {
  const [method, setMethod] = createSignal<Method>("Tunai");
  const [cash, setCash] = createSignal(0);
  const [busy, run] = useBusy();
  const cashy = () => method() === "Tunai";
  const ok = () => !cashy() || cash() >= props.total;
  let input: HTMLInputElement | undefined;
  const put = (v: number) => { setCash(v); input?.focus(); };
  return (
    <Modal title="Pembayaran" onClose={() => { if (!busy()) props.onClose(); }}>
      <form onSubmit={(e) => { e.preventDefault(); if (ok()) run(() => props.onPaid(method(), cashy() ? cash() : props.total)); }}>
        <div class="due"><span>Total belanja</span><strong>{rp(props.total)}</strong></div>
        <div class="seg">
          <For each={["Tunai", "QRIS", "Transfer"] as Method[]}>
            {(m) => <button type="button" aria-pressed={method() === m} onClick={() => { setMethod(m); input?.focus(); }}>{m}</button>}
          </For>
        </div>
        <Show when={cashy()} fallback={<p class="sub">Cek dulu uangnya sudah masuk, baru tekan tombol di bawah.</p>}>
          <Num big id="cash" ref={(e) => (input = e)} autofocus before="Rp" label="Uang diterima" placeholder="Uang diterima" value={cash()} onValue={setCash} />
          <div class="chips">
            <button type="button" onClick={() => put(props.total)}>Uang pas</button>
            <For each={cashOptions(props.total)}>{(v) => <button type="button" onClick={() => put(v)}>{num(v)}</button>}</For>
          </div>
          <div class="answer" aria-live="polite">
            <span>{cash() && !ok() ? "Kurang" : "Kembalian"}</span>
            <strong classList={{ short: !!cash() && !ok() }}>{rp(cash() ? Math.abs(cash() - props.total) : 0)}</strong>
          </div>
        </Show>
        <button class="go" disabled={!ok() || busy()}>{cashy() ? "Selesai & cetak struk" : `${method()} sudah masuk`}</button>
      </form>
    </Modal>
  );
}

export function Sell(props: { boot: Boot; products: Product[]; shift: Shift | null; onProducts: (p: Product[]) => void; onRefresh: () => Promise<void> }) {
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
  const [mark, setMark] = createSignal(0);
  const [cart, setCart] = createStore({ lines: saved.lines });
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
  const hits = createMemo(() => search(index(), parsed().query, cat()));
  // A product may vanish from the list while it is still in a cart.
  const lines = createMemo(() => cart.lines.filter((l) => byId().has(l.id)));
  const sum = (ls: Line[]) => ls.reduce((s, l) => { const p = byId().get(l.id); return s + (p ? lineTotal(p, l) : 0); }, 0);
  const total = createMemo(() => sum(lines()));
  const counts = createMemo(() => { const m = new Map<number, string>(); for (const l of lines()) m.set(l.id, byId().get(l.id)!.kind === "curah" ? weight(l.qty) : String(l.qty)); return m; });
  const as = <K extends Dialog["is"]>(k: K) => {
    const d = dialog();
    return d?.is === k ? (d as Extract<Dialog, { is: K }>) : undefined;
  };

  createEffect(on([settled, cat], () => { setLimit(PAGE); setMark(0); }, { defer: true }));
  createEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ lines: cart.lines, held: held(), key: saleKey() }));
    } catch { /* storage may be off; the sale still works */ }
  });

  const copy = () => unwrap(cart.lines).map((l) => ({ ...l }));
  const show = (key: number) => {
    setTouched(key);
    queueMicrotask(() => cartList?.querySelector(`[data-key="${key}"]`)?.scrollIntoView({ block: "nearest" }));
  };
  const fresh = (ls: Line[]) => { setCart("lines", ls); setSaleKey(uid()); };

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
    const before = copy();
    const name = byId().get(before.find((l) => l.key === key)!.id)!.name;
    setCart("lines", (ls) => ls.filter((l) => l.key !== key));
    say(`${name} dihapus`, { name: "Batalkan", run: () => setCart("lines", before) });
  }
  const setQty = (key: number, qty: number) =>
    qty < 1 ? remove(key) : setCart("lines", (l) => l.key === key, "qty", Math.min(qty, 9999));

  function hold() {
    if (!cart.lines.length) return;
    setHeld((h) => [...h, { at: Date.now(), lines: copy() }]);
    fresh([]);
    setCartOpen(false);
    say("Belanjaan ditahan");
  }
  function resume(h: Held) {
    const current = copy();
    setHeld((all) => all.filter((x) => x !== h).concat(current.length ? [{ at: Date.now(), lines: current }] : []));
    fresh(h.lines);
    setDialog(null);
    if (current.length) say("Belanjaan tadi ikut ditahan");
  }
  async function paid(method: Method, amount: number) {
    const sold = lines().map(({ id, qty, total }) => ({ id, qty, total }));
    let sale: Sale;
    try {
      sale = await api<Sale>("POST", "/sales", { key: saleKey(), lines: sold, total: total(), method, paid: amount } satisfies SaleIn);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e;
      // Prices changed since this screen loaded: show the new total and ask again.
      await props.onRefresh();
      setCart("lines", (ls) => ls.filter((l) => byId().has(l.id)).map((l) => (l.total ? { ...l, total: gramsToRupiah(byId().get(l.id)!.price, l.qty) } : l)));
      setDialog(null);
      throw new Error(`${message(e)}. Keranjang sudah diperbarui, cek total lalu bayar lagi.`);
    }
    fresh([]);
    setCartOpen(false);
    setDialog({ is: "done", sale });
    printSale(sale.id, method === "Tunai"); // in the background; the cashier carries on
    const minus = new Map<number, number>();
    for (const l of sold) minus.set(l.id, (minus.get(l.id) ?? 0) + l.qty);
    props.onProducts(props.products.map((p) => (minus.has(p.id) ? { ...p, stock: p.stock - minus.get(p.id)! } : p)));
  }
  const pay = () => { if (lines().length) setDialog({ is: "pay" }); };
  const clearSearch = () => { setQuery(""); searchBox.focus(); };

  function onSearchKey(e: KeyboardEvent) {
    if (e.key.length === 1) return;
    setSettled(query()); // act on what is typed now, not on the last frame
    const list = hits();
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setMark((m) => Math.max(0, Math.min(Math.min(list.length, limit()) - 1, m + (e.key === "ArrowDown" ? 1 : -1))));
      document.querySelector(".card.mark")?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && query().trim()) {
      e.preventDefault();
      const { qty, query: q } = parsed();
      const p = byCode().get(q.trim()) ?? list[mark()];
      if (!p) return;
      add(p, qty);
      setQuery("");
    }
  }

  onMount(() => {
    if (!open()) searchBox.focus();
    onCleanup(takeScans((code, before) => {
      if (open()) return say("Selesaikan dulu jendela ini, lalu scan lagi");
      const p = byCode().get(code);
      setQuery("");
      if (p) add(p, /^\d{1,4}\*$/.test(before.trim()) ? splitQty(before).qty : 1);
      else say(`Barcode ${code} belum terdaftar`);
    }));
    const keys = (e: KeyboardEvent) => {
      if (open()) return;
      if (e.key === "Escape") clearSearch();
      else if (e.key === "F2") searchBox.focus();
      else if (e.key === "F4" && !e.altKey) hold();
      else if (e.key === "F8") setDialog({ is: "held" });
      else if (e.key === "F9") pay();
      else {
        // Typing anywhere goes to the search box.
        if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.altKey && !e.metaKey && !(e.target instanceof HTMLInputElement)) searchBox.focus();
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
        <Show when={hits().length} fallback={
          <div class="none"><p>{props.products.length ? "Barang tidak ditemukan." : "Belum ada barang. Tambahkan di halaman Barang."}</p>
            <Show when={cat()}><button class="link" onClick={() => setCat("")}>Cari di semua barang</button></Show></div>}>
          <div class="grid">
            <For each={hits().slice(0, limit())}>
              {(p, i) => (
                <button class="card" classList={{ mark: !!query() && mark() === i(), empty: p.stock <= 0 }} onClick={() => add(p, parsed().qty)}>
                  <span class="tile" style={{ "--c": p.color }}>
                    <Art p={p} />
                    <Show when={counts().get(p.id)}>{(n) => <span class="count">{n()}</span>}</Show>
                    <Show when={stale(p)}><span class="stale">Cek tanggal</span></Show>
                  </span>
                  <span class="name">{p.name}</span>
                  <span class="price">{rp(p.price)}<Show when={p.kind === "curah"}><small>/kg</small></Show></span>
                  <Show when={p.tiers[0]} fallback={<span class="meta" classList={{ low: p.stock <= 0 }}>{p.stock > 0 ? `Stok ${stockText(p)}` : "Stok habis"}</span>}>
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
          <h2>Keranjang</h2>
          <button class="link" onClick={() => setDialog({ is: "held" })}>Ditahan ({held().length}) <kbd>F8</kbd></button>
          <button class="x close" aria-label="Tutup keranjang" onClick={() => setCartOpen(false)}>×</button>
        </div>
        <Show when={lines().length} fallback={
          <div class="none"><svg viewBox="0 0 80 64" aria-hidden="true"><path d="M8 26h64l-7 28q-1 5-6 5H21q-5 0-6-5z" fill="#cfe5d6" /><path d="M24 26L34 8M56 26L46 8" stroke="#8fbfa1" stroke-width="5" stroke-linecap="round" /><path d="M30 36v14M40 36v14M50 36v14" stroke="#fff" stroke-width="4" stroke-linecap="round" /></svg>
            <p>Scan barcode, ketik nama, atau pilih barang.</p></div>}>
          <ul ref={cartList}>
            <For each={lines()}>
              {(l) => {
                const p = () => byId().get(l.id) ?? ({ name: "", price: 0, tiers: [], kind: "pcs" } as unknown as Product);
                const price = () => unitPrice(p(), l.qty);
                return (
                  <li data-key={l.key} classList={{ fresh: touched() === l.key }}>
                    <div class="l-name">{p().name}</div>
                    <div class="l-total">{rp(lineTotal(p(), l))}</div>
                    <div class="l-price">{rp(price())}{p().kind === "curah" ? "/kg" : ""}<Show when={price() < p().price}><em>Grosir</em></Show></div>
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
          <div class="sum"><span>Total</span><strong>{rp(total())}</strong></div>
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
      <Show when={as("pay")}><Pay total={total()} onClose={() => setDialog(null)} onPaid={paid} /></Show>
      <Show when={as("held")}>
        <Modal title="Belanjaan ditahan" onClose={() => setDialog(null)}>
          <Show when={held().length} fallback={<p class="pad sub">Tidak ada yang ditahan. Tekan Tahan saat pembeli masih mau ambil barang lain.</p>}>
            <ul class="rows pad">
              <For each={held()}>
                {(h) => (
                  <li><button onClick={() => resume(h)}>
                    <span>{clock(h.at)}</span>
                    <span class="grow"><small>{h.lines.map((l) => byId().get(l.id)?.name ?? "").join(", ")}</small></span>
                    <strong>{rp(sum(h.lines))}</strong>
                  </button></li>
                )}
              </For>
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
              </div>
              <pre class="paper">{sale.receipt}</pre>
            </div>
          </Modal>
        )}
      </Show>
    </div>
  );
}
