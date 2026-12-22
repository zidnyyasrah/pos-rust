import { createMemo, createResource, createSignal, For, Show } from "solid-js";
import { api } from "./api.ts";
import { num, rp } from "./pos.ts";
import { message, say } from "./ui.tsx";

type Row = { name: string; total: number; count: number };
type Report = {
  total: number; count: number; before: number; discount: number; voided: number; bought: number;
  days: { day: string; total: number; count: number }[]; hours: { hour: number; total: number; count: number }[];
  methods: Row[]; cashiers: Row[]; cats: Row[]; products: (Row & { id: number; kind: "pcs" | "curah"; unit: string; qty: number })[];
};
type Bar = { label: string; full: string; total: number; count: number };

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const add = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const parse = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const PRESETS: [string, () => [Date, Date]][] = [
  ["Hari ini", () => [new Date(), new Date()]],
  ["Kemarin", () => [add(new Date(), -1), add(new Date(), -1)]],
  ["7 hari", () => [add(new Date(), -6), new Date()]],
  ["30 hari", () => [add(new Date(), -29), new Date()]],
  ["Bulan ini", () => { const n = new Date(); return [new Date(n.getFullYear(), n.getMonth(), 1), n]; }],
];
/** 1.250.000 becomes 1,25 jt on an axis. */
const short = (n: number) => (n >= 1e9 ? `${num(+(n / 1e9).toFixed(1))} M` : n >= 1e6 ? `${num(+(n / 1e6).toFixed(2))} jt` : n >= 1e3 ? `${num(Math.round(n / 1e3))} rb` : num(n));
/** A round top for the axis: 1, 2 or 5 times a power of ten. */
function roof(n: number) {
  const p = 10 ** Math.floor(Math.log10(Math.max(n, 1)));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((x) => x >= n)!;
}

function Columns(props: { title: string; first: string; bars: Bar[] }) {
  const [at, setAt] = createSignal(-1);
  const top = createMemo(() => roof(Math.max(...props.bars.map((b) => b.total))));
  const step = () => Math.ceil(props.bars.length / 8);
  return (
    <section>
      <h2>{props.title}</h2>
      <div class="chart" onPointerLeave={() => setAt(-1)}>
        <div class="axis"><span>{short(top())}</span><span>{short(top() / 2)}</span><span>0</span></div>
        <div class="plot">
          <For each={props.bars}>
            {(b, i) => (
              <div class="col" classList={{ on: at() === i() }} onPointerEnter={() => setAt(i())}>
                <i style={{ height: `${(b.total / top()) * 100}%` }} />
                <Show when={i() % step() === 0}><span>{b.label}</span></Show>
                <Show when={at() === i()}><div class="tip" classList={{ left: i() > props.bars.length / 2 }}><b>{rp(b.total)}</b>{b.full}, {num(b.count)} transaksi</div></Show>
              </div>
            )}
          </For>
        </div>
      </div>
      <details><summary>Lihat angkanya</summary>
        <table><thead><tr><th>{props.first}</th><th>Penjualan</th><th>Transaksi</th></tr></thead><tbody><For each={props.bars.filter((b) => b.count)}>{(b) => <tr><td>{b.full}</td><td>{rp(b.total)}</td><td>{num(b.count)}</td></tr>}</For></tbody></table>
      </details>
    </section>
  );
}

function Split(props: { title: string; rows: Row[] }) {
  const all = () => props.rows.reduce((s, r) => s + r.total, 0) || 1;
  return (
    <section><h2>{props.title}</h2>
      <ul class="split"><For each={props.rows}>{(r) => <li><span>{r.name}</span><b>{rp(r.total)}</b><div class="track"><i style={{ width: `${(r.total / all()) * 100}%` }} /></div><small>{Math.round((r.total / all()) * 100)}%</small></li>}</For></ul>
    </section>
  );
}

