import { createMemo, createSignal, For, Show, type JSX } from "solid-js";
import { num, rp, weight } from "./pos.ts";

export type Row = { name: string; total: number; count: number };
export type Day = { day: string; total: number; count: number };
export type Hour = { hour: number; total: number; count: number };
export type Bar = { label: string; full: string; total: number; count: number; usual?: number };

export const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const add = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const parse = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
export const amountOf = (p: { kind: "pcs" | "curah"; unit: string }, n: number) => (p.kind === "curah" ? weight(n) : `${num(n)} ${p.unit}`);
/** Whole percent up or down, or null when there is nothing to compare with. */
export const change = (now: number, before: number | null) => (before ? Math.round(((now - before) / before) * 100) : null);

const dayBar = (d: Date, label: Intl.DateTimeFormatOptions, v?: Day): Bar => ({ label: d.toLocaleDateString("id-ID", label), full: d.toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long" }), total: v?.total ?? 0, count: v?.count ?? 0 });
/** One bar for each day from a, also for days without sales. */
export function dayBars(rows: Day[], a: Date, n: number): Bar[] {
  const m = new Map(rows.map((d) => [d.day, d]));
  return Array.from({ length: n }, (_, i) => dayBar(add(a, i), n <= 7 ? { weekday: "short", day: "numeric" } : { day: "numeric", month: "short" }, m.get(iso(add(a, i)))));
}
export function hourBars(rows: Hour[], usual: { hour: number; total: number }[] = []): Bar[] {
  const all = [...rows, ...usual].map((h) => h.hour);
  if (!all.length) return [];
  const m = new Map(rows.map((x) => [x.hour, x])), u = new Map(usual.map((x) => [x.hour, x.total]));
  const from = Math.min(...all), to = Math.max(...all);
  return Array.from({ length: to - from + 1 }, (_, i) => { const h = from + i, v = m.get(h); return { label: `${h}.00`, full: `Jam ${h}.00 sampai ${h + 1}.00`, total: v?.total ?? 0, count: v?.count ?? 0, usual: u.get(h) }; });
}

/** 1.250.000 becomes 1,25 jt on an axis. */
const short = (n: number) => (n >= 1e9 ? `${num(+(n / 1e9).toFixed(1))} M` : n >= 1e6 ? `${num(+(n / 1e6).toFixed(2))} jt` : n >= 1e3 ? `${num(Math.round(n / 1e3))} rb` : num(n));
/** A round top for the axis that leaves little empty space. */
function roof(n: number) {
  const p = 10 ** Math.floor(Math.log10(Math.max(n, 1)));
  return [1, 1.5, 2, 3, 4, 5, 6, 8, 10].map((k) => k * p).find((x) => x >= n)!;
}

/** Bars over time. `usual` puts a small line where that bar normally ends. */
export function Columns(props: { title: string; first: string; bars: Bar[]; what?: string; note?: JSX.Element }) {
  const [at, setAt] = createSignal(-1);
  const top = createMemo(() => roof(Math.max(...props.bars.map((b) => Math.max(b.total, b.usual ?? 0)))));
  const usual = () => props.bars.some((b) => b.usual);
  const step = () => Math.ceil(props.bars.length / 8);
  return (
    <section>
      <h2>{props.title}</h2>
      <Show when={props.note}><p class="sub note">{props.note}</p></Show>
      <Show when={props.bars.some((b) => b.total || b.usual)} fallback={<p class="sub">Belum ada penjualan.</p>}>
      <div class="chart" tabindex="0" role="group" aria-label={props.title} onBlur={() => setAt(-1)} onPointerLeave={() => setAt(-1)} onKeyDown={(e) => {
        if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.altKey) return;
        e.preventDefault();
        const n = props.bars.length, right = e.key === "ArrowRight";
        setAt((i) => (i < 0 ? (right ? 0 : n - 1) : Math.max(0, Math.min(n - 1, i + (right ? 1 : -1)))));
      }}>
        <div class="axis"><span>{short(top())}</span><span>{short(top() / 2)}</span><span>0</span></div>
        <div class="plot">
          <For each={props.bars}>
            {(b, i) => (
              <div class="col" classList={{ on: at() === i() }} onPointerEnter={() => setAt(i())}>
                <i style={{ height: `${(Math.max(b.total, 0) / top()) * 100}%` }} />
                <Show when={b.usual}><u style={{ bottom: `${(b.usual! / top()) * 100}%` }} /></Show>
                <Show when={i() % step() === 0}><span classList={{ alt: (i() / step()) % 2 === 1 && props.bars.length > 14 }}>{b.label}</span></Show>
                <Show when={at() === i()}><div class="tip" classList={{ left: i() > props.bars.length / 2 }}><b>{rp(b.total)}</b>{b.full}, {num(b.count)} transaksi<Show when={b.usual}><br />Biasanya {rp(b.usual!)}</Show></div></Show>
              </div>
            )}
          </For>
        </div>
      </div>
      <details><summary>Lihat angkanya</summary>
        <table><thead><tr><th>{props.first}</th><th>{props.what ?? "Penjualan"}</th><th>Transaksi</th><Show when={usual()}><th>Biasanya</th></Show></tr></thead><tbody><For each={props.bars.filter((b) => b.count || b.usual)}>{(b) => <tr><td>{b.full}</td><td>{rp(b.total)}</td><td>{num(b.count)}</td><Show when={usual()}><td>{rp(b.usual ?? 0)}</td></Show></tr>}</For></tbody></table>
      </details>
      </Show>
    </section>
  );
}

export function Split(props: { title: string; rows: Row[]; none?: string }) {
  const all = () => props.rows.reduce((s, r) => s + r.total, 0) || 1;
  return (
    <section><h2>{props.title}</h2>
      <ul class="split"><For each={props.rows} fallback={<li class="sub">{props.none}</li>}>{(r) => <li><span>{r.name}</span><b>{rp(r.total)}</b><div class="track"><i style={{ width: `${(r.total / all()) * 100}%` }} /></div><small>{Math.round((r.total / all()) * 100)}%</small></li>}</For></ul>
    </section>
  );
}
