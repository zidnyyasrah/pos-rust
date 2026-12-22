import { createResource, createSignal, For, Show } from "solid-js";
import { api, type Shift } from "./api.ts";
import { rp } from "./pos.ts";
import { clock, Modal, Num, say, Text, useBusy } from "./ui.tsx";

export function OpenShift(props: { onShift: (s: Shift) => void; onElse: () => void }) {
  const [name, setName] = createSignal("");
  const [cash, setCash] = createSignal(0);
  const [busy, run] = useBusy();
  return (
    <Modal title="Buka kasir">
      <form onSubmit={(e) => { e.preventDefault(); run(async () => props.onShift(await api<Shift>("POST", "/shift/open", { cashier: name(), opening: cash() }))); }}>
        <Text id="cashier" label="Nama kasir" autofocus value={name()} onValue={setName} />
        <Num id="opening" label="Modal awal di laci (Rp)" value={cash()} onValue={setCash} />
        <button class="go" disabled={!name().trim() || busy()}>Buka kasir</button>
        <button type="button" class="link" onClick={props.onElse}>Atur barang dulu</button>
      </form>
    </Modal>
  );
}

export function Till(props: { shift: Shift | null; onShift: (s: Shift | null) => void }) {
  const [now] = createResource(() => api<Shift | null>("GET", "/shift").then((s) => (props.onShift(s), s)));
  const [dialog, setDialog] = createSignal<"in" | "out" | "close" | null>(null);
  const [closed, setClosed] = createSignal<Shift | null>(null);
  const [amount, setAmount] = createSignal(0);
  const [note, setNote] = createSignal("");
  const [busy, run] = useBusy();
  const start = (d: "in" | "out" | "close") => { setAmount(0); setNote(""); setDialog(d); };
  const move = () => run(async () => {
    props.onShift(await api<Shift>("POST", "/shift/move", { amount: dialog() === "out" ? -amount() : amount(), note: note() }));
    setDialog(null);
    say("Kas dicatat");
  });
  const close = () => run(async () => {
    setClosed(await api<Shift>("POST", "/shift/close", { counted: amount() }));
    setDialog(null);
    props.onShift(null);
  });
  return (
    <main class="page narrow">
      <h1>Kas</h1>
      <Show when={closed()}>
        {(s) => {
          const gap = () => s().counted! - s().expected;
          return (
            <section class="tint result">
              <span>{gap() === 0 ? "Uang di laci pas" : gap() > 0 ? "Uang di laci lebih" : "Uang di laci kurang"}</span>
              <strong classList={{ short: gap() < 0 }}>{rp(gap() ? Math.abs(gap()) : s().counted!)}</strong>
              <dl>
                <dt>Modal awal</dt><dd>{rp(s().opening)}</dd>
                <dt>Penjualan tunai</dt><dd>{rp(s().cash)}</dd>
                <dt>Kas masuk dan keluar</dt><dd>{rp(s().moves.reduce((a, m) => a + m.amount, 0))}</dd>
                <dt>Seharusnya ada</dt><dd>{rp(s().expected)}</dd>
                <dt>Hasil hitung</dt><dd>{rp(s().counted!)}</dd>
                <dt>QRIS</dt><dd>{rp(s().qris)}</dd>
                <dt>Transfer</dt><dd>{rp(s().transfer)}</dd>
              </dl>
            </section>
          );
        }}
      </Show>
      <Show when={props.shift} fallback={<Show when={!now.loading}><p class="sub">Kasir sedang tutup. Buka dari halaman Jual.</p></Show>}>
        {(s) => (
          <>
            <p class="sub">{s().cashier} buka sejak {clock(s().opened_at)}, {s().count} transaksi.</p>
            <dl class="tint">
              <dt>Modal awal</dt><dd>{rp(s().opening)}</dd>
              <dt>QRIS</dt><dd>{rp(s().qris)}</dd>
              <dt>Transfer</dt><dd>{rp(s().transfer)}</dd>
              <For each={s().moves}>{(m) => <><dt>{m.note}</dt><dd classList={{ short: m.amount < 0 }}>{rp(m.amount)}</dd></>}</For>
            </dl>
            <p class="sub">Jumlah tunai baru terlihat setelah laci dihitung, supaya hitungannya jujur.</p>
            <div class="row">
              <button class="soft" onClick={() => start("out")}>Kas keluar</button>
              <button class="soft" onClick={() => start("in")}>Kas masuk</button>
              <button class="go" onClick={() => start("close")}>Tutup kasir</button>
            </div>
          </>
        )}
      </Show>
      <Show when={dialog()}>
        {(d) => (
          <Modal title={{ in: "Kas masuk", out: "Kas keluar", close: "Tutup kasir" }[d()]} onClose={() => setDialog(null)}>
            <form onSubmit={(e) => { e.preventDefault(); d() === "close" ? close() : move(); }}>
              <Show when={d() === "close"}><p class="sub">Hitung semua uang di laci, termasuk modal awal.</p></Show>
              <Num big before="Rp" id="amount" label={d() === "close" ? "Uang di laci" : "Jumlah"} autofocus value={amount()} onValue={setAmount} />
              <Show when={d() !== "close"}><Text id="note" label="Keterangan" value={note()} onValue={setNote} placeholder="Misalnya beli plastik" /></Show>
              <button class="go" disabled={busy() || (d() !== "close" && (!amount() || !note().trim()))}>{d() === "close" ? "Tutup kasir" : "Simpan"}</button>
            </form>
          </Modal>
        )}
      </Show>
    </main>
  );
}