export function Reports() {
  const [span, setSpan] = createSignal<[string, string]>([iso(add(new Date(), -6)), iso(new Date())]);
  const [r] = createResource(span, ([a, b]) => api<Report>("GET", `/report?from=${a}&to=${b}`).catch((e) => void say(message(e))));
  const [by, setBy] = createSignal<"total" | "count">("total");
  const [limit, setLimit] = createSignal(10);
  const days = createMemo<Bar[]>(() => {
    const x = r();
    if (!x) return [];
    const [a, b] = span().map(parse);
    const n = Math.round((b.getTime() - a.getTime()) / 864e5) + 1;
    const long: Intl.DateTimeFormatOptions = { weekday: "long", day: "numeric", month: "long" };
    if (n <= 62) {
      const m = new Map(x.days.map((d) => [d.day, d]));
      return Array.from({ length: n }, (_, i) => { const d = add(a, i), v = m.get(iso(d)); return { label: d.toLocaleDateString("id-ID", n <= 7 ? { weekday: "short", day: "numeric" } : { day: "numeric", month: "short" }), full: d.toLocaleDateString("id-ID", long), total: v?.total ?? 0, count: v?.count ?? 0 }; });
    }
    const months: Bar[] = [];
    for (let d = new Date(a.getFullYear(), a.getMonth(), 1); d <= b; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
      const mine = x.days.filter((v) => v.day.startsWith(iso(d).slice(0, 7)));
      months.push({ label: d.toLocaleDateString("id-ID", { month: "short" }), full: d.toLocaleDateString("id-ID", { month: "long", year: "numeric" }), total: mine.reduce((s, v) => s + v.total, 0), count: mine.reduce((s, v) => s + v.count, 0) });
    }
    return months;
  });
  const hours = createMemo<Bar[]>(() => {
    const h = r()?.hours ?? [];
    if (!h.length) return [];
    const m = new Map(h.map((x) => [x.hour, x]));
    const from = h[0].hour, to = h.at(-1)!.hour;
    return Array.from({ length: to - from + 1 }, (_, i) => { const v = m.get(from + i); return { label: `${from + i}.00`, full: `Jam ${from + i}.00 sampai ${from + i + 1}.00`, total: v?.total ?? 0, count: v?.count ?? 0 }; });
  });
  const best = createMemo(() => [...(r()?.products ?? [])].sort((a, b) => b[by()] - a[by()]));
  const amount = (p: Report["products"][number]) => (p.kind === "curah" ? `${num(p.qty / 1000)} kg` : `${num(p.qty)} ${p.unit}`);
  const change = () => { const x = r()!; return x.before ? Math.round(((x.total - x.before) / x.before) * 100) : null; };
  const active = (f: () => [Date, Date]) => { const [a, b] = f().map(iso); return span()[0] === a && span()[1] === b; };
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
    <main class="page">
      <h1>Laporan</h1>
      <div class="head filters">
        <div class="chips"><For each={PRESETS}>{([n, f]) => <button aria-pressed={active(f)} onClick={() => setSpan(f().map(iso) as [string, string])}>{n}</button>}</For></div>
        <input id="r-from" type="date" aria-label="Dari tanggal" value={span()[0]} max={span()[1]} onChange={(e) => { const v = e.currentTarget.value; if (v) setSpan(([, b]) => [v, v > b ? v : b]); }} />
        <span>sampai</span>
        <input id="r-to" type="date" aria-label="Sampai tanggal" value={span()[1]} min={span()[0]} onChange={(e) => { const v = e.currentTarget.value; if (v) setSpan(([a]) => [v < a ? v : a, v]); }} />
      </div>
      <Show when={r()}>
        {(x) => (
          <>
            <div class="hero">
              <div><span>Penjualan</span><strong>{rp(x().total)}</strong>
                <Show when={change() !== null} fallback={<p class="sub">Belum ada penjualan di periode sebelumnya untuk dibandingkan</p>}><p>{change()! > 0 ? "Naik" : change()! < 0 ? "Turun" : "Sama"} {change() ? `${Math.abs(change()!)}% ` : ""}dari {rp(x().before)} di periode sebelumnya</p></Show></div>
              <dl><dt>Transaksi</dt><dd>{num(x().count)}</dd><dt>Rata-rata per transaksi</dt><dd>{rp(x().count ? Math.round(x().total / x().count) : 0)}</dd><dt>Diskon diberikan</dt><dd>{rp(x().discount)}</dd><dt>Transaksi batal</dt><dd>{num(x().voided)}</dd><dt>Belanja ke agen</dt><dd>{rp(x().bought)}</dd></dl>
            </div>
            <Show when={x().count} fallback={<p class="sub">Tidak ada penjualan di tanggal ini.</p>}>
              <Show when={days().length > 1}><Columns title={days().length && span()[0] && days()[0].full.match(/\d{4}/) ? "Penjualan per bulan" : "Penjualan per hari"} first="Tanggal" bars={days()} /></Show>
              <section>
                <div class="head"><h2>Barang terlaris</h2><div class="seg"><button aria-pressed={by() === "total"} onClick={() => setBy("total")}>Rupiah</button><button aria-pressed={by() === "count"} onClick={() => setBy("count")}>Sering dibeli</button></div><button class="soft small" onClick={save}>Unduh CSV</button></div>
                <ol class="best"><For each={best().slice(0, limit())}>{(p) => <li><span class="grow"><b>{p.name}</b><div class="track"><i style={{ width: `${(p[by()] / best()[0][by()]) * 100}%` }} /></div></span><span class="num">{amount(p)}</span><span class="num">{num(p.count)}×</span><strong>{rp(p.total)}</strong></li>}</For></ol>
                <Show when={best().length > limit()}><button class="soft more" onClick={() => setLimit((n) => n + 40)}>Tampilkan lagi</button></Show>
              </section>
              <Columns title="Jam ramai" first="Jam" bars={hours()} />
              <div class="three"><Split title="Kategori" rows={x().cats} /><Split title="Cara bayar" rows={x().methods} /><Split title="Kasir" rows={x().cashiers} /></div>
            </Show>
          </>
        )}
      </Show>
    </main>
  );
}
