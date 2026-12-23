import { createResource, createSignal, For, Show } from "solid-js";
import { api, isOnline, type Shift } from "./api.ts";
import { openDrawer } from "./History.tsx";
import { num, rp } from "./pos.ts";
import { waitingCarts } from "./Sell.tsx";
import { clock, digits, message, Modal, Num, say, Text, useBusy } from "./ui.tsx";

export function OpenShift(props: { onShift: (s: Shift) => void }) {
  const [cash, setCash] = createSignal(0);
  const [busy, run] = useBusy();
  return (
    <Modal title="Buka kasir" under>
      <form onSubmit={(e) => { e.preventDefault(); run(async () => props.onShift(await api<Shift>("POST", "/shift/open", { opening: cash() }))); }}>
        <Num big before="Rp" id="opening" label="Uang awal di laci" placeholder="Uang awal di laci" autofocus value={cash()} onValue={setCash} />
        <button class="go" disabled={busy()}>Buka kasir</button>
        <p class="sub">Halaman lain tetap bisa dibuka lewat menu di atas.</p>
      </form>
    </Modal>
  );
}

const day = (ms: number) => new Date(ms).toLocaleDateString("id-ID", { day: "numeric", month: "short" });
/** "08.00", or with the day when that was not today. */
export const since = (ms: number) => (day(ms) === day(Date.now()) ? clock(ms) : `${day(ms)} ${clock(ms)}`);

const NOTES = [100000, 50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100];
/** Adds up the drawer from the number of notes and coins. */
function Notes(props: { onTotal: (n: number) => void }) {
  const [n, setN] = createSignal<Record<number, number>>({});
  const put = (v: number, k: number) => { setN((o) => ({ ...o, [v]: k })); props.onTotal(NOTES.reduce((s, x) => s + x * (n()[x] ?? 0), 0)); };
  return <div class="notes"><For each={NOTES}>{(v) => <label><span>{num(v)}</span><input inputmode="numeric" autocomplete="off" aria-label={`Jumlah ${num(v)}`} placeholder="0" onInput={(e) => { const k = digits(e.currentTarget.value); e.currentTarget.value = k ? String(k) : ""; put(v, k); }} /></label>}</For></div>;
}

function Result(props: { s: Shift }) {
  const s = () => props.s;
  const gap = () => s().counted! - s().expected;
  const [busy, run] = useBusy();
  const print = () => run(async () => { const r = await api<{ virtual: boolean }>("POST", `/shifts/${s().id}/print`); say(r.virtual ? "Printer virtual: tidak ada kertas yang keluar" : "Ringkasan dicetak"); });
  return (
    <section class="tint result">
      <span>{gap() === 0 ? "Uang di laci pas" : gap() > 0 ? "Uang di laci lebih" : "Uang di laci kurang"}</span>
      <strong classList={{ short: gap() < 0 }}>{rp(gap() ? Math.abs(gap()) : s().counted!)}</strong>
      <dl>
        <dt>Uang awal</dt><dd>{rp(s().opening)}</dd>
        <dt>Penjualan tunai</dt><dd>{rp(s().cash)}</dd>
        <For each={s().moves}>{(m) => <><dt>{m.note}</dt><dd>{rp(m.amount)}</dd></>}</For>
        <dt>Seharusnya ada</dt><dd>{rp(s().expected)}</dd>
        <dt>Hasil hitung</dt><dd>{rp(s().counted!)}</dd>
        <dt>QRIS</dt><dd>{rp(s().qris)}</dd>
        <dt>Transfer</dt><dd>{rp(s().transfer)}</dd>
      </dl>
      <Show when={s().backup_failed}><p class="warn" role="alert">Cadangan data hari ini gagal dibuat. Beri tahu admin.</p></Show>
      <Show when={!isOnline()}><button class="soft" data-k="F7" disabled={busy()} onClick={print}>Cetak ringkasan</button></Show>
    </section>
  );
}

type Row = { id: number; cashier: string; opened_at: number; closed_at: number; counted: number; expected: number };
export function Before(props: { tick: unknown; none?: string }) {
  const [list] = createResource(() => [props.tick], () => api<Row[]>("GET", "/shifts").catch((e) => (say(message(e)), [])));
  const [one, setOne] = createSignal<Shift | null>(null);
  const [busy, run] = useBusy();
  return (
    <Show when={list()?.length} fallback={<Show when={props.none && !list.loading}><p class="sub">{props.none}</p></Show>}>
      <section>
        <h2>Tutup kasir sebelumnya</h2>
        <ul class="rows"><For each={list()}>{(r) => { const gap = r.counted - r.expected; return <li><button disabled={busy()} onClick={() => run(async () => void setOne(await api<Shift>("GET", `/shifts/${r.id}`)))}>
          <span class="when">{day(r.closed_at)}<small>{clock(r.closed_at)}</small></span><span class="grow"><b>{r.cashier}</b><small>Buka {day(r.opened_at) === day(r.closed_at) ? clock(r.opened_at) : `${day(r.opened_at)} ${clock(r.opened_at)}`}, dihitung {rp(r.counted)}</small></span>
          <span class="pill" classList={{ bad: gap < 0, soon: gap > 0 }}>{gap === 0 ? "Pas" : `${gap > 0 ? "Lebih" : "Kurang"} ${num(Math.abs(gap))}`}</span></button></li>; }}</For></ul>
        <Show when={one()}>{(s) => <Modal title={`${s().cashier}, ${day(s().closed_at!)}`} onClose={() => setOne(null)}><div class="pad"><Result s={s()} /></div></Modal>}</Show>
      </section>
    </Show>
  );
}

