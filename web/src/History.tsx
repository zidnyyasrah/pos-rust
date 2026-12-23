import { createMemo, createResource, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { api, approved, type Sale } from "./api.ts";
import { lookAtDevices } from "./device.ts";
import { Paper } from "./Receipt.tsx";
import { takeScans } from "./scanner.ts";
import { sellAgain } from "./Sell.tsx";
import { num, rp } from "./pos.ts";
import { buzz, clock, message, Modal, open, say, Text, useBusy } from "./ui.tsx";

const REASONS = ["Salah input", "Pembeli tidak jadi", "Barang dikembalikan", "Salah cara bayar"];
const shift = (day: string, n: number) => { const [y, m, d] = day.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

export function printSale(id: number, drawer: boolean, receipt = true) {
  api<{ virtual: boolean }>("POST", `/sales/${id}/print`, { drawer, receipt }).then(
    (r) => { if (!drawer) say(r.virtual ? "Printer virtual: tidak ada kertas yang keluar" : "Struk dicetak"); },
    (e) => { say(message(e), receipt ? { name: "Cetak lagi", run: () => printSale(id, false) } : undefined); void lookAtDevices(); },
  );
}

/** For counting, cash in or out, and refunds. Quiet unless the drawer fails. */
export const openDrawer = () => void api("POST", "/drawer").catch((e) => say(message(e)));

/** The sale behind the barcode on a receipt. */
export const findReceipt = (code: string) => api<{ id: number }>("GET", `/receipt?code=${code}`).then((x) => x.id);
const [wanted, setWanted] = createSignal(0);
/** Opens one sale as soon as the history page is there. */
export const openSale = setWanted;

export function History(props: { onChanged: () => void; canVoid: boolean; full: boolean; view?: boolean; onAgain?: () => void }) {
  const [day, setDay] = createSignal(today());
  const [list, { refetch }] = createResource(day, (d) => api<Sale[]>("GET", `/sales?day=${d}`).catch((e) => (say(message(e)), [])));
  const [sale, setSale] = createSignal<Sale | null>(null);
  const [voiding, setVoiding] = createSignal(false);
  const [reason, setReason] = createSignal("");
  const [busy, run] = useBusy();
  const [q, setQ] = createSignal("");
  // Finds a receipt number, a product or an amount: "0012", "terigu", "45300".
  const shown = () => {
    const words = q().toLowerCase().split(/\s+/).filter(Boolean);
    return (list() ?? []).filter((s) => !only() || (s.voided_at ? "Batal" : s.method) === only()).filter((s) => words.every((w) => `${s.no} ${s.items} ${s.method}`.toLowerCase().includes(w) || (/^[\d.]+$/.test(w) && String(s.total).includes(w.replaceAll(".", "")))));
  };
  // Per payment method, to compare with the QRIS and bank statements.
  const kinds = createMemo(() => {
    const m = new Map<string, number>();
    for (const s of list() ?? []) { const k = s.voided_at ? "Batal" : s.method; m.set(k, (m.get(k) ?? 0) + (s.voided_at ? 1 : s.total)); }
    return ["Tunai", "QRIS", "Transfer", "Batal"].flatMap((k) => (m.has(k) ? [{ k, n: m.get(k)! }] : []));
  });
  const [picked, setPicked] = createSignal("");
  const only = () => (kinds().some((x) => x.k === picked()) ? picked() : "");
  /** F6 walks through the payment methods. */
  const next = () => { const k = ["", ...kinds().map((x) => x.k)]; return k[(k.indexOf(only()) + 1) % k.length]; };
  const good = () => (list() ?? []).filter((s) => !s.voided_at);
  const show = (id: number) => run(async () => { setVoiding(false); setReason(""); setSale(await api<Sale>("GET", `/sales/${id}`)); });
  onMount(() => {
    if (props.view) return;
    if (wanted()) { void show(wanted()); setWanted(0); }
    onCleanup(takeScans((code) => {
      if (open()) { buzz(); return say("Tutup dulu jendela ini, lalu scan lagi"); }
      findReceipt(code).then(show, (e) => { buzz(); say(message(e)); });
    }));
  });
  const cancel = () => run(async () => {
    setSale(await approved("void", 0, () => api<Sale>("POST", `/sales/${sale()!.id}/void`, { reason: reason() })));
    if (sale()!.method === "Tunai") openDrawer();
    setVoiding(false);
    refetch();
    props.onChanged();
    say("Transaksi dibatalkan, stok dikembalikan");
  });
  return (
    <main class="page">
      <div class="head">
        <h1>Riwayat</h1>
        <input id="sale-find" class="find" placeholder={props.view ? "Nomor, barang, atau jumlah" : "Cari atau scan struk"} aria-label="Cari transaksi" autocomplete="off" value={q()} onInput={(e) => setQ(e.currentTarget.value)} />
        <Show when={props.full}><div class="days"><button class="x" data-k="F3" aria-label="Hari sebelumnya" onClick={() => setDay(shift(day(), -1))}>‹</button><input id="day" type="date" aria-label="Tanggal" max={today()} value={day()} onChange={(e) => e.currentTarget.value && setDay(e.currentTarget.value)} /><button class="x" data-k="F4" aria-label="Hari berikutnya" disabled={day() >= today()} onClick={() => setDay(shift(day(), 1))}>›</button></div></Show>
        <p class="sum-line"><Show when={props.full} fallback="Hari ini, "><b>{rp(good().reduce((s, x) => s + x.total, 0))}</b> dari </Show>{num(good().length)} transaksi</p>
      </div>
      <Show when={kinds().length > 1}>
        <div class="filters"><div class="chips">
          <button data-k={next() === "" ? "F6" : undefined} aria-pressed={!only()} onClick={() => setPicked("")}>Semua</button>
          <For each={kinds()}>{(x) => <button data-k={next() === x.k ? "F6" : undefined} aria-pressed={only() === x.k} onClick={() => setPicked(only() === x.k ? "" : x.k)}>{x.k} {x.k === "Batal" ? num(x.n) : props.full ? rp(x.n) : ""}</button>}</For>
        </div></div>
      </Show>
      <Show when={shown().length} fallback={<Show when={!list.loading}><p class="sub">{list()?.length ? "Tidak ada transaksi yang cocok." : "Belum ada transaksi di tanggal ini."}</p></Show>}>
        <ul class="rows">
          <For each={shown()}>
            {(s) => (
              <li><button classList={{ void: !!s.voided_at }} onClick={() => show(s.id)}>
                <span>{clock(s.at)}</span>
                <span class="grow"><b>{s.no}</b><small>{s.items}</small></span>
                <span class="pill">{s.voided_at ? "Batal" : s.method}</span>
                <strong>{rp(s.total)}</strong>
              </button></li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={sale()}>
        {(s) => (
          <Modal title={s().no} onClose={() => setSale(null)}>
            <div class="pad">
              <Paper rows={s().receipt!} />
              <Show when={s().voided_at}><p class="sub">Dibatalkan{s().void_by ? ` atas izin ${s().void_by}` : ""}: {s().void_reason}</p></Show>
              <Show when={voiding()} fallback={
                <Show when={!props.view}><Show when={s().voided_at && props.canVoid && props.onAgain}><button class="go" id="again" data-k="F9" onClick={() => { sellAgain(s()); props.onAgain!(); }}>Masukkan lagi ke keranjang</button></Show><Show when={!s().voided_at && !props.canVoid}><p class="sub">Transaksi hanya bisa dibatalkan saat kasir sedang buka.</p></Show><div class="row">
                  <Show when={!s().voided_at}><button class="soft bad" data-k="Ctrl+Delete" disabled={!props.canVoid} onClick={() => { setVoiding(true); queueMicrotask(() => document.querySelector<HTMLInputElement>("#reason")?.focus()); }}>Batalkan transaksi</button></Show>
                  <button data-k="F7" class={s().voided_at ? "soft" : "go"} onClick={() => printSale(s().id, false)}>Cetak ulang</button>
                </div></Show>}>
                <form class="bare" onSubmit={(e) => { e.preventDefault(); cancel(); }}>
                  <Text id="reason" label={`Alasan. ${s().method === "Tunai" ? `Kembalikan ${rp(s().total)} dari laci.` : "Uang dikembalikan lewat " + s().method + "."}`} value={reason()} onValue={setReason} />
                  <div class="chips"><For each={REASONS}>{(r) => <button type="button" onClick={() => setReason(r)}>{r}</button>}</For></div>
                  <div class="row"><button type="button" class="soft" onClick={() => setVoiding(false)}>Tidak jadi</button><button class="go danger" data-k="F9" disabled={!reason().trim() || busy()}>Batalkan transaksi</button></div>
                </form>
              </Show>
            </div>
          </Modal>
        )}
      </Show>
    </main>
  );
}
