import { createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { api, loginAsk } from "./api.ts";
import { add, amountOf, change, Columns, dayBars, hourBars, type Day, type Hour } from "./charts.tsx";
import { daysUntil, num, rp, stockText, type Product } from "./pos.ts";
import { since } from "./Till.tsx";
import { clock, message, say } from "./ui.tsx";

type Board = {
  today: { total: number; count: number; voided: number }; last_week: number | null;
  month: { total: number; count: number; before: number | null };
  hours: Hour[]; usual: { hour: number; total: number }[]; usual_days: number; days: Day[];
  top: { name: string; kind: "pcs" | "curah"; unit: string; qty: number; total: number }[];
  shift: { cashier: string; at: number } | null;
  stock: { low: { id: number; week: number; days: number | null }[]; expiring: { batch: number; id: number; left: number; expires: string }[] };
};

/** "Naik 12% dari ..." in words, so colour is never the only sign. */
export function Trend(props: { now: number; before: number | null; than: string; none: string }): JSX.Element {
  const c = () => change(props.now, props.before);
  return <Show when={c() !== null} fallback={<span class="sub">{props.none}</span>}><span classList={{ up: c()! > 0, down: c()! < 0 }}>{c()! > 0 ? `Naik ${c()}%` : c()! < 0 ? `Turun ${-c()!}%` : "Sama"}</span> {props.than}</Show>;
}

export function Dashboard(props: { byId: Map<number, Product>; onStock?: () => void }) {
  const [d, setD] = createSignal<Board>();
  const [at, setAt] = createSignal(0);
  let last = 0;
  const load = (quiet = false) => {
    if (loginAsk() || document.hidden) return;
    last = Date.now();
    api<Board>("GET", "/dashboard").then((x) => { setD(x); setAt(Date.now()); }, (e) => { if (!quiet) say(message(e)); });
  };
  onMount(() => {
    load();
    const t = setInterval(() => load(true), 60_000);
    const back = () => { if (Date.now() - last > 5_000) load(true); };
    document.addEventListener("visibilitychange", back);
    onCleanup(() => { clearInterval(t); document.removeEventListener("visibilitychange", back); });
  });
  const low = () => (d()?.stock.low ?? []).flatMap((x) => { const p = props.byId.get(x.id); return p ? [{ ...x, p }] : []; }).sort((x, y) => (x.days ?? 999) - (y.days ?? 999) || x.p.stock - y.p.stock);
  const old = () => (d()?.stock.expiring ?? []).flatMap((x) => { const p = props.byId.get(x.id); return p ? [{ ...x, p, n: daysUntil(x.expires) }] : []; });
  const more = (n: number) => <Show when={props.onStock && n > 5}><button class="link" onClick={props.onStock}>Lihat semua {num(n)} di Stok</button></Show>;
  const day = createMemo(() => new Date(at() || Date.now()).toLocaleDateString("id-ID", { weekday: "long" })); // also right after midnight
  return (
    <Show when={d()}>
      {(x) => (
        <>
          <div class="hero">
            <div><span>Penjualan hari ini</span><strong>{rp(x().today.total)}</strong>
              <p><Trend now={x().today.total} before={x().last_week} than={`dari ${day()} lalu sampai jam yang sama, ${rp(x().last_week ?? 0)}`} none={`Belum ada penjualan ${day()} lalu untuk dibandingkan`} /></p></div>
            <dl>
              <dt>Transaksi</dt><dd>{num(x().today.count)}</dd>
              <dt>Rata-rata per transaksi</dt><dd>{rp(x().today.count ? Math.round(x().today.total / x().today.count) : 0)}</dd>
              <dt>Transaksi batal</dt><dd>{num(x().today.voided)}</dd>
              <dt>Kasir</dt><dd>{x().shift ? `${x().shift!.cashier}, sejak ${since(x().shift!.at)}` : "Belum dibuka"}</dd>
              <dt>Diperbarui</dt><dd>{clock(at())}</dd>
            </dl>
          </div>
          <Columns title="Hari ini per jam" first="Jam" bars={hourBars(x().hours, x().usual)}
            note={x().usual_days ? <><i class="key" />Garis hitam: rata-rata {x().usual_days} hari {day()} terakhir</> : undefined} />
          <section class="pair">
            <div>
              <h2>Perlu dibeli</h2>
              <Show when={low().length} fallback={<p class="sub">Stok semua barang masih cukup.</p>}>
                <ul class="rows even"><For each={low().slice(0, 5)}>{(l) => <li class="flat"><span class="grow"><b>{l.p.name}</b><small>Sisa {stockText(l.p)}{l.week ? `, laku ${amountOf(l.p, l.week)} seminggu` : ""}</small></span><span class="pill" classList={{ bad: l.p.stock <= 0, soon: l.p.stock > 0 }}>{l.p.stock <= 0 ? "Habis" : l.days === null ? "Menipis" : l.days < 1 ? "Habis hari ini" : `Cukup ${l.days} hari`}</span></li>}</For></ul>
                {more(low().length)}
              </Show>
            </div>
            <div>
              <h2>Mendekati kedaluwarsa</h2>
              <Show when={old().length} fallback={<p class="sub">Tidak ada yang mendekati tanggalnya.</p>}>
                <ul class="rows even"><For each={old().slice(0, 5)}>{(l) => <li class="flat"><span class="grow"><b>{l.p.name}</b><small>{amountOf(l.p, l.left)}</small></span><span class="pill" classList={{ bad: l.n < 0, soon: l.n >= 0 }}>{l.n < 0 ? `Lewat ${-l.n} hari` : l.n === 0 ? "Hari ini" : `${l.n} hari lagi`}</span></li>}</For></ul>
                {more(old().length)}
              </Show>
            </div>
          </section>
          <Columns title="30 hari terakhir" first="Tanggal" bars={dayBars(x().days, add(new Date(), -29), 30)}
            note={<>Bulan ini {rp(x().month.total)}. <Trend now={x().month.total} before={x().month.before} than={`dari bulan lalu sampai tanggal yang sama, ${rp(x().month.before ?? 0)}`} none="Belum ada data bulan lalu yang lengkap untuk dibandingkan" /></>} />
          <Show when={x().top.length}>
            <section><h2>Terlaris hari ini</h2>
              <ol class="best"><For each={x().top}>{(p) => <li><span class="grow"><b>{p.name}</b><div class="track"><i style={{ width: `${(p.total / x().top[0].total) * 100}%` }} /></div></span><span class="num">{amountOf(p, p.qty)}</span><strong>{rp(p.total)}</strong></li>}</For></ol>
            </section>
          </Show>
        </>
      )}
    </Show>
  );
}
