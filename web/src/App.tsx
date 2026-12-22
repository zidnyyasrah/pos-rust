import { createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { api, lock, pinAsk, setPinAsk, setupShop, unlock, type Boot, type Shift } from "./api.ts";
import type { Product } from "./pos.ts";
import { Goods } from "./Goods.tsx";
import { History } from "./History.tsx";
import { listenScanner } from "./scanner.ts";
import { Sell } from "./Sell.tsx";
import { Settings } from "./Settings.tsx";
import { Stock } from "./Stock.tsx";
import { OpenShift, Till } from "./Till.tsx";
import { message, Modal, open, setToast, Text, toast, useBusy } from "./ui.tsx";

const PAGES = [["jual", "Jual"], ["riwayat", "Riwayat"], ["kas", "Kas"], ["barang", "Barang"], ["stok", "Stok"], ["atur", "Pengaturan"]] as const;
type Page = (typeof PAGES)[number][0];

function Pin() {
  const [pin, setPin] = createSignal("");
  const [wrong, setWrong] = createSignal("");
  const done = (ok: boolean) => { const f = pinAsk()!; setPinAsk(null); f(ok); };
  const go = async (e: Event) => {
    e.preventDefault();
    try { await unlock(pin()); done(true); } catch (x) { setWrong(message(x)); setPin(""); }
  };
  return (
    <Modal title="PIN pemilik" onClose={() => done(false)}>
      <form onSubmit={go}>
        <Text id="pin" label="Bagian ini hanya untuk pemilik toko" type="password" autofocus value={pin()} onValue={setPin} />
        <Show when={wrong()}><p class="warn" role="alert">{wrong()}</p></Show>
        <button class="go" disabled={pin().length < 4}>Buka</button>
      </form>
    </Modal>
  );
}

function Setup(props: { onDone: () => void }) {
  const [name, setName] = createSignal("");
  const [pin, setPin] = createSignal("");
  const [again, setAgain] = createSignal("");
  const [samples, setSamples] = createSignal(true);
  const [busy, run] = useBusy();
  const ok = () => name().trim() && /^\d{4,8}$/.test(pin()) && pin() === again();
  return (
    <Modal title="Siapkan toko">
      <form onSubmit={(e) => { e.preventDefault(); if (ok()) run(async () => { await setupShop({ name: name(), pin: pin(), samples: samples() }); props.onDone(); }); }}>
        <Text id="shop-name" label="Nama toko" autofocus value={name()} onValue={setName} placeholder="Tercetak di struk" />
        <div class="two">
          <Text id="new-pin" label="PIN pemilik" type="password" value={pin()} onValue={setPin} hint="4 sampai 8 angka. Catat, karena belum ada fitur lupa PIN." />
          <Text id="new-pin2" label="Ulangi PIN" type="password" value={again()} onValue={setAgain} hint={again() && again() !== pin() ? "Belum sama" : ""} />
        </div>
        <label class="check"><input type="checkbox" checked={samples()} onChange={(e) => setSamples(e.currentTarget.checked)} />Isi dulu dengan 69 barang contoh</label>
        <button class="go" disabled={!ok() || busy()}>Mulai</button>
      </form>
    </Modal>
  );
}

export function App(props: { boot: Boot }) {
  const [boot, setBoot] = createSignal(props.boot);
  const [shift, setShift] = createSignal<Shift | null>(props.boot.shift);
  const fromHash = () => (PAGES.find((p) => "#" + p[0] === location.hash)?.[0] ?? "jual") as Page;
  const [page, setPage] = createSignal<Page>(fromHash());
  const go = (p: Page) => { location.hash = p; setPage(p); };
  const refresh = async () => { const b = await api<Boot>("GET", "/boot"); setBoot(b); setShift(b.shift); };
  const setProducts = (products: Product[]) => setBoot((b) => ({ ...b, products }));
  onMount(() => {
    onCleanup(listenScanner());
    const f = () => setPage(fromHash());
    addEventListener("hashchange", f);
    onCleanup(() => removeEventListener("hashchange", f));
  });

  return (
    <div class="app">
      <header class="top">
        <div class="logo"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M5 15h22q0 13-11 13T5 15z" fill="#fff" /><path d="M16 13Q14 5 23 4q1 8-7 9z" fill="#ffc53d" /><path d="M15 13Q14 7 8 7q0 6 7 6z" fill="#8fe0b0" /></svg><span>{boot().shop.name}</span></div>
        <nav aria-label="Halaman">
          <For each={PAGES}>{([id, name]) => <button aria-current={page() === id ? "page" : undefined} onClick={() => go(id)}>{name}</button>}</For>
        </nav>
        <div class="who"><b>{shift()?.cashier ?? "Kasir tutup"}</b><span>Kasir {boot().register}</span></div>
      </header>
      <Switch>
        <Match when={page() === "jual"}><Sell boot={boot()} products={boot().products} shift={shift()} onProducts={setProducts} onRefresh={refresh} /></Match>
        <Match when={page() === "riwayat"}><History onChanged={refresh} canVoid={!!shift()} /></Match>
        <Match when={page() === "kas"}><Till shift={shift()} onShift={setShift} /></Match>
        <Match when={page() === "barang"}><Goods onChanged={refresh} onLeave={() => go("jual")} /></Match>
        <Match when={page() === "stok"}><Stock onChanged={refresh} onLeave={() => go("jual")} /></Match>
        <Match when={page() === "atur"}><Settings onChanged={refresh} onLeave={() => go("jual")} onLock={() => { lock(); go("jual"); }} /></Match>
      </Switch>
      <Show when={boot().setup}><Setup onDone={refresh} /></Show>
      <Show when={!boot().setup && !shift() && page() === "jual"}><OpenShift onShift={setShift} onElse={() => go("barang")} /></Show>
      <Show when={pinAsk()}><Pin /></Show>
      <Show when={toast()}>
        {(t) => <div class="toast" classList={{ above: open() > 0 || page() !== "jual" }} role="status"><span>{t().text}</span><Show when={t().act}>{(a) => <button onClick={() => { setToast(null); a().run(); }}>{a().name}</button>}</Show></div>}
      </Show>
    </div>
  );
}
