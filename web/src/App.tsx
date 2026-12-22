import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import { createStore, unwrap } from "solid-js/store";
import { Art } from "./art.tsx";
import { listenScanner } from "./scanner.ts";
import {
  buildIndex, cashOptions, gramsToRupiah, lineTotal, num, receipt, rp, rupiahToGrams, search, splitQty, unitPrice, weight,
  type Line, type Method, type Product, type Sale,
} from "./pos.ts";

const CATS: [string, string][] = [
  ["", "Semua barang"], ["tepung", "Tepung"], ["gula", "Gula & pemanis"], ["lemak", "Mentega & minyak"],
  ["susu", "Susu, santan & keju"], ["pengembang", "Ragi & pengembang"], ["cokelat", "Cokelat & isian"],
  ["pewarna", "Pewarna & pasta"], ["bumbu", "Bumbu dapur"], ["kemasan", "Kemasan & alat"],
];
const PAGE = 60;
const digits = (s: string) => +s.replace(/\D/g, "").slice(0, 9);

type Held = { at: number; lines: Line[] };
type Saved = { lines: Line[]; held: Held[]; seq: number };
type Dialog = { is: "weigh"; p: Product; line?: Line } | { is: "pay" } | { is: "held" } | { is: "done"; sale: Sale };

const KEY = "pos-draft-v1";
function restore(ids: Map<number, Product>): Saved {
  try {
    const s: Saved = JSON.parse(localStorage.getItem(KEY)!);
    const known = (l: Line[]) => l.filter((x) => ids.has(x.id));
    return { lines: known(s.lines), held: s.held.map((h) => ({ ...h, lines: known(h.lines) })), seq: s.seq };
  } catch {
    return { lines: [], held: [], seq: 1 };
  }
}

function Modal(props: { title: string; onClose: () => void; children: JSX.Element; wide?: boolean }) {
  let box!: HTMLDivElement;
  const back = document.activeElement as HTMLElement | null;
  onMount(() => (box.querySelector<HTMLElement>("[autofocus]") ?? box).focus());
  onCleanup(() => back?.focus?.());
  const trap = (e: KeyboardEvent) => {
    if (e.key !== "Tab") return;
    const all = [...box.querySelectorAll<HTMLElement>("button:not(:disabled), input")];
    const edge = e.shiftKey ? all[0] : all.at(-1);
    if (document.activeElement === edge || document.activeElement === box) {
      e.preventDefault();
      (e.shiftKey ? all.at(-1) : all[0])?.focus();
    }
  };
  return (
    <div class="veil" onPointerDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div class="modal" classList={{ wide: props.wide }} role="dialog" aria-modal="true" aria-label={props.title} tabindex="-1" ref={box} onKeyDown={trap}>
        <header><h2>{props.title}</h2><button class="x" aria-label="Tutup" onClick={props.onClose}>×</button></header>
        {props.children}
      </div>
    </div>
  );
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
  const ok = () => grams() > 0 && total() > 0;
  let input!: HTMLInputElement;
  const pick = (mode: "rp" | "g", v: number) => { setBy(mode); setValue(v); input.focus(); };
  return (
    <Modal title={props.p.name} onClose={props.onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (ok()) props.onSave(grams(), total()); }}>
        <p class="sub">{rp(props.p.price)}/kg, stok {num(props.p.stock)} kg</p>
        <div class="seg">
          <button type="button" aria-pressed={by() === "rp"} onClick={() => pick("rp", total())}>Beli pakai rupiah</button>
          <button type="button" aria-pressed={by() === "g"} onClick={() => pick("g", grams())}>Beli pakai berat</button>
        </div>
        <label class="big">
          <span>{by() === "rp" ? "Rp" : "gram"}</span>
          <input id="weigh" ref={input} autofocus inputmode="numeric" autocomplete="off" placeholder="0"
            aria-label={by() === "rp" ? "Jumlah rupiah" : "Berat dalam gram"}
            value={value() ? num(value()) : ""} onInput={(e) => { setValue(digits(e.currentTarget.value)); e.currentTarget.value = value() ? num(value()) : ""; }} />
        </label>
        <div class="chips">
          <For each={by() === "rp" ? [2000, 5000, 10000, 20000, 50000] : [50, 100, 250, 500, 1000]}>
            {(v) => <button type="button" onClick={() => pick(by(), v)}>{by() === "rp" ? rp(v) : weight(v)}</button>}
          </For>
        </div>
        <div class="answer" aria-live="polite">
          <span>{by() === "rp" ? "Timbang" : "Harga"}</span>
          <strong>{by() === "rp" ? weight(grams()) : rp(total())}</strong>
        </div>
        <Show when={grams() > props.p.stock * 1000}><p class="warn">Melebihi stok yang tercatat.</p></Show>
        <button class="go" disabled={!ok()}>{props.line ? "Simpan" : "Masukkan ke keranjang"}</button>
      </form>
    </Modal>
  );
}

