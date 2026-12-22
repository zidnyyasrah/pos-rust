import { createEffect, createMemo, createSignal, For, Match, onMount, Show, Switch } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import { api, uid } from "./api.ts";
import { Art } from "./art.tsx";
import { amountText, averageCost, buildIndex, dayText, daysUntil, num, parseAmount, rp, search, stockText, weight, type Product } from "./pos.ts";
import { clock, message, Modal, Num, say, Text, useBusy } from "./ui.tsx";

type Alerts = { low: { id: number; week: number; days: number | null }[]; expiring: { batch: number; id: number; left: number; expires: string }[] };
type Doc = { id: number; at: number; supplier: string; total: number; loss: number; voided_at: number | null; lines: { id: number; name: string; qty: number; total: number; expires: string | null; kind: "pcs" | "curah"; unit: string }[] };
type Shared = { list: Product[]; byId: Map<number, Product>; saved: () => Promise<void> };

const TABS = [["cek", "Perlu dicek"], ["beli", "Barang masuk"], ["kemas", "Kemas ulang"], ["hitung", "Hitung stok"]] as const;

/** Keeps a half-filled form through a reload or a visit to another page. */
function useDraft<T extends object>(key: string, blank: () => T) {
  let first = blank();
  try { first = { ...first, ...JSON.parse(localStorage.getItem(key)!) }; } catch { /* nothing saved */ }
  const [d, set] = createStore<T>(first);
  createEffect(() => { try { localStorage.setItem(key, JSON.stringify(d)); } catch { /* storage may be off */ } });
  return [d, set, () => set(reconcile(blank()))] as const;
}

/** Search box that adds a product by name or by scan. */
function Pick(props: { id: string; label: string; list: Product[]; skip?: (p: Product) => boolean; onPick: (p: Product) => void }) {
  const [q, setQ] = createSignal("");
  const usable = createMemo(() => props.list.filter((p) => !props.skip?.(p)));
  const index = createMemo(() => buildIndex(usable()));
  const hits = createMemo(() => (q().trim() ? search(index(), q()).slice(0, 7) : []));
  const pick = (p?: Product) => { if (p) { setQ(""); props.onPick(p); } };
  const type = (v: string) => {
    setQ(v);
    const code = v.trim();
    if (code.length >= 8) pick(usable().find((p) => p.barcode === code)); // a scan needs no Enter
  };
  return (
    <div class="pick">
      <Text id={props.id} label={props.label} scan value={q()} onValue={type} placeholder="Ketik nama atau scan" onEnter={() => pick(hits()[0])} />
      <Show when={q().trim()}>
        <ul class="rows menu">
          <For each={hits()} fallback={<li class="sub">Tidak ditemukan. Barang baru ditambahkan di halaman Barang.</li>}>
            {(p) => <li><button type="button" onClick={() => pick(p)}><span class="thumb" style={{ "--c": p.color }}><Art p={p} /></span><span class="grow"><b>{p.name}</b><small>Stok {stockText(p)}</small></span></button></li>}
          </For>
        </ul>
      </Show>
    </div>
  );
}

function Expiry(props: { date: string }) {
  const n = () => daysUntil(props.date);
  return <span class="pill" classList={{ bad: n() < 0, soon: n() >= 0 }}>{n() < 0 ? `Lewat ${-n()} hari` : n() === 0 ? "Hari ini" : `${n()} hari lagi`}</span>;
}

