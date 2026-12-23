import { createMemo, createResource, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { api, loginAsk } from "./api.ts";
import { add, amountOf, Columns, hourBars, iso, Split, type Day, type Hour, type Row } from "./charts.tsx";
import { Trend } from "./Dashboard.tsx";
import { openSale } from "./History.tsx";
import { setGoodsTab } from "./Labels.tsx";
import { buildIndex, num, rp, search, type Product } from "./pos.ts";
import { SpanPick, spanBars, type Span } from "./Reports.tsx";
import { since } from "./Till.tsx";
import { digits, message, Modal, say, useBusy } from "./ui.tsx";

type Figures = { total: number; count: number; profit: number; known: number; discount: number; voided: number; voided_total: number; cash_out: number; bought: number; thrown: number; counted: number };
type Gain = Row & { profit: number; known: number };
type Sold = Gain & { id: number; kind: "pcs" | "curah"; unit: string; qty: number };
type Board = {
  today: Figures; last_week: number | null; now: Figures; before: Figures | null;
  days: (Day & { profit: number })[]; hours: Hour[]; methods: Row[]; cats: Gain[]; products: Sold[]; suppliers: Row[];
  staff: (Row & { voided: number; discount: number })[]; tills: { id: number; cashier: string; at: number; gap: number }[];
  voids: { id: number; at: number; total: number; reason: string; cashier: string; by: string | null }[];
  discounts: { id: number; at: number; total: number; off: number; cashier: string; by: string | null }[];
  cash_out: { at: number; total: number; note: string; cashier: string }[];
  stock: { products: number; cost: number; price: number; no_cost: number; empty: number; negative: number };
  idle: { count: number; cost: number }; expired: { count: number; cost: number };
  at_loss: { id: number; name: string; kind: string; cost: number; price: number; whole: boolean }[];
  low: number; expiring: number; labels: number; open: { cashier: string; at: number } | null;
};
const percent = (part: number, of: number) => `${num(Math.round((part / of) * 1000) / 10)}%`;
/** Profit of the sales whose cost is known, as a share of those same sales. */
const margin = (x: { profit: number; known: number }) => (x.known ? percent(x.profit, x.known) : "Belum ada");

const FEW = 6;
/** The first few of a list, and the rest when asked. */
function Short<T>(props: { title: string; note?: string; none: string; rows: T[]; children: (x: T) => JSX.Element }) {
  const [all, setAll] = createSignal(false);
  return (
    <div><h2>{props.title}</h2>
      <Show when={props.note}><p class="sub">{props.note}</p></Show>
      <Show when={props.rows.length} fallback={<p class="sub">{props.none}</p>}>
        <ul class="rows even"><For each={props.rows.slice(0, all() ? undefined : FEW)}>{(x) => props.children(x)}</For></ul>
        <Show when={props.rows.length > FEW}><button class="link" onClick={() => setAll((v) => !v)}>{all() ? "Tampilkan sedikit" : `Lihat semua ${num(props.rows.length)}`}</button></Show>
      </Show>
    </div>
  );
}
const Fact = (props: { name: string; value: string; bad?: boolean; children?: JSX.Element }) => <li><span>{props.name}</span><strong classList={{ short: props.bad }}>{props.value}</strong><small>{props.children}</small></li>;

/** Cost prices, for goods that were in the shop before purchases were recorded. */
function Costs(props: { onClose: () => void; onSaved: () => void }) {
  const [list, setList] = createSignal<Product[]>([]);
  const [every, setEvery] = createSignal(false);
  const [q, setQ] = createSignal("");
  const [typed, setTyped] = createSignal<Record<number, number>>({});
  const [busy, run] = useBusy();
  onMount(() => api<Product[]>("GET", "/products").then((l) => { setList(l); setEvery(l.every((p) => p.cost)); }, (e) => { say(message(e)); props.onClose(); }));
  const index = createMemo(() => buildIndex(list().filter((p) => every() || !p.cost)));
  const hits = createMemo(() => search(index(), q()));
  const changed = () => list().filter((p) => typed()[p.id] && typed()[p.id] !== p.cost);
  const save = () => run(async () => {
    const r = await api<{ saved: number }>("POST", "/costs", changed().map((p) => ({ id: p.id, was: p.cost, cost: typed()[p.id] })));
    say(`Modal ${num(r.saved)} barang disimpan`);
    props.onSaved();
  });
  return (
    <Modal wide guard title="Modal barang" onClose={props.onClose}>
      <form data-steps onSubmit={(e) => { e.preventDefault(); if (changed().length) save(); }}>
        <p class="sub">Harga beli per buah, atau per kg untuk curah. Setelah ini, Barang masuk memperbaruinya sendiri.</p>
        <div class="seg"><button type="button" aria-pressed={!every()} onClick={() => setEvery(false)}>Belum diisi</button><button type="button" aria-pressed={every()} onClick={() => setEvery(true)}>Semua barang</button></div>
        <div class="head"><input id="cost-find" class="find" placeholder="Cari barang" aria-label="Cari barang" autocomplete="off" value={q()} onInput={(e) => setQ(e.currentTarget.value)} /></div>
        <ul class="docs costs">
          <For each={hits().slice(0, 100)} fallback={<li class="sub">{q() ? "Barang tidak ditemukan." : "Semua barang sudah ada modalnya."}</li>}>
            {(p) => { const n = () => typed()[p.id] ?? p.cost; return (
              <li class="pack"><span class="grow"><b>{p.name}</b><small>Dijual {rp(p.price)}{p.kind === "curah" ? "/kg" : ""}{n() ? `, untung ${percent(p.price - n(), p.price)}` : ""}</small></span>
                <Show when={n() > p.price}><span class="pill bad">Di atas harga jual</span></Show>
                <label class="field"><input id={`m-${p.id}`} inputmode="numeric" autocomplete="off" aria-label={`Modal ${p.name}`} placeholder="Modal" value={n() ? num(n()) : ""} onInput={(e) => { const v = digits(e.currentTarget.value); setTyped((o) => ({ ...o, [p.id]: v })); e.currentTarget.value = v ? num(v) : ""; }} /></label></li>
            ); }}
          </For>
        </ul>
        <Show when={hits().length > 100}><p class="sub">Menampilkan 100 dari {num(hits().length)}. Cari untuk melihat yang lain.</p></Show>
        <div class="row"><button class="go" data-k="F9" disabled={busy() || !changed().length}>Simpan {changed().length ? `${num(changed().length)} modal` : "modal"}</button></div>
      </form>
    </Modal>
  );
}

export function Admin(props: { backupError: string | null; onGo: (page: string) => void }) {
  const [span, setSpan] = createSignal<Span>([iso(add(new Date(), -29)), iso(new Date())]);
  const [r, { refetch }] = createResource(span, async (s) => { try { return { span: s, ...(await api<Board>("GET", `/admin?from=${s[0]}&to=${s[1]}`)) }; } catch (e) { say(message(e)); } });
  const [by, setBy] = createSignal<"total" | "profit">("total");
  const [costs, setCosts] = createSignal(false);
  onMount(() => { const t = setInterval(() => { if (!loginAsk() && !document.hidden && !costs()) void refetch(); }, 60_000); onCleanup(() => clearInterval(t)); });
  const x = () => r.latest!;
  const old = () => x().before;
  const when = (ms: number) => since(ms);
  const gaps = createMemo(() => (r.latest?.tills ?? []).filter((t) => t.gap));
  const short = () => gaps().filter((t) => t.gap < 0);
  const alerts = createMemo(() => {
    const d = r.latest;
    if (!d) return [];
    const n = (k: number, what: string) => `${num(k)} ${what}`;
    const all: [boolean, string, string, string, () => void, boolean][] = [
      [!!props.backupError, "Cadangan data gagal", props.backupError ?? "", "Pengaturan", () => props.onGo("atur"), true],
      [d.expired.count > 0, n(d.expired.count, "barang lewat tanggal"), "Keluarkan dari rak", "Stok", () => props.onGo("stok"), true],
      [d.at_loss.length > 0, n(d.at_loss.length, "barang dijual di bawah modal"), d.at_loss.slice(0, 3).map((p) => `${p.name} (modal ${rp(p.cost)}, ${p.whole ? "grosir" : "jual"} ${rp(p.price)})`).join(", "), "Barang", () => { setGoodsTab("daftar"); props.onGo("barang"); }, true],
      [short().length > 0, n(short().length, "kali uang laci kurang"), `Jumlahnya ${rp(-short().reduce((s, t) => s + t.gap, 0))} di periode ini`, "Kas", () => props.onGo("kas"), true],
      [d.stock.negative > 0, n(d.stock.negative, "stok di bawah nol"), "Terjual lebih banyak dari yang tercatat, perlu dihitung", "Stok", () => props.onGo("stok"), true],
      [d.stock.no_cost > 0, n(d.stock.no_cost, "barang belum ada modalnya"), "Labanya belum bisa dihitung", "Isi modal", () => setCosts(true), false],
      [d.low > 0, n(d.low, "barang perlu dibeli"), `${num(d.stock.empty)} barang stoknya sudah habis`, "Stok", () => props.onGo("stok"), false],
      [d.labels > 0, n(d.labels, "label harga perlu diganti"), "Harganya berubah, labelnya belum dicetak", "Label", () => { setGoodsTab("label"); props.onGo("barang"); }, false],
    ];
    return all.filter(([on]) => on);
  });
  const known = createMemo(() => (r.latest?.products ?? []).filter((p) => p.known));
  // One sale says little about a margin, but selling at a loss always matters.
  const thin = createMemo(() => known().filter((p) => p.profit <= 0 || p.count >= 3).sort((a, b) => a.profit / a.known - b.profit / b.known));
  const cats = createMemo(() => [...(r.latest?.cats ?? [])].sort((a, b) => b.total - a.total));
  const staff = createMemo(() => (r.latest?.staff ?? []).map((s) => ({ ...s, gap: gaps().filter((t) => t.cashier === s.name).reduce((n, t) => n + t.gap, 0) })));
  const than = (n: string) => `dari ${n}`;
  const bill = (id: number) => { openSale(id); props.onGo("riwayat"); };
  const save = () => {
    const cell = (s: string) => `"${(/^[=+\-@]/.test(s) ? "'" + s : s).replaceAll('"', '""')}"`; // a name must never run as a formula
    const lines = x().products.map((p) => [cell(p.name), p.kind === "curah" ? String(p.qty / 1000).replace(".", ",") : p.qty, cell(p.unit), p.total, p.known ? p.known - p.profit : "", p.known ? p.profit : "", p.count].join(";"));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeffBarang;Jumlah;Satuan;Penjualan;Modal;Laba kotor;Transaksi\r\n" + lines.join("\r\n")], { type: "text/csv" }));
    a.download = `laba-${x().span[0]}-${x().span[1]}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const Earned = (p: { row: Sold }) => <li class="flat"><span class="grow"><b>{p.row.name}</b><small>{amountOf(p.row, p.row.qty)}, terjual {rp(p.row.total)}</small></span><span class="pill" classList={{ bad: p.row.profit < 0 }}>{margin(p.row)}</span><strong classList={{ short: p.row.profit < 0 }}>{rp(p.row.profit)}</strong></li>;
  return (
    <main class="page">
      <h1>Admin</h1>
      <Show when={r.latest}>
        <div class="hero">
          <div><span>Penjualan hari ini</span><strong>{rp(x().today.total)}</strong>
            <p><Trend now={x().today.total} before={x().last_week} than={`dari hari yang sama minggu lalu, sampai jam yang sama (${rp(x().last_week ?? 0)})`} none="Belum ada penjualan di hari yang sama minggu lalu" /></p></div>
          <dl>
            <dt>Laba kotor hari ini</dt><dd>{x().today.known ? rp(x().today.profit) : "Modal belum diisi"}</dd>
            <dt>Transaksi</dt><dd>{num(x().today.count)}</dd>
            <dt>Kas keluar</dt><dd>{rp(x().today.cash_out)}</dd>
            <dt>Batal</dt><dd>{num(x().today.voided)}</dd>
            <dt>Kasir</dt><dd>{x().open ? `${x().open!.cashier}, sejak ${since(x().open!.at)}` : "Belum dibuka"}</dd>
          </dl>
        </div>
        <section><h2>Perlu perhatian</h2>
          <ul class="rows even"><For each={alerts()} fallback={<li class="sub">Tidak ada. Semuanya beres.</li>}>{([, title, about, name, act, bad]) => <li class="flat"><span class="pill" classList={{ bad, soon: !bad }}>{bad ? "Penting" : "Cek"}</span><span class="grow"><b>{title}</b><small>{about}</small></span><button class="soft" onClick={act}>{name}</button></li>}</For></ul>
        </section>
        <section>
          <SpanPick span={span()} onSpan={setSpan} />
          <ul class="facts stats">
            <Fact name="Penjualan" value={rp(x().now.total)}><Trend now={x().now.total} before={old()?.total ?? null} than={than(rp(old()?.total ?? 0))} none="Belum ada pembanding" /></Fact>
            <Fact name="Laba kotor" value={x().now.known ? rp(x().now.profit) : "Belum ada"} bad={x().now.profit < 0}><Show when={x().now.known} fallback="Isi modal barang dulu"><Trend now={x().now.profit} before={old() && old()!.profit > 0 ? old()!.profit : null} than={than(rp(old()?.profit ?? 0))} none="Belum ada pembanding" /></Show></Fact>
            <Fact name="Margin laba" value={margin(x().now)}>{old()?.known ? `Sebelumnya ${margin(old()!)}` : "Laba dibagi penjualan"}</Fact>
            <Fact name="Transaksi" value={num(x().now.count)}><Trend now={x().now.count} before={old()?.count ?? null} than={than(num(old()?.count ?? 0))} none="Belum ada pembanding" /></Fact>
            <Fact name="Rata-rata belanja" value={rp(x().now.count ? Math.round(x().now.total / x().now.count) : 0)}>{old()?.count ? `Sebelumnya ${rp(Math.round(old()!.total / old()!.count))}` : "Per transaksi"}</Fact>
            <Fact name="Diskon diberikan" value={rp(x().now.discount)}>{old() ? `Sebelumnya ${rp(old()!.discount)}` : "Dari harga normal"}</Fact>
            <Fact name="Belanja ke agen" value={rp(x().now.bought)}>{old() ? `Sebelumnya ${rp(old()!.bought)}` : "Total barang masuk"}</Fact>
            <Fact name="Kas keluar" value={rp(x().now.cash_out)}>{old() ? `Sebelumnya ${rp(old()!.cash_out)}` : "Diambil dari laci"}</Fact>
          </ul>
          <p class="sub">{old() ? "Dibandingkan dengan periode sebelumnya yang sama panjang. " : ""}Laba kotor adalah penjualan dikurangi modal barang, belum dikurangi gaji, sewa, dan kas keluar.<Show when={x().now.total && x().now.known < x().now.total * 0.995}> Laba baru dihitung dari {percent(x().now.known, x().now.total)} penjualan, karena modal barang lainnya belum diisi.</Show></p>
        </section>
        <section>
          <div class="head"><h2 class="hide">Grafik</h2><div class="seg"><button data-k={by() === "profit" ? "F8" : undefined} aria-pressed={by() === "total"} onClick={() => setBy("total")}>Penjualan</button><button data-k={by() === "total" ? "F8" : undefined} aria-pressed={by() === "profit"} onClick={() => setBy("profit")}>Laba kotor</button></div><span class="grow" /><button class="soft small" data-k="F6" onClick={() => setCosts(true)}>Isi modal barang</button><button class="soft small" data-k="F4" disabled={!x().products.length} onClick={save}>Unduh CSV</button></div>
          <Columns title={by() === "total" ? "Penjualan" : "Laba kotor"} what={by() === "total" ? "Penjualan" : "Laba kotor"} first="Tanggal" bars={spanBars(x().days.map((d) => ({ ...d, total: d[by()] })), x().span)} note={by() === "profit" && x().days.some((d) => d.profit < 0) ? `${num(x().days.filter((d) => d.profit < 0).length)} hari rugi, batangnya kosong. Angkanya ada di tabel.` : undefined} />
        </section>
        <section class="pair">
          <Short title="Paling untung" none="Belum ada, atau modalnya belum diisi." rows={known().filter((p) => p.profit > 0)}>{(p) => <Earned row={p} />}</Short>
          <Short title="Untung paling tipis" none="Belum cukup penjualan untuk dinilai." rows={thin()}>{(p) => <Earned row={p} />}</Short>
        </section>
        <section><h2>Kategori</h2>
          <Show when={cats().length} fallback={<p class="sub">Belum ada penjualan.</p>}>
            <table class="wide-table"><thead><tr><th>Nama</th><th>Penjualan</th><th>Bagian</th><th>Laba kotor</th><th>Margin</th></tr></thead><tbody><For each={cats()}>{(c) => <tr><td>{c.name}</td><td>{rp(c.total)}</td><td>{percent(c.total, x().now.total || 1)}</td><td classList={{ short: c.profit < 0 }}>{c.known ? rp(c.profit) : "–"}</td><td>{c.known ? margin(c) : "–"}</td></tr>}</For></tbody></table>
          </Show>
        </section>
        <section><h2>Uang di stok</h2>
          <ul class="facts stats">
            <Fact name="Modal di rak sekarang" value={rp(x().stock.cost)}>{x().stock.no_cost ? `${num(x().stock.no_cost)} barang belum ada modalnya` : `${num(x().stock.products)} barang`}</Fact>
            <Fact name="Kalau semua terjual" value={rp(x().stock.price)}>Dengan harga jual sekarang</Fact>
            <Fact name="Tidak laku 60 hari" value={rp(x().idle.cost)}>{num(x().idle.count)} barang, dihitung dari modal</Fact>
            <Fact name="Lewat tanggal" value={rp(x().expired.cost)} bad={x().expired.count > 0}>{num(x().expired.count)} barang masih di stok</Fact>
            <Fact name="Dibuang" value={rp(x().now.thrown)}>Di periode ini</Fact>
            <Fact name="Selisih hitung stok" value={rp(x().now.counted)} bad={x().now.counted < 0}>{x().now.counted < 0 ? "Barang kurang" : x().now.counted > 0 ? "Barang lebih" : "Tidak ada selisih"} di periode ini</Fact>
          </ul>
        </section>
        <section><h2>Kasir</h2>
          <Show when={staff().length} fallback={<p class="sub">Belum ada penjualan.</p>}>
            <table class="wide-table"><thead><tr><th>Nama</th><th>Penjualan</th><th>Transaksi</th><th>Rata-rata</th><th>Diskon</th><th>Batal</th><th>Selisih laci</th></tr></thead>
              <tbody><For each={staff()}>{(c) => <tr><td>{c.name}</td><td>{rp(c.total)}</td><td>{num(c.count)}</td><td>{rp(c.count ? Math.round(c.total / c.count) : 0)}</td><td>{rp(c.discount)}</td><td>{num(c.voided)}</td><td classList={{ short: c.gap < 0 }}>{c.gap ? `${c.gap < 0 ? "Kurang" : "Lebih"} ${rp(Math.abs(c.gap))}` : "Pas"}</td></tr>}</For></tbody></table>
          </Show>
        </section>
        <section class="pair">
          <Short title="Transaksi batal" note={x().now.voided ? `${num(x().now.voided)} transaksi, ${rp(x().now.voided_total)}` : undefined} none="Tidak ada di periode ini." rows={x().voids}>{(v) => <li><button onClick={() => bill(v.id)}><span class="grow"><b>{v.reason}</b><small>{when(v.at)}, kasir {v.cashier}{v.by && v.by !== v.cashier ? `, izin ${v.by}` : ""}</small></span><strong>{rp(v.total)}</strong></button></li>}</Short>
          <Short title="Diskon terbesar" none="Tidak ada di periode ini." rows={x().discounts}>{(v) => <li><button onClick={() => bill(v.id)}><span class="grow"><b>{percent(v.off, v.total + v.off)} dari {rp(v.total + v.off)}</b><small>{when(v.at)}, kasir {v.cashier}{v.by ? `, izin ${v.by}` : ""}</small></span><strong>{rp(v.off)}</strong></button></li>}</Short>
        </section>
        <section class="pair">
          <Short title="Selisih uang laci" none="Semua hitungan laci pas." rows={gaps()}>{(t) => <li class="flat"><span class="grow"><b>{t.cashier}</b><small>Ditutup {when(t.at)}</small></span><span class="pill" classList={{ bad: t.gap < 0, soon: t.gap > 0 }}>{t.gap < 0 ? "Kurang" : "Lebih"} {rp(Math.abs(t.gap))}</span></li>}</Short>
          <Short title="Kas keluar" none="Tidak ada di periode ini." rows={x().cash_out}>{(m) => <li class="flat"><span class="grow"><b>{m.note}</b><small>{when(m.at)}, kasir {m.cashier}</small></span><strong>{rp(m.total)}</strong></li>}</Short>
        </section>
        <section class="pair">
          <Split title="Cara bayar" none="Belum ada penjualan." rows={x().methods} />
          <Split title="Belanja per agen" none="Belum ada barang masuk di periode ini." rows={x().suppliers} />
        </section>
        <Columns title="Jam ramai" first="Jam" bars={hourBars(x().hours)} />
        <p><button class="link" onClick={() => props.onGo("laporan")}>Barang yang naik, turun, dan sering dibeli bersama ada di Laporan, Analisis</button></p>
      </Show>
      <Show when={costs()}><Costs onClose={() => setCosts(false)} onSaved={() => { setCosts(false); void refetch(); }} /></Show>
    </main>
  );
}
