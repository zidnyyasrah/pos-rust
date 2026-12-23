import { createMemo, createResource, createSignal, For, Show } from "solid-js";
import { api } from "./api.ts";
import { add, change, Columns, dayBars, type Bar, type Day, type Row } from "./charts.tsx";
import { num, rp, stockText, type Product } from "./pos.ts";
import { message, say } from "./ui.tsx";

type Sold = { id: number; name: string; total: number; count: number; before: number; count_before: number };
type Data = {
  total: number; count: number; compare: boolean; since: number | null; products: Sold[]; idle: { id: number; sold: number | null }[];
  pairs: { a: number; b: number; both: number; of: number }[]; heat: { day: number; hour: number; total: number; count: number; days: number }[];
  days: Day[]; cashiers: (Row & { voided: number; discount: number })[];
};
const NAMES = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const WEEK = [1, 2, 3, 4, 5, 6, 0];

function Heat(props: { rows: Data["heat"] }) {
  const [on, setOn] = createSignal<{ day: number; hour: number } | null>(null);
  const cell = createMemo(() => new Map(props.rows.map((r) => [r.day * 100 + r.hour, r])));
  const top = () => Math.max(...props.rows.map((r) => r.total), 1);
  const hours = () => { const h = props.rows.map((r) => r.hour), a = Math.min(...h); return Array.from({ length: Math.max(...h) - a + 1 }, (_, i) => a + i); };
  const text = (day: number, hour: number) => { const c = cell().get(day * 100 + hour); return `${NAMES[day]} jam ${hour}.00: ${c ? `rata-rata ${rp(c.total)}` : "tidak ada penjualan"}`; };
  return (
    <section>
      <h2>Kapan toko ramai</h2>
      <p class="sub note" role="status">{on() ? text(on()!.day, on()!.hour) : "Rata-rata penjualan tiap jam. Arahkan ke kotak, atau pakai tombol panah, untuk melihat angkanya."}</p>
      <table class="heat" tabindex="0" aria-label="Penjualan rata-rata tiap jam" onBlur={() => setOn(null)} onKeyDown={(e) => {
        const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!move || e.altKey) return;
        e.preventDefault();
        const h = hours(), o = on() ?? { day: WEEK[0] - move[0], hour: h[0] - move[1] };
        setOn({ day: WEEK[Math.max(0, Math.min(6, (on() ? WEEK.indexOf(o.day) : -move[0]) + move[0]))], hour: Math.max(h[0], Math.min(h[h.length - 1], o.hour + move[1])) });
      }} onPointerLeave={() => setOn(null)}>
        <thead><tr><th><span class="hide">Jam</span></th><For each={WEEK}>{(d) => <th>{NAMES[d].slice(0, 3)}</th>}</For></tr></thead>
        <tbody><For each={hours()}>{(h) => <tr><th>{h}.00</th><For each={WEEK}>{(d) => { const c = () => cell().get(d * 100 + h); return <td classList={{ at: on()?.day === d && on()?.hour === h }} class={c() ? `h${Math.max(1, Math.ceil((c()!.total / top()) * 5))}` : undefined} onPointerEnter={() => setOn({ day: d, hour: h })}><span class="hide">{rp(c()?.total ?? 0)}</span></td>; }}</For></tr>}</For></tbody>
      </table>
      <p class="heat-key">Sepi <i class="h1" /><i class="h2" /><i class="h3" /><i class="h4" /><i class="h5" /> Ramai</p>
    </section>
  );
}