function Check(props: Shared) {
  const [a, setA] = createSignal<Alerts>();
  const [out, setOut] = createSignal<Alerts["expiring"][number] | null>(null);
  const [busy, run] = useBusy();
  let key = uid();
  const load = () => api<Alerts>("GET", "/stock/alerts").then(setA, (e) => say(message(e)));
  onMount(load);
  const low = createMemo(() => (a()?.low ?? []).flatMap((x) => { const p = props.byId.get(x.id); return p ? [{ ...x, p }] : []; }).sort((x, y) => (x.days ?? 999) - (y.days ?? 999) || x.p.stock - y.p.stock));
  const amount = (p: Product, n: number) => (p.kind === "curah" ? weight(n) : `${num(n)} ${p.unit}`);
  const copy = () => {
    const text = low().map((x) => `${x.p.name}: sisa ${stockText(x.p)}${x.week ? `, laku ${amount(x.p, x.week)}/minggu` : ""}`).join("\n");
    navigator.clipboard.writeText(text).then(() => say("Daftar disalin"), () => say("Browser menolak menyalin"));
  };
  const discard = () => run(async () => {
    await api("POST", "/stock/discard", { key, batch: out()!.batch });
    key = uid();
    setOut(null);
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
            <div class="head"><h2>Hampir habis</h2><Show when={low().length}><button class="soft small" onClick={copy}>Salin daftar</button></Show></div>
            <p class="sub">Masuk daftar kalau stok di bawah batas minimum barang itu, atau tidak cukup untuk seminggu penjualan.</p>
            <Show when={low().length} fallback={<p>Semua stok cukup.</p>}>
              <ul class="rows">
                <For each={low()}>
                  {(x) => <li class="flat"><span class="thumb" style={{ "--c": x.p.color }}><Art p={x.p} /></span>
                    <span class="grow"><b>{x.p.name}</b><small>{x.week ? `Laku ${amount(x.p, x.week)} per minggu` : "Belum ada penjualan bulan ini"}</small></span>
                    <span class="pill" classList={{ bad: x.p.stock <= 0, soon: x.p.stock > 0 }}>{x.p.stock <= 0 ? "Habis" : x.days === null ? "Di bawah minimum" : x.days < 1 ? "Kurang dari sehari" : `Cukup ${x.days} hari`}</span>
                    <strong>{stockText(x.p)}</strong></li>}
                </For>
              </ul>
            </Show>
          </section>
          <Show when={out()}>
            {(b) => <Modal title="Buang barang ini?" onClose={() => setOut(null)}><div class="pad">
              <p>{amount(props.byId.get(b().id)!, b().left)} {props.byId.get(b().id)!.name} dengan tanggal {dayText(b().expires)} akan dikurangi dari stok.</p>
              <div class="row"><button class="soft" onClick={() => setOut(null)}>Tidak jadi</button><button class="go danger" disabled={busy()} onClick={discard}>Buang</button></div>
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
    say("Catatan dibatalkan, stok dan modal dikembalikan");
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
              <Show when={props.kind !== "kemas"} fallback={<span class="num"><small>Susut</small>{weight(d.loss)}</span>}><strong>{rp(d.total)}</strong></Show>
            </button></li>}
          </For>
        </ul>
        <Show when={doc()}>
          {(d) => <Modal wide title={d().supplier || props.title} onClose={() => setDoc(null)}><div class="pad">
            <ul class="rows small"><For each={d().lines}>{(l) => <li><span class="grow"><b>{l.name}</b><Show when={l.expires}><small>Kedaluwarsa {dayText(l.expires!)}</small></Show></span><span>{signed(l)}</span><strong>{rp(l.total)}</strong></li>}</For></ul>
            <Show when={!d().voided_at}><button class="soft bad" disabled={busy()} onClick={() => (sure() ? cancel() : setSure(true))}>{sure() ? "Yakin batalkan?" : "Batalkan catatan ini"}</button></Show>
          </div></Modal>}
        </Show>
      </section>
    </Show>
  );
}

type BuyLine = { id: number; count: string; each: string; total: number; expires: string };
function Buy(props: Shared) {
  const [d, set, clear] = useDraft("pos-beli-v1", () => ({ key: uid(), supplier: "", lines: [] as BuyLine[] }));
  const [tick, setTick] = createSignal(0);
  const [busy, run] = useBusy();
  const lines = createMemo(() => d.lines.filter((l) => props.byId.has(l.id)));
  const qty = (l: BuyLine) => { const p = props.byId.get(l.id)!; return Math.round(parseAmount(l.count) * parseAmount(l.each) * (p.kind === "curah" ? 1000 : 1)); };
  const ok = () => lines().length > 0 && lines().every((l) => qty(l) > 0);
  const add = (p: Product) => {
    set("lines", d.lines.length, { id: p.id, count: "1", each: "1", total: 0, expires: "" });
    queueMicrotask(() => document.querySelector<HTMLInputElement>(".doc-line:last-child input")?.select());
  };
  const edit = (l: BuyLine, x: Partial<BuyLine>) => set("lines", (o) => o === unwrap(l), x);
  const save = () => run(async () => {
    await api("POST", "/stock/buy", { key: d.key, supplier: d.supplier, lines: lines().map((l) => ({ id: l.id, qty: qty(l), total: l.total, expires: l.expires || null })) });
    clear();
    await props.saved();
    setTick((n) => n + 1);
    say("Barang masuk dicatat");
  });
  return (
    <>
      <form class="bare" onSubmit={(e) => { e.preventDefault(); if (ok()) save(); }}>
        <Text id="supplier" label="Beli dari" value={d.supplier} onValue={(s) => set("supplier", s)} placeholder="Nama agen atau toko, boleh kosong" />
        <ul class="docs">
          <For each={lines()}>
            {(l, i) => {
              const p = () => props.byId.get(l.id)!;
              const cost = () => (qty(l) > 0 ? averageCost(p(), qty(l), l.total) : p().cost);
              return (
                <li class="doc-line tint">
                  <div class="l-head"><b>{p().name}</b><button type="button" class="x" aria-label={`Hapus ${p().name}`} onClick={() => set("lines", (ls) => ls.filter((x) => x !== unwrap(l)))}>×</button></div>
                  <div class="four">
                    <Text id={`b-n${i()}`} label={p().kind === "curah" ? "Jumlah karung" : "Jumlah dus"} value={l.count} onValue={(count) => edit(l, { count })} />
                    <Text id={`b-e${i()}`} label={p().kind === "curah" ? "Isi tiap karung (kg)" : "Isi tiap dus"} value={l.each} onValue={(each) => edit(l, { each })} />
                    <Num id={`b-t${i()}`} label="Total harga (Rp)" value={l.total} onValue={(total) => edit(l, { total })} />
                    <Text id={`b-x${i()}`} label="Kedaluwarsa" type="date" value={l.expires} onValue={(expires) => edit(l, { expires })} />
                  </div>
                  <p class="sub">Masuk {amountText(p(), qty(l))}. <Show when={l.total}>Modal rata-rata jadi {rp(cost())}{p().kind === "curah" ? "/kg" : ""}, dijual {rp(p().price)}.</Show></p>
                  <Show when={l.total && cost() >= p().price}><p class="warn">Harga jual tidak menutup modal. Naikkan di halaman Barang.</p></Show>
                </li>
              );
            }}
          </For>
        </ul>
        <Pick id="buy-pick" label={lines().length ? "Tambah barang lain" : "Barang yang datang"} list={props.list} onPick={add} />
        <Show when={lines().length}>
          <div class="due"><span>Total pembelian</span><strong>{rp(lines().reduce((s, l) => s + l.total, 0))}</strong></div>
          <button class="go" disabled={!ok() || busy()}>Simpan barang masuk</button>
        </Show>
      </form>
      <Past kind="beli" title="Pembelian sebelumnya" tick={tick()} onChanged={props.saved} />
    </>
  );
}

const gramsOf = (p: Product, n: number) => (p.kind === "curah" ? Math.round(n * 1000) : Math.round(n) * p.grams);
function Repack(props: Shared) {
  const [d, set, clear] = useDraft("pos-kemas-v1", () => ({ key: uid(), from: 0, used: "", lines: [] as { id: number; n: string }[] }));
  const [tick, setTick] = createSignal(0);
  const [busy, run] = useBusy();
  const from = () => props.byId.get(d.from);
  const lines = createMemo(() => d.lines.filter((l) => props.byId.has(l.id)));
  const opened = () => (from() ? gramsOf(from()!, parseAmount(d.used)) : 0);
  const filled = () => lines().filter((l) => parseAmount(l.n) > 0);
  const packed = () => filled().reduce((s, l) => s + gramsOf(props.byId.get(l.id)!, parseAmount(l.n)), 0);
  const native = (p: Product, n: string) => Math.round(parseAmount(n) * (p.kind === "curah" ? 1000 : 1));
  const enough = () => !from() || native(from()!, d.used) <= from()!.stock;
  const ok = () => opened() > 0 && packed() > 0 && packed() <= opened() && enough();
  const noWeight = (p: Product) => p.kind === "pcs" && !p.grams;
  const start = async (p: Product) => {
    set({ from: p.id, used: p.kind === "curah" ? "" : "1", lines: [] });
    // Offer the packs made from this last time.
    const last = (await api<Doc[]>("GET", "/stock/docs?kind=kemas").catch(() => [])).find((x) => !x.voided_at && x.lines.some((l) => l.id === p.id && l.qty < 0));
    if (last && d.from === p.id && !d.lines.length) set("lines", last.lines.filter((l) => l.qty > 0).map((l) => ({ id: l.id, n: "" })));
  };
  const save = () => run(async () => {
    await api("POST", "/stock/repack", { key: d.key, from: d.from, used: native(from()!, d.used), lines: filled().map((l) => ({ id: l.id, qty: native(props.byId.get(l.id)!, l.n) })) });
    clear();
    await props.saved();
    setTick((n) => n + 1);
    say("Kemasan dicatat");
  });
  return (
    <>
      <form class="bare" onSubmit={(e) => { e.preventDefault(); if (ok()) save(); }}>
        <Show when={from()} fallback={<Pick id="from-pick" label="Karung atau curah yang dibuka" list={props.list} skip={noWeight} onPick={start} />}>
          {(p) => (
            <>
              <div class="tint">
                <div class="l-head"><b>{p().name}</b><button type="button" class="link" onClick={clear}>Ganti</button></div>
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
                <p>{weight(packed())} dari {weight(opened())} sudah dikemas. <Show when={packed() <= opened()} fallback={<b class="warn">Lebih {weight(packed() - opened())} dari yang dibuka.</b>}><b>Susut {weight(opened() - packed())}</b>, biayanya ikut dihitung ke modal kemasan.</Show></p>
              </Show>
              <button class="go" disabled={!ok() || busy()}>Simpan kemasan</button>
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
  const real = (p: Product, n: string) => Math.round(parseAmount(n) * (p.kind === "curah" ? 1000 : 1));
  const entered = createMemo(() => Object.entries(d.done).flatMap(([id, x]) => { const p = props.byId.get(+id); return p && x.n.trim() && Number.isFinite(real(p, x.n)) ? [{ p, at: x.at, counted: real(p, x.n) }] : []; }));
  const gaps = () => entered().filter((e) => e.counted !== e.p.stock);
  const worth = () => gaps().reduce((s, e) => s + ((e.counted - e.p.stock) * e.p.cost) / (e.p.kind === "curah" ? 1000 : 1), 0);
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
        <Text id="count-find" label="Cari" scan value={q()} onValue={(v) => { setQ(v); setLimit(80); }} />
        <label class="field"><span>Kategori</span><select id="count-cat" onChange={(e) => { setCat(e.currentTarget.value); setLimit(80); }}><option value="">Semua</option><For each={cats()}>{(c) => <option>{c}</option>}</For></select></label>
      </div>
      <ul class="docs">
        <For each={hits().slice(0, limit())}>
          {(p) => {
            const x = () => d.done[p.id];
            const gap = () => (x()?.n.trim() ? real(p, x()!.n) - p.stock : 0);
            return <li class="pack"><span class="thumb" style={{ "--c": p.color }}><Art p={p} /></span><span class="grow"><b>{p.name}</b><small>Tercatat {stockText(p)}</small></span>
              <Show when={gap()}><span class="pill" classList={{ bad: gap() < 0 }}>{gap() > 0 ? "+" : "−"}{amountText(p, Math.abs(gap()))}</span></Show>
              <label class="field"><span class="hide">Hasil hitung {p.name}</span><input id={`c-${p.id}`} inputmode="decimal" autocomplete="off" value={x()?.n ?? ""} onInput={(e) => set("done", String(p.id), { at: Date.now(), n: e.currentTarget.value })} /></label>
              <span>{p.kind === "curah" ? "kg" : p.unit}</span></li>;
          }}
        </For>
      </ul>
      <Show when={hits().length > limit()}><button class="soft more" onClick={() => setLimit((n) => n + 100)}>Tampilkan lagi</button></Show>
      <Show when={entered().length}>
        <div class="savebar"><p><b>{num(entered().length)} barang dihitung</b>, {num(gaps().length)} selisih<Show when={worth()}>, nilai modal {rp(Math.round(worth()))}</Show></p><button class="go" disabled={busy()} onClick={save}>Simpan hitungan</button></div>
      </Show>
      <Past kind="hitung" title="Hitungan sebelumnya" tick={tick()} onChanged={props.saved} />
    </>
  );
}

export function Stock(props: { onChanged: () => Promise<void>; onLeave: () => void }) {
  const [list, setList] = createSignal<Product[]>();
  const [tab, setTab] = createSignal<(typeof TABS)[number][0]>("cek");
  const load = () => api<Product[]>("GET", "/products").then((l) => void setList(l));
  onMount(() => load().catch((e) => { say(message(e)); props.onLeave(); }));
  const byId = createMemo(() => new Map((list() ?? []).map((p) => [p.id, p])));
  const saved = async () => { await load(); await props.onChanged(); };
  const shared = () => ({ list: list()!, byId: byId(), saved });
  return (
    <main class="page mid">
      <h1>Stok</h1>
      <div class="seg tabs"><For each={TABS}>{([id, name]) => <button aria-pressed={tab() === id} onClick={() => setTab(id)}>{name}</button>}</For></div>
      <Show when={list()}>
        <Switch>
          <Match when={tab() === "cek"}><Check {...shared()} /></Match>
          <Match when={tab() === "beli"}><Buy {...shared()} /></Match>
          <Match when={tab() === "kemas"}><Repack {...shared()} /></Match>
          <Match when={tab() === "hitung"}><Count {...shared()} /></Match>
        </Switch>
      </Show>
    </main>
  );
}