function Pay(props: { total: number; onClose: () => void; onPaid: (m: Method, paid: number) => void }) {
  const [method, setMethod] = createSignal<Method>("Tunai");
  const [cash, setCash] = createSignal(0);
  const cashy = () => method() === "Tunai";
  const ok = () => !cashy() || cash() >= props.total;
  let input: HTMLInputElement | undefined;
  return (
    <Modal title="Pembayaran" onClose={props.onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (ok()) props.onPaid(method(), cashy() ? cash() : props.total); }}>
        <div class="due"><span>Total belanja</span><strong>{rp(props.total)}</strong></div>
        <div class="seg">
          <For each={["Tunai", "QRIS", "Transfer"] as Method[]}>
            {(m) => <button type="button" aria-pressed={method() === m} onClick={() => { setMethod(m); input?.focus(); }}>{m}</button>}
          </For>
        </div>
        <Show when={cashy()} fallback={<p class="sub">Cek dulu uangnya sudah masuk, baru tekan tombol di bawah.</p>}>
          <label class="big">
            <span>Rp</span>
            <input id="cash" ref={input} autofocus inputmode="numeric" autocomplete="off" placeholder="Uang diterima" aria-label="Uang diterima"
              value={cash() ? num(cash()) : ""} onInput={(e) => { setCash(digits(e.currentTarget.value)); e.currentTarget.value = cash() ? num(cash()) : ""; }} />
          </label>
          <div class="chips">
            <button type="button" onClick={() => { setCash(props.total); input?.focus(); }}>Uang pas</button>
            <For each={cashOptions(props.total)}>{(v) => <button type="button" onClick={() => { setCash(v); input?.focus(); }}>{rp(v)}</button>}</For>
          </div>
          <div class="answer" aria-live="polite">
            <span>{cash() && !ok() ? "Kurang" : "Kembalian"}</span>
            <strong classList={{ short: !!cash() && !ok() }}>{rp(cash() ? Math.abs(cash() - props.total) : 0)}</strong>
          </div>
        </Show>
        <button class="go" disabled={!ok()}>{cashy() ? "Selesai & cetak struk" : `${method()} sudah masuk`}</button>
      </form>
    </Modal>
  );
}

