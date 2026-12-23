import { createMemo, createResource, createSignal, For, Match, Show, Switch } from "solid-js";
import { api } from "./api.ts";
import { Analysis } from "./Analysis.tsx";
import { Dashboard } from "./Dashboard.tsx";
import { add, amountOf, change, Columns, dayBars, hourBars, iso, parse, Split, type Bar, type Day, type Hour, type Row } from "./charts.tsx";
import { num, rp, type Product } from "./pos.ts";
import { message, say } from "./ui.tsx";

type Report = {
  total: number; count: number; before: number; discount: number; voided: number; bought: number;
  days: Day[]; hours: Hour[];
  methods: Row[]; cashiers: Row[]; cats: Row[]; products: (Row & { id: number; kind: "pcs" | "curah"; unit: string; qty: number })[];
};

const PRESETS: [string, () => [Date, Date]][] = [
  ["Hari ini", () => [new Date(), new Date()]],
  ["Kemarin", () => [add(new Date(), -1), add(new Date(), -1)]],
  ["7 hari", () => [add(new Date(), -6), new Date()]],
  ["30 hari", () => [add(new Date(), -29), new Date()]],
  ["Bulan ini", () => { const n = new Date(); return [new Date(n.getFullYear(), n.getMonth(), 1), n]; }],
];
export type Span = [string, string];
/** Which days a report is about: a shortcut or two dates. */
export function SpanPick(props: { span: Span; onSpan: (s: Span) => void }) {
  const span = () => props.span;
  const active = (f: () => [Date, Date]) => { const [a, b] = f().map(iso); return span()[0] === a && span()[1] === b; };
  return (
    <div class="head filters">
      <div class="chips"><For each={PRESETS}>{([n, f]) => <button aria-pressed={active(f)} onClick={() => props.onSpan(f().map(iso) as Span)}>{n}</button>}</For></div>
      <input id="r-from" type="date" aria-label="Dari tanggal" value={span()[0]} max={span()[1]} onChange={(e) => { const v = e.currentTarget.value; if (v) props.onSpan([v, v > span()[1] ? v : span()[1]]); }} />
      <span>sampai</span>
      <input id="r-to" type="date" aria-label="Sampai tanggal" value={span()[1]} min={span()[0]} onChange={(e) => { const v = e.currentTarget.value; if (v) props.onSpan([v < span()[0] ? v : span()[0], v]); }} />
    </div>
  );
}
/** One bar for each day, or for each month over a long stretch. */
export function spanBars(rows: Day[], span: Span): Bar[] {
  const [a, b] = span.map(parse);
  const n = Math.round((b.getTime() - a.getTime()) / 864e5) + 1;
  if (n <= 62) return dayBars(rows, a, n);
  const months: Bar[] = [];
  for (let d = new Date(a.getFullYear(), a.getMonth(), 1); d <= b; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    const mine = rows.filter((v) => v.day.startsWith(iso(d).slice(0, 7)));
    months.push({ label: d.toLocaleDateString("id-ID", { month: "short" }), full: d.toLocaleDateString("id-ID", { month: "long", year: "numeric" }), total: mine.reduce((s, v) => s + v.total, 0), count: mine.reduce((s, v) => s + v.count, 0) });
  }
  return months;
}
export function Sales() {
  const [span, setSpan] = createSignal<Span>([iso(add(new Date(), -6)), iso(new Date())]);
  const [r] = createResource(span, ([a, b]) => api<Report>("GET", `/report?from=${a}&to=${b}`).catch((e) => void say(message(e))));
  const [by, setBy] = createSignal<"total" | "count">("total");
  const [limit, setLimit] = createSignal(10);
  const days = createMemo<Bar[]>(() => {
    const x = r();
    if (!x) return [];
    return spanBars(x.days, span());
  });
  const best = createMemo(() => [...(r()?.products ?? [])].sort((a, b) => b[by()] - a[by()]));
  const diff = () => change(r()!.total, r()!.before);
  const save = () => {
    const cell = (s: string) => `"${(/^[=+\-@]/.test(s) ? "'" + s : s).replaceAll('"', '""')}"`; // a name must never run as a formula
    const rows = best().map((p) => [cell(p.name), p.kind === "curah" ? String(p.qty / 1000).replace(".", ",") : p.qty, cell(p.unit), p.total, p.count].join(";"));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeffBarang;Jumlah;Satuan;Penjualan;Transaksi\r\n" + rows.join("\r\n")], { type: "text/csv" }));
    a.download = `penjualan-${span()[0]}-${span()[1]}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <>
      <SpanPick span={span()} onSpan={setSpan} />
      <Show when={r()}>
        {(x) => (
          <>
            <div class="hero">
              <div><span>Penjualan</span><strong>{rp(x().total)}</strong>
                <Show when={diff() !== null} fallback={<p class="sub">Belum ada penjualan di periode sebelumnya untuk dibandingkan</p>}><p>{diff()! > 0 ? "Naik" : diff()! < 0 ? "Turun" : "Sama"} {diff() ? `${Math.abs(diff()!)}% ` : ""}dari {rp(x().before)} di periode sebelumnya{span()[1] >= iso(new Date()) ? ", sampai jam yang sama" : ""}</p></Show></div>
              <dl><dt>Transaksi</dt><dd>{num(x().count)}</dd><dt>Rata-rata per transaksi</dt><dd>{rp(x().count ? Math.round(x().total / x().count) : 0)}</dd><dt>Diskon diberikan</dt><dd>{rp(x().discount)}</dd><dt>Transaksi batal</dt><dd>{num(x().voided)}</dd><dt>Belanja ke agen</dt><dd>{rp(x().bought)}</dd></dl>
            </div>
            <Show when={x().count} fallback={<p class="sub">Tidak ada penjualan di tanggal ini.</p>}>
              <Show when={days().length > 1}><Columns title={days().length && span()[0] && days()[0].full.match(/\d{4}/) ? "Penjualan per bulan" : "Penjualan per hari"} first="Tanggal" bars={days()} /></Show>
              <section>
                <div class="head"><h2>Barang terlaris</h2><div class="seg"><button data-k={by() === "count" ? "F8" : undefined} aria-pressed={by() === "total"} onClick={() => setBy("total")}>Rupiah</button><button data-k={by() === "total" ? "F8" : undefined} aria-pressed={by() === "count"} onClick={() => setBy("count")}>Sering dibeli</button></div><button class="soft small" data-k="F4" onClick={save}>Unduh CSV</button></div>
                <ol class="best"><For each={best().slice(0, limit())}>{(p) => <li><span class="grow"><b>{p.name}</b><div class="track"><i style={{ width: `${(p[by()] / best()[0][by()]) * 100}%` }} /></div></span><span class="num">{amountOf(p, p.qty)}</span><span class="num">{num(p.count)}×</span><strong>{rp(p.total)}</strong></li>}</For></ol>
                <Show when={best().length > limit()}><button class="soft more" onClick={() => setLimit((n) => n + 40)}>Tampilkan lagi</button></Show>
              </section>
              <Columns title="Jam ramai" first="Jam" bars={hourBars(x().hours)} />
              <div class="three"><Split title="Kategori" rows={x().cats} /><Split title="Cara bayar" rows={x().methods} /><Split title="Kasir" rows={x().cashiers} /></div>
            </Show>
          </>
        )}
      </Show>
    </>
  );
}

const TABS = [["dasbor", "Dashboard"], ["jual", "Penjualan"], ["analisis", "Analisis"]] as const;
const [tab, setTab] = createSignal<(typeof TABS)[number][0]>("dasbor");

export function Reports(props: { products: Product[]; onStock?: () => void; onBundle?: (ids: number[]) => void }) {
  const byId = createMemo(() => new Map(props.products.map((p) => [p.id, p])));
  return (
    <main class="page">
      <h1>Laporan</h1>
      <div class="seg tabs"><For each={TABS}>{([id, name]) => <button aria-pressed={tab() === id} onClick={() => setTab(id)}>{name}</button>}</For></div>
      <Switch>
        <Match when={tab() === "dasbor"}><Dashboard byId={byId()} onStock={props.onStock} /></Match>
        <Match when={tab() === "jual"}><Sales /></Match>
        <Match when={tab() === "analisis"}><Analysis byId={byId()} onBundle={props.onBundle} /></Match>
      </Switch>
    </main>
  );
}
