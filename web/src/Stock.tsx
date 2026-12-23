import { createEffect, createMemo, createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { unwrap } from "solid-js/store";
import { api, uid } from "./api.ts";
import { Art } from "./art.tsx";
import { useDraft, Pick } from "./pick.tsx";
import { amountText, buildIndex, byBarcode, dayText, daysUntil, num, parseAmount, parseStock, rp, search, stockText, weight, type Product } from "./pos.ts";
import { queueLabels } from "./Labels.tsx";
import { takeScans } from "./scanner.ts";
import { buzz, clock, message, Modal, Num, open, say, Text, useBusy } from "./ui.tsx";

type Alerts = { low: { id: number; week: number; days: number | null }[]; expiring: { batch: number; id: number; left: number; expires: string }[] };
type Doc = { id: number; at: number; supplier: string; total: number; loss: number; voided_at: number | null; by: string | null; lines: { id: number; name: string; qty: number; total: number; expires: string | null; kind: "pcs" | "curah"; unit: string }[] };
type Shared = { onLabels?: () => void; list: Product[]; byId: Map<number, Product>; saved: () => Promise<void> };

/** Goods to buy: ticked in the low-stock list, taken off when they arrive. Kept on this computer. */
const WANTED = "pos-belanja-v1";
const [wanted, keep] = createSignal<number[]>((() => { try { const x = JSON.parse(localStorage.getItem(WANTED) ?? "[]"); return Array.isArray(x) ? x : []; } catch { return []; } })());
const setWanted = (f: (l: number[]) => number[]) => { keep(f); try { localStorage.setItem(WANTED, JSON.stringify(wanted())); } catch { /* storage may be off */ } };

const TABS = [["cek", "Perlu dicek"], ["beli", "Barang masuk"], ["kemas", "Kemas ulang"], ["hitung", "Hitung stok"]] as const;

function Expiry(props: { date: string }) {
  const n = () => daysUntil(props.date);
  return <span class="pill" classList={{ bad: n() < 0, soon: n() >= 0 }}>{n() < 0 ? `Lewat ${-n()} hari` : n() === 0 ? "Hari ini" : `${n()} hari lagi`}</span>;
}

function Check(props: Shared & { onBuy: () => void }) {
  const [a, setA] = createSignal<Alerts>();
  const [out, setOut] = createSignal<Alerts["expiring"][number] | null>(null);
  const [busy, run] = useBusy();
  let key = uid();
  const [tick, setTick] = createSignal(0);
  const load = () => api<Alerts>("GET", "/stock/alerts").then(setA, (e) => say(message(e)));
  onMount(load);
  const low = createMemo(() => (a()?.low ?? []).flatMap((x) => { const p = props.byId.get(x.id); return p ? [{ ...x, p }] : []; }).sort((x, y) => (x.days ?? 999) - (y.days ?? 999) || x.p.stock - y.p.stock));
  const amount = (p: Product, n: number) => (p.kind === "curah" ? weight(n) : `${num(n)} ${p.unit}`);
  const copy = () => {
    const some = low().filter((x) => wanted().includes(x.id));
    const text = (some.length ? some : low()).map((x) => `${x.p.name}: sisa ${stockText(x.p)}${x.week ? `, laku ${amount(x.p, x.week)}/minggu` : ""}`).join("\n");
    navigator.clipboard.writeText(text).then(() => say("Daftar disalin"), () => say("Browser menolak menyalin"));
  };
  const all = () => low().every((x) => wanted().includes(x.id));
  const tick1 = (id: number) => setWanted((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));
  const listed = () => wanted().filter((id) => props.byId.has(id)).length;
  const discard = () => run(async () => {
    await api("POST", "/stock/discard", { key, batch: out()!.batch });
    key = uid();
    setOut(null);
    setTick((n) => n + 1);
    await Promise.all([load(), props.saved()]);
    say("Barang dikeluarkan dari stok");
  });
  return (
    <Show when={a()}>
      {(x) => (
        <>
          <section>
            <h2>Kedaluwarsa</h2>
            <Show when={x().expiring.length} fallback={<p class="sub">Tidak ada yang mendekati tanggalnya.</p>}>
              <ul class="rows">
                <For each={x().expiring}>
                  {(b) => {
                    const p = () => props.byId.get(b.id);
                    return (
                      <Show when={p()}>
                        {(p) => <li class="flat"><span class="thumb" style={{ "--c": p().color }}><Art p={p()} /></span>
                          <span class="grow"><b>{p().name}</b><small>{amount(p(), b.left)}, tanggal {dayText(b.expires)}</small></span>
                          <Expiry date={b.expires} /><button class="soft bad small" onClick={() => setOut(b)}>Buang</button></li>}
                      </Show>
                    );
                  }}
                </For>
              </ul>
            </Show>
          </section>
          <section>
            <div class="head"><h2>Hampir habis</h2><Show when={low().length}><div class="row"><button class="soft small" data-k="F4" onClick={() => { const ids = low().map((x) => x.id); setWanted((l) => (all() ? l.filter((x) => !ids.includes(x)) : [...new Set([...l, ...ids])])); }}>{all() ? "Lepas semua" : "Centang semua"}</button><button class="soft small" data-k="F6" onClick={copy}>Salin daftar</button></div></Show></div>
            <p class="sub">Masuk daftar kalau stok di bawah batas minimum barang itu, atau tidak cukup untuk seminggu penjualan. Centang yang mau dibeli, nanti muncul di Barang masuk.</p>
            <Show when={low().length} fallback={<p>Semua stok cukup.</p>}>
              <ul class="rows">
                <For each={low()}>
                  {(x) => <li><button role="checkbox" aria-checked={wanted().includes(x.id)} onClick={() => tick1(x.id)}><i class="tick" /><span class="thumb" style={{ "--c": x.p.color }}><Art p={x.p} /></span>
                    <span class="grow"><b>{x.p.name}</b><small>{x.week ? `Laku ${amount(x.p, x.week)} per minggu` : "Belum ada penjualan bulan ini"}</small></span>
                    <span class="pill" classList={{ bad: x.p.stock <= 0, soon: x.p.stock > 0 }}>{x.p.stock <= 0 ? "Habis" : x.days === null ? "Di bawah minimum" : x.days < 1 ? "Kurang dari sehari" : `Cukup ${x.days} hari`}</span>
                    <strong>{stockText(x.p)}</strong></button></li>}
                </For>
              </ul>
            </Show>
          </section>
          <Past kind="buang" title="Barang yang dibuang" tick={tick()} onChanged={async () => { await Promise.all([load(), props.saved()]); }} />
          <Show when={listed()}><div class="savebar"><p><b>{num(listed())} barang</b> di daftar belanja</p><button class="go" data-k="F9" onClick={props.onBuy}>Barangnya datang</button></div></Show>
          <Show when={out()}>
            {(b) => <Modal title="Buang barang ini?" onClose={() => setOut(null)}><div class="pad">
              <p>{amount(props.byId.get(b().id)!, b().left)} {props.byId.get(b().id)!.name} dengan tanggal {dayText(b().expires)} akan dikurangi dari stok.</p>
              <div class="row"><button class="soft" onClick={() => setOut(null)}>Tidak jadi</button><button class="go danger" data-k="F9" disabled={busy()} onClick={discard}>Buang</button></div>
            </div></Modal>}
          </Show>
        </>
      )}
    </Show>
  );
}

const signed = (l: Doc["lines"][number]) => (l.kind === "curah" ? `${num(l.qty / 1000)} kg` : `${num(l.qty)} ${l.unit}`);

function Past(props: { kind: string; title: string; tick: number; onChanged: () => Promise<void> }) {
  const [list, setList] = createSignal<Doc[]>([]);
  const [doc, setDoc] = createSignal<Doc | null>(null);
  const [sure, setSure] = createSignal(false);
  const [busy, run] = useBusy();
  const load = () => api<Doc[]>("GET", `/stock/docs?kind=${props.kind}`).then(setList, (e) => say(message(e)));
  createEffect(() => { props.tick; load(); });
  const cancel = () => run(async () => {
    await api("POST", `/stock/docs/${doc()!.id}/cancel`, {});
    setDoc(null);
    await Promise.all([load(), props.onChanged()]);
    say("Catatan dibatalkan, stok dikembalikan");
  });
  return (
    <Show when={list().length}>
      <section>
        <h2>{props.title}</h2>
        <ul class="rows">
          <For each={list()}>
            {(d) => <li><button classList={{ void: !!d.voided_at }} onClick={() => { setSure(false); setDoc(d); }}>
              <span class="when">{new Date(d.at).toLocaleDateString("id-ID", { day: "numeric", month: "short" })}<small>{clock(d.at)}</small></span>
              <span class="grow"><b>{d.supplier || d.lines[0]?.name}</b><small>{d.lines.map((l) => `${l.name} ${signed(l)}`).join(", ")}</small></span>
              <Show when={d.voided_at}><span class="pill">Batal</span></Show>
              <Show when={props.kind === "beli"}><strong>{rp(d.total)}</strong></Show><Show when={props.kind === "kemas"}><span class="num"><small>Susut</small>{weight(d.loss)}</span></Show>
            </button></li>}
          </For>
        </ul>
        <Show when={doc()}>
          {(d) => <Modal wide title={d().supplier || props.title} onClose={() => setDoc(null)}><div class="pad">
            <ul class="rows small"><For each={d().lines}>{(l) => <li><span class="grow"><b>{l.name}</b><Show when={l.expires}><small>Kedaluwarsa {dayText(l.expires!)}</small></Show></span><span>{signed(l)}</span><Show when={props.kind === "beli"}><strong>{rp(l.total)}</strong></Show></li>}</For></ul>
            <Show when={d().by}><p class="sub">Dicatat oleh {d().by}</p></Show>
            <Show when={!d().voided_at}><button class="soft bad" data-k="Ctrl+Delete" disabled={busy()} onClick={() => (sure() ? cancel() : setSure(true))}>{sure() ? "Yakin batalkan?" : "Batalkan catatan ini"}</button></Show>
          </div></Modal>}
        </Show>
      </section>
    </Show>
  );
}

/** `guess`: the amount was filled in from last time and nobody has checked it yet. */
type BuyLine = { id: number; count: string; each: string; total: number; expires: string; guess?: boolean };
const plainAmount = (p: Product, qty: number) => String(p.kind === "curah" ? qty / 1000 : qty).replace(".", ",");
function Buy(props: Shared) {
  const [d, set, clear] = useDraft("pos-beli-v1", () => ({ key: uid(), supplier: "", lines: [] as BuyLine[] }));
  const [tick, setTick] = createSignal(0);
  const [busy, run] = useBusy();
  const lines = createMemo(() => d.lines.filter((l) => props.byId.has(l.id)));
  const [docs, setDocs] = createSignal<Doc[]>([]);
  createEffect(() => { tick(); api<Doc[]>("GET", "/stock/docs?kind=beli").then((l) => setDocs(l.filter((x) => !x.voided_at)), () => {}); });
  const suppliers = createMemo(() => [...new Set(docs().map((x) => x.supplier).filter(Boolean))]);
  /** The newest purchase of each product, and of each supplier. */
  const last = createMemo(() => { const m = new Map<number, Doc["lines"][number]>(); for (const x of docs()) for (const l of x.lines) if (!m.has(l.id)) m.set(l.id, l); return m; });
  const again = createMemo(() => { const m = new Map<string, Doc>(); for (const x of docs()) if (x.supplier && !m.has(x.supplier) && x.lines.some((l) => props.byId.has(l.id))) m.set(x.supplier, x); return [...m.values()].slice(0, 6); });
  const coming = createMemo(() => wanted().flatMap((id) => { const p = props.byId.get(id); return p && !d.lines.some((l) => l.id === id) ? [p] : []; }));
  const guess = (id: number, qty?: number): BuyLine => ({ id, count: "1", each: qty ? plainAmount(props.byId.get(id)!, qty) : "1", total: 0, expires: "", guess: !!qty });
  const focus = () => queueMicrotask(() => document.querySelector<HTMLInputElement>(".doc-line:last-child input")?.select());
  const arrive = (ps: Product[]) => { const n = d.lines.length; set("lines", (ls) => [...ls, ...ps.map((p) => guess(p.id, last().get(p.id)?.qty))]); queueMicrotask(() => document.querySelector<HTMLInputElement>(`#b-n${n}`)?.select()); };
  const repeat = (x: Doc) => { set({ supplier: x.supplier, lines: x.lines.filter((l) => props.byId.has(l.id)).map((l) => guess(l.id, l.qty)) }); queueMicrotask(() => document.querySelector<HTMLInputElement>("#b-n0")?.select()); };
  const qty = (l: BuyLine) => {
    const kg = props.byId.get(l.id)!.kind === "curah";
    const n = parseAmount(l.count) * parseAmount(l.each, kg);
    if (kg) return Math.round(n * 1000);
    return Math.abs(n - Math.round(n)) < 1e-6 ? Math.round(n) : NaN; // half a piece is a typing mistake
  };
  const ok = () => lines().length > 0 && lines().every((l) => qty(l) > 0);
  const add = (p: Product) => {
    // The same box scanned again is one more box, unless that line is already filled in.
    const i = d.lines.findIndex((l) => l.id === p.id && !l.total && !l.expires && Number.isInteger(parseAmount(l.count)));
    if (i >= 0 && d.lines[i].guess) {
      // Filled in from last time: the scan says it is here, not that there is one more.
      set("lines", i, "guess", false);
      queueMicrotask(() => { const e = document.querySelector<HTMLInputElement>(`#b-n${i}`); e?.focus(); e?.select(); });
      return say(`${p.name} sudah diisi dari pembelian terakhir. Cek jumlahnya.`);
    }
    if (i >= 0) {
      set("lines", i, "count", (n) => String(parseAmount(n) + 1));
      return say(`${p.name}: ${d.lines[i].count} ${p.kind === "curah" ? "karung" : "dus"}`);
    }
    set("lines", d.lines.length, { id: p.id, count: "1", each: "1", total: 0, expires: "" });
    focus();
  };
  const edit = (l: BuyLine, x: Partial<BuyLine>) => set("lines", (o) => o === unwrap(l), { ...x, guess: false });
  const save = () => run(async () => {
    await api("POST", "/stock/buy", { key: d.key, supplier: d.supplier, lines: lines().map((l) => ({ id: l.id, qty: qty(l), total: l.total, expires: l.expires || null })) });
    const here = lines().map((l) => l.id);
    setWanted((l) => l.filter((id) => !here.includes(id)));
    clear();
    await props.saved();
    setTick((n) => n + 1);
    say("Barang masuk dicatat");
  });
  return (
    <>
      <form class="bare" data-steps onSubmit={(e) => { e.preventDefault(); if (ok()) save(); }}>
        <datalist id="suppliers"><For each={suppliers()}>{(x) => <option value={x} />}</For></datalist>
        <Text id="supplier" label="Beli dari" list="suppliers" value={d.supplier} onValue={(s) => set("supplier", s)} placeholder="Nama agen atau toko, boleh kosong" />
        <ul class="docs">
          <For each={lines()}>
            {(l, i) => {
              const p = () => props.byId.get(l.id)!;
              return (
                <li class="doc-line tint">
                  <div class="l-head"><b>{p().name}</b><button type="button" class="x" aria-label={`Hapus ${p().name}`} onClick={() => set("lines", (ls) => ls.filter((x) => x !== unwrap(l)))}>×</button></div>
                  <div class="four">
                    <Text id={`b-n${i()}`} label={p().kind === "curah" ? "Jumlah karung" : "Jumlah dus"} value={l.count} onValue={(count) => edit(l, { count })} />
                    <Text id={`b-e${i()}`} label={p().kind === "curah" ? "Isi tiap karung (kg)" : "Isi tiap dus"} value={l.each} onValue={(each) => edit(l, { each })} />
                    <Num id={`b-t${i()}`} label="Total harga (Rp)" value={l.total} onValue={(total) => edit(l, { total })} />
                    <Text id={`b-x${i()}`} label="Kedaluwarsa" type="date" value={l.expires} onValue={(expires) => edit(l, { expires })} />
                  </div>
                  <Show when={qty(l) > 0} fallback={<p class="warn">Jumlahnya tidak terbaca atau bukan bilangan bulat.</p>}><p class="sub">Masuk {amountText(p(), qty(l))}.{l.guess ? " Diisi dari pembelian terakhir, cek jumlahnya." : ""}{l.total ? "" : " Total harga belum diisi."}</p></Show>
                  <Show when={!l.total && last().get(l.id)}>{(x) => <button type="button" class="link start" onClick={() => edit(l, { count: "1", each: plainAmount(p(), x().qty), total: x().total })}>Sama seperti terakhir: {amountText(p(), x().qty)}, {rp(x().total)}</button>}</Show>
                  <Show when={l.expires && daysUntil(l.expires) < 0}><p class="warn">Tanggal kedaluwarsa ini sudah lewat. Cek lagi tahunnya.</p></Show>
                </li>
              );
            }}
          </For>
        </ul>
        <Pick id="buy-pick" label={lines().length ? "Tambah barang lain" : "Barang yang datang"} list={props.list} onPick={add} />
        <Show when={lines().length}>
          <div class="due"><span>Total pembelian</span><strong>{rp(lines().reduce((s, l) => s + l.total, 0))}</strong></div>
          <button class="go" data-k="F9" disabled={!ok() || busy()}>Simpan barang masuk</button>
        </Show>
      </form>
      <Show when={coming().length}>
        <section><div class="head"><h2>Daftar belanja</h2><button class="soft small" data-k="F4" onClick={() => arrive(coming())}>Semua sudah datang</button></div>
          <ul class="rows"><For each={coming()}>{(p) => <li class="flat"><span class="thumb" style={{ "--c": p.color }}><Art p={p} /></span><span class="grow"><b>{p.name}</b><small>Stok {stockText(p)}{last().get(p.id) ? `, terakhir beli ${amountText(p, last().get(p.id)!.qty)}` : ""}</small></span><button class="soft small" onClick={() => arrive([p])}>Sudah datang</button><button class="x" aria-label={`Hapus ${p.name} dari daftar belanja`} onClick={() => setWanted((l) => l.filter((x) => x !== p.id))}>×</button></li>}</For></ul>
        </section>
      </Show>
      <Show when={!lines().length && again().length}>
        <section><h2>Beli lagi seperti terakhir</h2>
          <ul class="rows"><For each={again()}>{(x) => <li><button onClick={() => repeat(x)}><span class="grow"><b>{x.supplier}</b><small>{x.lines.map((l) => l.name).join(", ")}</small></span><span class="pill">{x.lines.length} barang</span></button></li>}</For></ul>
        </section>
      </Show>
      <Past kind="beli" title="Pembelian sebelumnya" tick={tick()} onChanged={props.saved} />
    </>
  );
}

const gramsOf = (p: Product, s: string) => parseStock(p, s) * (p.kind === "curah" ? 1 : p.grams);
function Repack(props: Shared) {
  const [d, set, clear] = useDraft("pos-kemas-v1", () => ({ key: uid(), from: 0, used: "", lines: [] as { id: number; n: string }[] }));
  const [tick, setTick] = createSignal(0);
  const [busy, run] = useBusy();
  const from = () => props.byId.get(d.from);
  const lines = createMemo(() => d.lines.filter((l) => props.byId.has(l.id)));
  const opened = () => (from() ? gramsOf(from()!, d.used) : 0);
  const filled = () => lines().filter((l) => parseStock(props.byId.get(l.id)!, l.n) > 0);
  const packed = () => filled().reduce((s, l) => s + gramsOf(props.byId.get(l.id)!, l.n), 0);
  const unclear = () => lines().some((l) => !(parseStock(props.byId.get(l.id)!, l.n) >= 0));
  const enough = () => !from() || !(parseStock(from()!, d.used) > from()!.stock);
  const ok = () => opened() > 0 && packed() > 0 && packed() <= opened() && enough() && !unclear();
  const noWeight = (p: Product) => p.kind === "pcs" && !p.grams;
  const start = async (p: Product) => {
    queueMicrotask(() => document.querySelector<HTMLInputElement>("#used")?.select());
    set({ from: p.id, used: p.kind === "curah" ? "" : "1", lines: [] });
    // Offer the packs made from this last time.
    const last = (await api<Doc[]>("GET", "/stock/docs?kind=kemas").catch(() => [])).find((x) => !x.voided_at && x.lines.some((l) => l.id === p.id && l.qty < 0));
    if (last && d.from === p.id && !d.lines.length) set("lines", last.lines.filter((l) => l.qty > 0).map((l) => ({ id: l.id, n: "" })));
  };
  const save = () => run(async () => {
    await api("POST", "/stock/repack", { key: d.key, from: d.from, used: parseStock(from()!, d.used), lines: filled().map((l) => ({ id: l.id, qty: parseStock(props.byId.get(l.id)!, l.n) })) });
    const packs = filled().filter((l) => props.byId.get(l.id)!.kind === "pcs").map((l) => ({ id: l.id, n: parseStock(props.byId.get(l.id)!, l.n) }));
    clear();
    await props.saved();
    setTick((n) => n + 1);
    say("Kemasan dicatat", props.onLabels && packs.length ? { name: "Cetak label", run: () => { queueLabels(packs); props.onLabels!(); } } : undefined);
  });
  return (
    <>
      <form class="bare" data-steps onSubmit={(e) => { e.preventDefault(); if (ok()) save(); }}>
        <Show when={from()} fallback={<Pick id="from-pick" label="Karung atau curah yang dibuka" list={props.list} skip={noWeight} onPick={start} />}>
          {(p) => (
            <>
              <div class="tint">
                <div class="l-head"><b>{p().name}</b><button type="button" class="link" data-k="F4" onClick={clear}>Ganti</button></div>
                <Text id="used" label={p().kind === "curah" ? "Dibuka berapa kg" : `Dibuka berapa ${p().unit}`} autofocus value={d.used} onValue={(used) => set("used", used)} hint={`Stok tercatat ${stockText(p())}`} />
                <Show when={!enough()}><p class="warn">Melebihi stok yang tercatat. Catat barang masuk atau hitung stok dulu.</p></Show>
              </div>
              <h2>Jadi kemasan</h2>
              <ul class="docs">
                <For each={lines()}>
                  {(l, i) => {
                    const t = () => props.byId.get(l.id)!;
                    return <li class="pack"><span class="thumb" style={{ "--c": t().color }}><Art p={t()} /></span><b class="grow">{t().name}</b>
                      <label class="field"><span class="hide">Jumlah {t().name}</span><input id={`k-${i()}`} inputmode="decimal" autocomplete="off" placeholder="0" value={l.n} onInput={(e) => set("lines", (o) => o === unwrap(l), { n: e.currentTarget.value })} /></label>
                      <span>{t().kind === "curah" ? "kg" : t().unit}</span>
                      <button type="button" class="x" aria-label={`Hapus ${t().name}`} onClick={() => set("lines", (ls) => ls.filter((x) => x !== unwrap(l)))}>×</button></li>;
                  }}
                </For>
              </ul>
              <Pick id="to-pick" label="Tambah kemasan" list={props.list} skip={(x) => noWeight(x) || x.id === d.from || d.lines.some((l) => l.id === x.id)} onPick={(x) => { set("lines", d.lines.length, { id: x.id, n: "" }); queueMicrotask(() => document.querySelector<HTMLInputElement>(".pack:last-child input")?.focus()); }} />
              <Show when={opened()}>
                <div class="scale" aria-hidden="true"><i style={{ width: `${Math.min(100, (packed() / opened()) * 100)}%` }} classList={{ over: packed() > opened() }} /></div>
                <p>{weight(packed())} dari {weight(opened())} sudah dikemas. <Show when={packed() <= opened()} fallback={<b class="warn">Lebih {weight(packed() - opened())} dari yang dibuka.</b>}><b>Susut {weight(opened() - packed())}.</b></Show></p>
              </Show>
              <Show when={unclear()}><p class="warn">Ada jumlah yang tidak terbaca. Kemasan harus angka bulat.</p></Show>
              <button class="go" data-k="F9" disabled={!ok() || busy()}>Simpan kemasan</button>
            </>
          )}
        </Show>
      </form>
      <Show when={!from() && props.list.some(noWeight)}><p class="sub">Barang yang tidak muncul belum punya isi bersih. Isi di halaman Barang.</p></Show>
      <Past kind="kemas" title="Kemasan sebelumnya" tick={tick()} onChanged={props.saved} />
    </>
  );
}

function Count(props: Shared) {
  // Remembers when each number was typed, so the server can keep sales made
  // between counting and saving.
  const [d, set, clear] = useDraft("pos-hitung-v2", () => ({ key: uid(), done: {} as Record<string, { at: number; n: string }> }));
  const [cat, setCat] = createSignal("");
  const [q, setQ] = createSignal("");
  const [limit, setLimit] = createSignal(80);
  const [tick, setTick] = createSignal(0);
  const [busy, run] = useBusy();
  const index = createMemo(() => buildIndex(props.list));
  const cats = createMemo(() => [...new Set(props.list.map((p) => p.cat))]);
  const hits = createMemo(() => search(index(), q(), cat()));
  const wrong = (p: Product, n?: string) => !!n?.trim() && !(parseStock(p, n) >= 0);
  const unclear = createMemo(() => Object.entries(d.done).flatMap(([id, x]) => { const p = props.byId.get(+id); return p && wrong(p, x.n) ? [p] : []; }));
  const entered = createMemo(() => Object.entries(d.done).flatMap(([id, x]) => { const p = props.byId.get(+id); return p && x.n.trim() && !wrong(p, x.n) ? [{ p, at: x.at, counted: parseStock(p, x.n) }] : []; }));
  const gaps = () => entered().filter((e) => e.counted !== e.p.stock);
  // A scan finds the product and puts the cursor in its box.
  onMount(() => onCleanup(takeScans((code) => {
    if (open()) return buzz();
    const p = byBarcode(props.list, code);
    if (!p) { buzz(); return say(`Barcode ${code} belum terdaftar`); }
    setCat("");
    setQ(p.barcode!);
    queueMicrotask(() => { const e = document.querySelector<HTMLInputElement>(`#c-${p.id}`); e?.focus(); e?.select(); });
  })));
  // A scan passes through the box the cursor is in and is taken out again: that is not a new count.
  let was: { id: number; at: number; n: string } | null = null;
  const type = (id: number, n: string) => {
    const old = d.done[id];
    if (was?.id !== id || !old || Date.now() - old.at > 300) was = old ? { id, at: old.at, n: old.n } : null;
    set("done", String(id), { at: was?.n === n ? was.at : Date.now(), n });
  };
  const save = () => run(async () => {
    await api("POST", "/stock/count", { key: d.key, lines: entered().map((e) => ({ id: e.p.id, counted: e.counted, ago: Math.max(0, Date.now() - e.at) })) });
    clear();
    await props.saved();
    setTick((n) => n + 1);
    say("Stok diperbarui");
  });
  return (
    <>
      <p class="sub">Isi hanya barang yang dihitung. Yang kosong tidak berubah, dan kasir boleh tetap jualan.</p>
      <div class="two">
        <Text id="count-find" label="Cari atau scan" value={q()} onValue={(v) => { setQ(v); setLimit(80); }} />
        <label class="field"><span>Kategori</span><select id="count-cat" data-k="F6" aria-label="Kategori" value={cat()} onChange={(e) => { setCat(e.currentTarget.value); setLimit(80); }}><option value="">Semua</option><For each={cats()}>{(c) => <option>{c}</option>}</For></select></label>
      </div>
      <ul class="docs">
        <For each={hits().slice(0, limit())}>
          {(p) => {
            const x = () => d.done[p.id];
            const gap = () => (x()?.n.trim() && !wrong(p, x()!.n) ? parseStock(p, x()!.n) - p.stock : 0);
            return <li class="pack"><span class="thumb" style={{ "--c": p.color }}><Art p={p} /></span><span class="grow"><b>{p.name}</b><small>Tercatat {stockText(p)}</small></span>
              <Show when={wrong(p, x()?.n)}><span class="pill bad">Cek angka</span></Show>
              <Show when={gap()}><span class="pill" classList={{ bad: gap() < 0 }}>{gap() > 0 ? "+" : "−"}{amountText(p, Math.abs(gap()))}</span></Show>
              <label class="field"><span class="hide">Hasil hitung {p.name}</span><input id={`c-${p.id}`} inputmode="decimal" autocomplete="off" value={x()?.n ?? ""} onInput={(e) => type(p.id, e.currentTarget.value)} /></label>
              <span class="unit">{p.kind === "curah" ? "kg" : p.unit}</span></li>;
          }}
        </For>
      </ul>
      <Show when={hits().length > limit()}><button class="soft more" onClick={() => setLimit((n) => n + 100)}>Tampilkan lagi</button></Show>
      <Show when={entered().length || unclear().length}>
        <div class="savebar"><p><Show when={!unclear().length} fallback={<b>Angka {unclear()[0].name} tidak terbaca</b>}><b>{num(entered().length)} barang dihitung</b>, {num(gaps().length)} selisih</Show></p><button class="go" data-k="F9" disabled={busy() || !!unclear().length} onClick={save}>Simpan hitungan</button></div>
      </Show>
      <Past kind="hitung" title="Hitungan sebelumnya" tick={tick()} onChanged={props.saved} />
    </>
  );
}

export function Stock(props: { onChanged: () => Promise<void>; onLeave: () => void; onLabels?: () => void }) {
  const [list, setList] = createSignal<Product[]>();
  const [tab, setTab] = createSignal<(typeof TABS)[number][0]>("cek");
  const load = () => api<Product[]>("GET", "/products").then((l) => void setList(l));
  onMount(() => load().catch((e) => { say(message(e)); props.onLeave(); }));
  const byId = createMemo(() => new Map((list() ?? []).map((p) => [p.id, p])));
  const saved = async () => { await load(); await props.onChanged(); };
  const shared = () => ({ list: list()!, byId: byId(), saved, onLabels: props.onLabels });
  return (
    <main class="page">
      <h1>Stok</h1>
      <div class="seg tabs"><For each={TABS}>{([id, name]) => <button aria-pressed={tab() === id} onClick={() => setTab(id)}>{name}</button>}</For></div>
      <Show when={list()}>
        <Switch>
          <Match when={tab() === "cek"}><Check {...shared()} onBuy={() => setTab("beli")} /></Match>
          <Match when={tab() === "beli"}><Buy {...shared()} /></Match>
          <Match when={tab() === "kemas"}><Repack {...shared()} /></Match>
          <Match when={tab() === "hitung"}><Count {...shared()} /></Match>
        </Switch>
      </Show>
    </main>
  );
}