export function App(props: { products: Product[] }) {
  const products = props.products;
  const byId = new Map(products.map((p) => [p.id, p]));
  const byCode = new Map(products.map((p) => [p.barcode, p]));
  const index = buildIndex(products);
  const saved = restore(byId);

  const [query, setQuery] = createSignal("");
  const [cat, setCat] = createSignal("");
  const [limit, setLimit] = createSignal(PAGE);
  const [mark, setMark] = createSignal(0);
  const [cart, setCart] = createStore({ lines: saved.lines });
  const [held, setHeld] = createSignal<Held[]>(saved.held);
  const [seq, setSeq] = createSignal(saved.seq);
  const [dialog, setDialog] = createSignal<Dialog | null>(null);
  const [toast, setToast] = createSignal<{ text: string; undo?: () => void } | null>(null);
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
  const parsed = createMemo(() => splitQty(settled()));
  const hits = createMemo(() => search(index, parsed().query, cat()));
  const total = createMemo(() => cart.lines.reduce((s, l) => s + lineTotal(byId.get(l.id)!, l), 0));
  const as = <K extends Dialog["is"]>(k: K) => {
    const d = dialog();
    return d?.is === k ? (d as Extract<Dialog, { is: K }>) : undefined;
  };
  const inCart = (id: number) => cart.lines.some((l) => l.id === id);

  createEffect(on([settled, cat], () => { setLimit(PAGE); setMark(0); }, { defer: true }));
  createEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ lines: cart.lines, held: held(), seq: seq() }));
    } catch { /* storage may be off; the sale still works */ }
  });

  let timer = 0;
  const say = (text: string, undo?: () => void) => {
    clearTimeout(timer);
    setToast({ text, undo });
    timer = window.setTimeout(() => setToast(null), undo ? 6000 : 3000);
  };
  const copy = () => unwrap(cart.lines).map((l) => ({ ...l }));
  const show = (key: number) => {
    setTouched(key);
    queueMicrotask(() => cartList?.querySelector(`[data-key="${key}"]`)?.scrollIntoView({ block: "nearest" }));
  };

  function add(p: Product, qty = 1) {
    if (p.kind === "curah") return void setDialog({ is: "weigh", p });
    const i = cart.lines.findIndex((l) => l.id === p.id);
    if (i >= 0) {
      setCart("lines", i, "qty", (q) => q + qty);
      show(cart.lines[i].key);
    } else {
      const key = nextKey++;
      setCart("lines", cart.lines.length, { key, id: p.id, qty });
      show(key);
    }
    const now = cart.lines.find((l) => l.id === p.id)!.qty;
    if (now > p.stock) say(`Stok ${p.name} tercatat ${num(p.stock)}`);
  }
  function remove(key: number) {
    const before = copy();
    const name = byId.get(before.find((l) => l.key === key)!.id)!.name;
    setCart("lines", (ls) => ls.filter((l) => l.key !== key));
    say(`${name} dihapus`, () => setCart("lines", before));
  }
  const setQty = (key: number, qty: number) =>
    qty < 1 ? remove(key) : setCart("lines", (l) => l.key === key, "qty", Math.min(qty, 9999));

  function hold() {
    if (!cart.lines.length) return;
    setHeld((h) => [...h, { at: Date.now(), lines: copy() }]);
    setCart("lines", []);
    setCartOpen(false);
    say("Belanjaan ditahan");
  }
  function resume(h: Held) {
    const current = copy();
    setHeld((all) => all.filter((x) => x !== h).concat(current.length ? [{ at: Date.now(), lines: current }] : []));
    setCart("lines", h.lines);
    setDialog(null);
    if (current.length) say("Belanjaan tadi ikut ditahan");
  }
  function paid(method: Method, amount: number) {
    const sale: Sale = { no: `K1-${String(seq()).padStart(5, "0")}`, at: new Date(), lines: copy(), method, paid: amount };
    setSeq((n) => n + 1);
    setCart("lines", []);
    setCartOpen(false);
    setDialog({ is: "done", sale });
  }
  const pay = () => cart.lines.length && setDialog({ is: "pay" });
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
      const p = byCode.get(q.trim()) ?? list[mark()];
      if (!p) return;
      add(p, qty);
      setQuery("");
    }
  }

  onMount(() => {
    searchBox.focus();
    onCleanup(listenScanner((code, before) => {
      if (dialog()) return say("Selesaikan dulu jendela ini, lalu scan lagi");
      const p = byCode.get(code);
      setQuery("");
      if (p) add(p, /^\d{1,4}\*$/.test(before.trim()) ? splitQty(before).qty : 1);
      else say(`Barcode ${code} belum terdaftar`);
    }));
    const keys = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (dialog()) setDialog(null);
        else clearSearch();
      } else if (dialog()) {
        return;
      } else if (e.key === "F2") searchBox.focus();
      else if (e.key === "F4") hold();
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

  return (
    <div class="app" classList={{ "cart-open": cartOpen() }}>
      <header class="top">
        <div class="logo"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M6 13h20l-2 13q0 3-3 3H11q-3 0-3-3z" fill="#42b549" /><path d="M4 9h24v5H4z" fill="#2f9538" /><path d="M16 8Q15 2 22 2q0 6-6 6z" fill="#ff5722" /></svg>Toko Bumbu</div>
        <div class="search">
          <input id="search" ref={searchBox} value={query()} onInput={(e) => setQuery(e.currentTarget.value)} onKeyDown={onSearchKey}
            placeholder="Cari barang atau scan barcode" aria-label="Cari barang atau scan barcode" autocomplete="off" spellcheck={false} />
          <Show when={query()}><button class="x" aria-label="Hapus pencarian" onClick={clearSearch}>×</button></Show>
          <span class="glass"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="M13 13l5 5" /></svg></span>
        </div>
        <div class="who"><b>Kasir 1</b><span>Contoh, data belum asli</span></div>
      </header>

      <nav class="cats" aria-label="Kategori">
        <For each={CATS}>
          {([id, name]) => (
            <button aria-current={cat() === id ? "true" : undefined} onClick={() => { setCat(id); searchBox.focus(); }}>
              {name}<i>{id ? products.filter((p) => p.cat === id).length : products.length}</i>
            </button>
          )}
        </For>
      </nav>

      <main>
        <div class="bar">
          <h1>{parsed().query.trim() ? `Hasil untuk “${parsed().query.trim()}”` : CATS.find((c) => c[0] === cat())![1]}</h1>
          <span>{num(hits().length)} barang</span>
        </div>
        <Show when={hits().length} fallback={
          <div class="none"><p>Barang tidak ditemukan.</p>
            <Show when={cat()}><button onClick={() => setCat("")}>Cari di semua barang</button></Show></div>}>
          <div class="grid">
            <For each={hits().slice(0, limit())}>
              {(p, i) => (
                <button class="card" classList={{ mark: !!query() && mark() === i(), picked: inCart(p.id), empty: p.stock === 0 }} onClick={() => add(p, parsed().qty)}>
                  <Art p={p} />
                  <span class="name">{p.name}</span>
                  <span class="price">{rp(p.price)}<Show when={p.kind === "curah"}><small>/kg</small></Show></span>
                  <Show when={p.tiers[0]} fallback={<span class="meta">{p.kind === "curah" ? "Curah, ditimbang" : ""}</span>}>
                    {(t) => <span class="meta tier">{rp(t().price)} mulai {t().min} pcs</span>}
                  </Show>
                  <span class="meta stock" classList={{ low: p.stock < 10 }}>{p.stock ? `Stok ${num(p.stock)} ${p.unit}` : "Stok habis"}</span>
                </button>
              )}
            </For>
          </div>
          <Show when={hits().length > limit()}><button class="more" onClick={() => setLimit((n) => n + PAGE)}>Tampilkan lagi</button></Show>
        </Show>
      </main>

      <aside class="cart" aria-label="Keranjang">
        <div class="cart-head">
          <h2>Keranjang<Show when={cart.lines.length}> ({cart.lines.length})</Show></h2>
          <button class="link" onClick={() => setDialog({ is: "held" })}>Ditahan ({held().length}) <kbd>F8</kbd></button>
          <button class="x close" aria-label="Tutup keranjang" onClick={() => setCartOpen(false)}>×</button>
        </div>
        <Show when={cart.lines.length} fallback={<div class="none"><p>Belum ada barang.</p><p>Scan barcode, ketik nama, atau pilih barang di samping.</p></div>}>
          <ul ref={cartList}>
            <For each={cart.lines}>
              {(l) => {
                const p = byId.get(l.id)!;
                const price = () => unitPrice(p, l.qty);
                return (
                  <li data-key={l.key} classList={{ fresh: touched() === l.key }}>
                    <div class="l-name">{p.name}</div>
                    <button class="x" aria-label={`Hapus ${p.name}`} onClick={() => remove(l.key)}>×</button>
                    <Show when={p.kind === "pcs"} fallback={<button class="w" aria-label={`Ubah berat ${p.name}`} onClick={() => setDialog({ is: "weigh", p, line: { ...unwrap(l) } })}>{weight(l.qty)}</button>}>
                      <div class="qty">
                        <button aria-label={`Kurangi ${p.name}`} onClick={() => setQty(l.key, l.qty - 1)}>−</button>
                        <input inputmode="numeric" aria-label={`Jumlah ${p.name}`} value={l.qty} onFocus={(e) => e.currentTarget.select()}
                          onKeyDown={(e) => { if (e.key === "Enter") searchBox.focus(); }}
                          onChange={(e) => { const n = digits(e.currentTarget.value); if (n) setQty(l.key, n); e.currentTarget.value = String(l.qty); }} />
                        <button aria-label={`Tambah ${p.name}`} onClick={() => setQty(l.key, l.qty + 1)}>+</button>
                      </div>
                    </Show>
                    <div class="l-price">{p.kind === "curah" ? `${rp(p.price)}/kg` : `@ ${rp(price())}`}<Show when={price() < p.price}><em>Grosir</em></Show></div>
                    <div class="l-total">{rp(lineTotal(p, l))}</div>
                  </li>
                );
              }}
            </For>
          </ul>
        </Show>
        <footer>
          <div class="sum"><span>Total</span><strong>{rp(total())}</strong></div>
          <div class="acts">
            <button class="hold" disabled={!cart.lines.length} onClick={hold}>Tahan <kbd>F4</kbd></button>
            <button class="go" disabled={!cart.lines.length} onClick={pay}>Bayar <kbd>F9</kbd></button>
          </div>
        </footer>
      </aside>

      <button class="peek" onClick={() => setCartOpen(true)}><span>Keranjang ({cart.lines.length})</span><strong>{rp(total())}</strong></button>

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
          <Show when={held().length} fallback={<p class="sub">Tidak ada yang ditahan. Tekan Tahan saat pembeli masih mau ambil barang lain.</p>}>
            <div class="held">
              <For each={held()}>
                {(h) => (
                  <button onClick={() => resume(h)}>
                    <b>{new Date(h.at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}</b>
                    <span>{h.lines.map((l) => byId.get(l.id)!.name).join(", ")}</span>
                    <strong>{rp(h.lines.reduce((s, l) => s + lineTotal(byId.get(l.id)!, l), 0))}</strong>
                  </button>
                )}
              </For>
            </div>
          </Show>
        </Modal>
      </Show>
      <Show when={as("done")} keyed>
        {({ sale }) => {
          const sum = sale.lines.reduce((s, l) => s + lineTotal(byId.get(l.id)!, l), 0);
          return (
            <Modal title="Transaksi selesai" wide onClose={() => setDialog(null)}>
              <div class="done">
                <div>
                  <span>{sale.method === "Tunai" ? "Kembalian" : `Dibayar ${sale.method}`}</span>
                  <strong>{rp(sale.method === "Tunai" ? sale.paid - sum : sum)}</strong>
                  <Show when={sale.method === "Tunai"}><p>Total {rp(sum)}, uang diterima {rp(sale.paid)}</p></Show>
                  <p class="sub">Printer virtual: belum ada yang dicetak dan laci tidak dibuka.</p>
                  <button class="go" autofocus onClick={() => setDialog(null)}>Transaksi baru</button>
                </div>
                <pre>{receipt(sale, byId)}</pre>
              </div>
            </Modal>
          );
        }}
      </Show>
      <Show when={toast()}>
        {(t) => <div class="toast" role="status">{t().text}<Show when={t().undo}><button onClick={() => { t().undo!(); setToast(null); }}>Batalkan</button></Show></div>}
      </Show>
    </div>
  );
}