export function Analysis(props: { byId: Map<number, Product>; onBundle?: (ids: number[]) => void }) {
  const [days, setDays] = createSignal(30);
  const [data] = createResource(days, async (n) => { try { return { n, ...(await api<Data>("GET", `/analysis?days=${n}`)) }; } catch (e) { say(message(e)); } });
  const [limit, setLimit] = createSignal(8);
  // Rare goods and changes under 10% are mostly chance, so they stay out.
  const moved = createMemo(() => (data()?.products ?? []).filter((p) => Math.max(p.count, p.count_before) >= 4 && Math.abs(p.total - p.before) * 10 >= p.before).map((p) => ({ ...p, diff: p.total - p.before })));
  const rising = () => moved().filter((p) => p.diff > 0).sort((a, b) => b.diff - a.diff).slice(0, 6);
  const falling = () => moved().filter((p) => p.diff < 0).sort((a, b) => a.diff - b.diff).slice(0, 6);
  const idle = createMemo(() => (data()?.idle ?? []).flatMap((x) => { const p = props.byId.get(x.id); return p ? [{ p, sold: x.sold }] : []; }));
  const pairs = createMemo(() => (data()?.pairs ?? []).flatMap((x) => { const a = props.byId.get(x.a), b = props.byId.get(x.b); return a && b ? [{ ...x, a, b }] : []; }));
  const since = (ms: number) => Math.max(1, Math.floor((Date.now() - ms) / 864e5));

  const facts = createMemo(() => {
    const x = data();
    if (!x?.count) return [];
    const out: [string, string][] = [];
    const byDay = WEEK.map((d) => ({ d, total: x.heat.filter((h) => h.day === d).reduce((s, h) => s + h.total, 0) })).filter((v) => v.total);
    const best = byDay.reduce((a, b) => (b.total > a.total ? b : a));
    if (byDay.length > 1) out.push([NAMES[best.d], `hari paling ramai, rata-rata ${rp(best.total)}`]);
    const peak = x.heat.reduce((a, b) => (b.total > a.total ? b : a));
    out.push([`${NAMES[peak.day]} ${peak.hour}.00`, `jam paling ramai, rata-rata ${rp(peak.total)}`]);
    const sold = x.products.filter((p) => p.total > 0);
    const all = sold.reduce((s, p) => s + p.total, 0);
    let run = 0;
    const few = sold.findIndex((p) => (run += p.total) >= all * 0.8) + 1;
    if (few) out.push([`${num(few)} barang`, `menghasilkan 80% penjualan, dari ${num(sold.length)} yang laku`]);
    out.push([rp(Math.round(x.total / x.count)), "rata-rata belanja per transaksi"]);
    return out;
  });
  /** Average basket by day, or by week over longer spans. */
  const basket = createMemo<Bar[]>(() => {
    const x = data();
    if (!x) return [];
    const daily = dayBars(x.days, add(new Date(), -x.n), x.n);
    const avg = (b: Bar[], label: string, full: string): Bar => { const count = b.reduce((s, v) => s + v.count, 0); return { label, full, count, total: count ? Math.round(b.reduce((s, v) => s + v.total, 0) / count) : 0 }; };
    if (x.n <= 31) return daily.map((b) => avg([b], b.label, b.full));
    const weeks: Bar[] = [];
    for (let end = daily.length; end >= 7; end -= 7) { const w = daily.slice(end - 7, end); weeks.unshift(avg(w, w[0].label, `${w[0].label} sampai ${w[6].label}`)); }
    return weeks;
  });
  const Moves = (p: { title: string; rows: (Sold & { diff: number })[]; none: string }) => (
    <div><h2>{p.title}</h2>
      <Show when={p.rows.length} fallback={<p class="sub">{p.none}</p>}>
        <ul class="rows even"><For each={p.rows}>{(r) => <li class="flat"><span class="grow"><b>{r.name}</b><small>{rp(r.before)} jadi {rp(r.total)}</small></span><span classList={{ up: r.diff > 0, down: r.diff < 0 }}>{!r.before ? "Baru laku" : !r.total ? "Tidak laku" : `${r.diff > 0 ? "Naik" : "Turun"} ${Math.abs(change(r.total, r.before)!)}%`}</span></li>}</For></ul>
      </Show>
    </div>
  );
  return (
    <>
      <div class="head filters"><div class="chips"><For each={[14, 30, 90, 180]}>{(n) => <button aria-pressed={days() === n} onClick={() => setDays(n)}>{n} hari</button>}</For></div><p class="sub">Sampai kemarin, karena hari ini belum selesai</p></div>
      <Show when={data()}>
        {(x) => (
          <Show when={x().count} fallback={<p class="sub">Belum ada penjualan dari hari-hari sebelumnya. Analisis mulai terisi besok setelah toko berjualan.</p>}>
            <ul class="facts"><For each={facts()}>{([big, small]) => <li><strong>{big}</strong><span>{small}</span></li>}</For></ul>
            <Heat rows={x().heat} />
            <Show when={x().compare} fallback={<section><h2>Naik dan turun</h2><p class="sub">Perlu data {num(x().n * 2)} hari untuk membandingkan. Toko ini mulai berjualan {num(since(x().since ?? Date.now()))} hari lalu.</p></section>}>
              <section class="pair">
                <Moves title="Sedang naik" rows={rising()} none="Tidak ada kenaikan berarti." />
                <Moves title="Sedang turun" rows={falling()} none="Tidak ada penurunan berarti." />
              </section>
              <p class="sub">Dibandingkan dengan {num(x().n)} hari sebelumnya.</p>
            </Show>
            <section>
              <h2>Sering dibeli bersama</h2>
              <Show when={pairs().length} fallback={<p class="sub">Belum ada pasangan barang yang menonjol.</p>}>
                <p class="sub note">Cocok ditaruh berdekatan atau dijadikan paket resep.</p>
                <ul class="rows even"><For each={pairs()}>{(v) => <li class="flat"><span class="grow"><b>{v.a.name} + {v.b.name}</b><small>{num(v.both)} dari {num(v.of)} pembeli {v.a.name} juga membeli {v.b.name}</small></span><Show when={props.onBundle}><button class="soft" onClick={() => props.onBundle!([v.a.id, v.b.id])}>Jadikan paket</button></Show></li>}</For></ul>
              </Show>
            </section>
            <section>
              <h2>Tidak laku {num(x().n)} hari</h2>
              <Show when={idle().length} fallback={<p class="sub">Tidak ada, atau toko belum cukup lama berjualan untuk menilainya.</p>}>
                <p class="sub note">{num(idle().length)} barang masih ada stoknya tapi tidak ada yang membeli.</p>
                <ul class="rows even"><For each={idle().slice(0, limit())}>{(v) => <li class="flat"><span class="grow"><b>{v.p.name}</b><small>{v.sold ? `Terakhir laku ${num(since(v.sold))} hari lalu` : "Belum pernah laku"}</small></span><span>{stockText(v.p)}</span></li>}</For></ul>
                <Show when={idle().length > limit()}><button class="soft more" onClick={() => setLimit((n) => n + 40)}>Tampilkan lagi</button></Show>
              </Show>
            </section>
            <Columns title="Rata-rata belanja per transaksi" first={x().n > 31 ? "Minggu" : "Tanggal"} what="Rata-rata" bars={basket()} />
            <section>
              <h2>Kasir</h2>
              <table class="wide-table"><thead><tr><th>Nama</th><th>Penjualan</th><th>Transaksi</th><th>Diskon</th><th>Batal</th></tr></thead>
                <tbody><For each={x().cashiers}>{(c) => <tr><td>{c.name}</td><td>{rp(c.total)}</td><td>{num(c.count)}</td><td>{rp(c.discount)}</td><td>{num(c.voided)}</td></tr>}</For></tbody></table>
            </section>
          </Show>
        )}
      </Show>
    </>
  );
}