export function Till(props: { shift: Shift | null; onShift: (s: Shift | null) => void; full: boolean; onOpen: () => void }) {
  const [now] = createResource(() => api<Shift | null>("GET", "/shift").then((s) => (props.onShift(s), s)));
  const [dialog, setDialog] = createSignal<"in" | "out" | "close" | null>(null);
  const [closed, setClosed] = createSignal<Shift | null>(null);
  const [amount, setAmount] = createSignal(0);
  const [note, setNote] = createSignal("");
  const [busy, run] = useBusy();
  const [byNote, setByNote] = createSignal(false);
  const [sure, setSure] = createSignal(false);
  const start = (d: "in" | "out" | "close") => { setByNote(false); setSure(false); setAmount(0); setNote(""); setDialog(d); if (d === "close") openDrawer(); };
  const move = () => run(async () => {
    props.onShift(await api<Shift>("POST", "/shift/move", { amount: dialog() === "out" ? -amount() : amount(), note: note() }));
    openDrawer();
    setDialog(null);
    say("Kas dicatat");
  });
  const close = () => run(async () => {
    setClosed(await api<Shift>("POST", "/shift/close", { counted: amount() }));
    setDialog(null);
    props.onShift(null);
  });
  return (
    <main class="page">
      <h1>Kas</h1>
      <div class="till"><div class="now">
      <Show when={closed()}>{(s) => <Result s={s()} />}</Show>
      <Show when={props.shift} fallback={<Show when={!now.loading}><p class="sub">Kasir sedang tutup. <button class="link" data-k="F9" onClick={props.onOpen}>Buka kasir</button></p></Show>}>
        {(s) => (
          <>
            <p class="sub">{s().cashier} buka sejak {since(s().opened_at)}, {num(s().count)} transaksi.</p>
            <dl class="tint">
              <dt>Uang awal</dt><dd>{rp(s().opening)}</dd>
              <dt>QRIS</dt><dd>{rp(s().qris)}</dd>
              <dt>Transfer</dt><dd>{rp(s().transfer)}</dd>
              <For each={s().moves}>{(m) => <><dt>{m.note}</dt><dd classList={{ short: m.amount < 0 }}>{rp(m.amount)}</dd></>}</For>
            </dl>
            <p class="sub">Jumlah tunai baru terlihat setelah laci dihitung, supaya hitungannya jujur.</p>
            <div class="row">
              <button class="soft" data-k="F4" onClick={() => start("out")}>Kas keluar</button>
              <button class="soft" data-k="F3" onClick={() => start("in")}>Kas masuk</button>
              <button class="go" data-k="F9" onClick={() => start("close")}>Tutup kasir</button>
            </div>
          </>
        )}
      </Show>
      </div><Show when={props.full}><Before tick={closed()} /></Show></div>
      <Show when={dialog()}>
        {(d) => (
          <Modal title={{ in: "Kas masuk", out: "Kas keluar", close: "Tutup kasir" }[d()]} onClose={() => setDialog(null)}>
            <form onSubmit={(e) => { e.preventDefault(); if (d() !== "close") move(); else if (!amount() && !sure()) setSure(true); else close(); }}>
              <Show when={d() === "close"}><p class="sub">Hitung semua uang di laci, termasuk uang awal.</p><Show when={waitingCarts()}>{(n) => <p class="warn">Masih ada {n()} belanjaan yang belum dibayar di halaman Jual.</p>}</Show></Show>
              <Num big before="Rp" id="amount" label={d() === "close" ? "Uang di laci" : "Jumlah"} autofocus value={amount()} onValue={setAmount} />
              <Show when={d() === "close"}><Show when={byNote()} fallback={<button type="button" class="link" data-k="F6" onClick={() => { setByNote(true); queueMicrotask(() => document.querySelector<HTMLInputElement>(".notes input")?.focus()); }}>Hitung per lembar</button>}><Notes onTotal={setAmount} /></Show></Show>
              <Show when={d() === "close" && sure() && !amount()}><p class="warn" role="alert">Jumlahnya belum diisi. Kalau laci memang kosong, tekan sekali lagi.</p></Show>
              <Show when={d() !== "close"}><Text id="note" label="Keterangan" value={note()} onValue={setNote} placeholder="Misalnya beli plastik" /></Show>
              <button class="go" disabled={busy() || (d() !== "close" && (!amount() || !note().trim()))}>{d() !== "close" ? "Simpan" : sure() && !amount() ? "Laci memang kosong, tutup" : "Tutup kasir"}</button>
            </form>
          </Modal>
        )}
      </Show>
    </main>
  );
}
