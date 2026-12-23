import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, onMount, Show, Switch } from "solid-js";
import { api, lock, loginAsk, logout, onlineSession, passAsk, type Boot, type Perm, type Shift } from "./api.ts";
import { arrive, help, listenKeys, setHelp } from "./keys.ts";
import { startBundle } from "./Bundles.tsx";
import { Goods, startGoods } from "./Goods.tsx";
import { Help } from "./Help.tsx";
import { History, openSale } from "./History.tsx";
import { ended, Account, Approval, Login, ROLES, Setup } from "./Login.tsx";
import { device, lookAtDevices, trouble } from "./device.ts";
import { Fresh, OnlineLogin, StockView, TillView } from "./Online.tsx";
import type { Product } from "./pos.ts";
import { Admin } from "./Admin.tsx";
import { Reports } from "./Reports.tsx";
import { listenScanner } from "./scanner.ts";
import { Sell } from "./Sell.tsx";
import { Settings, showDevices } from "./Settings.tsx";
import { Stock } from "./Stock.tsx";
import { OpenShift, since, Till } from "./Till.tsx";
import { Modal, open, say, setToast, toast, useBusy } from "./ui.tsx";

const PAGES: { id: string; name: string; any: Perm[]; admin?: boolean }[] = [
  { id: "jual", name: "Jual", any: ["sell"] },
  { id: "riwayat", name: "Riwayat", any: ["sell", "report"] },
  { id: "kas", name: "Kas", any: ["sell"] },
  { id: "barang", name: "Barang", any: ["goods"] },
  { id: "stok", name: "Stok", any: ["stock"] },
  { id: "laporan", name: "Laporan", any: ["report"] },
  { id: "atur", name: "Pengaturan", any: ["settings"] },
  { id: "admin", name: "Admin", any: ["report"], admin: true },
];
/** On the online server: look, but change nothing. */
const VIEW: typeof PAGES = [
  { id: "laporan", name: "Laporan", any: ["report"] },
  { id: "riwayat", name: "Riwayat", any: ["report"] },
  { id: "stok", name: "Stok", any: ["report"] },
  { id: "kas", name: "Kas", any: ["report"] },
];
const IDLE = 10 * 60_000;

export function App(props: { boot: Boot }) {
  const [boot, setBoot] = createSignal(props.boot);
  const [shift, setShift] = createSignal<Shift | null>(props.boot.shift);
  const [account, setAccount] = createSignal(false);
  const [missed, setMissed] = createSignal(false);
  const [printing, print] = useBusy();
  const settle = (how: "POST" | "DELETE") => print(async () => {
    try {
      const r = await api<{ printed?: number }>(how, "/devices/missed");
      say(r.printed ? `${r.printed} struk dikirim ke printer` : "Struk itu tidak dicetak");
    } finally { setMissed(false); await lookAtDevices(); }
  });
  const me = () => boot().me;
  const can = (p: Perm) => !!me()?.perms.includes(p);
  const pages = createMemo(() => (boot().online ? VIEW : PAGES).filter((p) => p.any.some(can) && (!p.admin || me()?.role === "admin")));
  const [hash, setHash] = createSignal(location.hash.slice(1));
  // Someone without the right to a page lands on the first one they may open.
  const page = createMemo(() => pages().find((p) => p.id === hash())?.id ?? pages()[0]?.id ?? "");
  const go = (p: string) => { location.hash = p; setHash(p); };
  const home = () => go(pages()[0]?.id ?? "");
  const refresh = async () => { const b = await api<Boot>("GET", "/boot"); setBoot(b); setShift(b.shift); };
  const setProducts = (products: Product[]) => setBoot((b) => ({ ...b, products }));

  if (props.boot.online && props.boot.me) onlineSession();
  onMount(() => {
    if (!props.boot.online) onCleanup(listenScanner());
    // A file that misses its button must not replace the whole screen.
    const miss = (e: DragEvent) => e.preventDefault();
    addEventListener("dragover", miss);
    addEventListener("drop", miss);
    onCleanup(() => { removeEventListener("dragover", miss); removeEventListener("drop", miss); });
    const f = () => setHash(location.hash.slice(1));
    addEventListener("hashchange", f);
    onCleanup(listenKeys({ pages, go, account: () => { if (me()) setAccount(true); } }));
    createEffect(on(page, arrive));
    // Anyone who can do more than sell is locked out after ten quiet minutes.
    if (!props.boot.online) {
      const look = () => { if (me()) void lookAtDevices(); };
      createEffect(on(() => me()?.id, look));
      const t = setInterval(look, 15_000);
      onCleanup(() => clearInterval(t));
    }
    let timer = 0;
    const alive = () => { clearTimeout(timer); timer = window.setTimeout(() => { if (!boot().online && me()?.perms.some((p) => p !== "sell")) lock(); }, IDLE); };
    addEventListener("pointerdown", alive, true);
    addEventListener("keydown", alive, true);
    createEffect(on(me, alive));
    onCleanup(() => { removeEventListener("hashchange", f); removeEventListener("pointerdown", alive, true); removeEventListener("keydown", alive, true); clearTimeout(timer); });
  });
  // A till left open overnight mixes two days of cash in one count.
  createEffect(on([page, me], () => queueMicrotask(() => document.querySelector(".top [aria-current]")?.scrollIntoView({ inline: "center", block: "nearest" }))));
  createEffect(on(() => (page() === "jual" ? shift()?.id : undefined), (id) => {
    const at = shift()?.opened_at ?? Date.now();
    if (id && Date.now() - at > 16 * 3600_000) say(`Kasir belum ditutup sejak ${since(at)}`, { name: "Ke halaman Kas", run: () => go("kas") });
  }));
  // Stock on the online pages follows the shop, but a phone need not load it for every sale.
  let loaded = Date.now();
  const products = (now = false) => {
    if (!now && Date.now() - loaded < 120_000) return;
    loaded = Date.now();
    api<Product[]>("GET", "/products").then(setProducts, () => { loaded = 0; });
  };
  const signedIn = async (user: number) => {
    if (me() && me()!.id !== user) return location.reload(); // someone else: start clean
    const done = loginAsk();
    if (done) done();
    await refresh();
  };

  return (
    <>
      <Show when={!boot().setup} fallback={<Setup onDone={refresh} />}>
        <Show when={me()} fallback={boot().online ? <OnlineLogin onDone={() => void refresh()} /> : <Login shop={boot().shop.name} users={boot().users} onDone={signedIn} />}>
          {(me) => (
            <div class="app" classList={{ view: !!boot().online || !!boot().clock_ahead }} inert={!!loginAsk()}>
              <header class="top">
                <div class="logo"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M5 15h22q0 13-11 13T5 15z" fill="#fff" /><path d="M16 13Q14 5 23 4q1 8-7 9z" fill="#ffc53d" /><path d="M15 13Q14 7 8 7q0 6 7 6z" fill="#8fe0b0" /></svg><span>{boot().shop.name}</span></div>
                <nav aria-label="Halaman">
                  <For each={pages()}>{(p, i) => <button title={`Alt+${i() + 1}`} aria-current={page() === p.id ? "page" : undefined} onClick={() => go(p.id)}>{p.name}<Show when={p.id === "atur" && (boot().backup_error || boot().online_error)}><i class="alert" title={boot().backup_error ? "Cadangan data gagal" : "Laporan online belum terkirim"} /></Show></button>}</For>
                </nav>
                <Show when={!boot().online && trouble(device())}>{(t) => <button class="alarm" classList={{ soon: t().level !== "bad" }} role="alert" onClick={() => { if (can("settings")) { showDevices(); go("atur"); } else say(`${t().text}. ${t().hint}`); }}>{t().text}</button>}</Show>
                <Show when={!boot().online && can("sell") && !trouble(device()) && device()?.missed}>{(n) => <button class="alarm soon" onClick={() => setMissed(true)}>{n()} struk belum tercetak</button>}</Show>
                <button class="ask" aria-label="Tombol cepat, F1" title="Tombol cepat (F1)" onClick={() => setHelp(true)}>?</button>
                <button class="who" aria-label={`Akun ${me().name}`} onClick={() => setAccount(true)}><span class="face">{me().name[0].toUpperCase()}</span><span class="who-text"><b>{me().name}</b><small>{boot().online ? "Hanya lihat" : ROLES[me().role]}</small></span></button>
              </header>
              <Show when={boot().online} keyed>{(o) => <Fresh online={o} onNews={products} />}</Show>
              <Show when={boot().clock_ahead}>{(at) => <p class="synced old" role="alert">Jam komputer salah? Transaksi terakhir tercatat {new Date(at()).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" })}, padahal sekarang {new Date().toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" })}. Betulkan jam Windows dulu, lalu <button class="link" onClick={() => void refresh()}>cek lagi</button></p>}</Show>
              <Switch fallback={<main class="page"><p>Akun ini belum punya akses. Minta admin mengaturnya.</p></main>}>
                <Match when={page() === "jual"}><Sell boot={boot()} mayDiscount={can("discount")} onNew={can("goods") ? (code) => { startGoods(code); go("barang"); } : undefined} onReceipt={(id) => { openSale(id); go("riwayat"); }} products={boot().products} shift={shift()} onProducts={setProducts} onRefresh={refresh} /></Match>
                <Match when={boot().online && page() === "stok"}><StockView products={boot().products} onOpen={() => products(true)} /></Match>
                <Match when={boot().online && page() === "kas"}><TillView /></Match>
                <Match when={page() === "riwayat"}><History view={!!boot().online} onAgain={() => go("jual")} onChanged={refresh} canVoid={!!shift() && can("sell")} full={can("report")} /></Match>
                <Match when={page() === "kas"}><Till shift={shift()} onShift={setShift} full={can("report")} onOpen={() => go("jual")} /></Match>
                <Match when={page() === "barang"}><Goods onSell={can("sell") ? () => go("jual") : undefined} bundles={boot().bundles} onChanged={refresh} onLeave={home} /></Match>
                <Match when={page() === "stok"}><Stock onChanged={refresh} onLeave={home} onLabels={can("goods") ? () => go("barang") : undefined} /></Match>
                <Match when={page() === "laporan"}><Reports products={boot().products} onStock={can("stock") ? () => go("stok") : undefined} onBundle={can("goods") ? (ids) => { startBundle(ids); go("barang"); } : undefined} /></Match>
                <Match when={page() === "admin"}><Admin backupError={boot().backup_error} onGo={go} /></Match>
                <Match when={page() === "atur"}><Settings onChanged={refresh} onLeave={home} admin={me().role === "admin"} me={me().id} /></Match>
              </Switch>
              <Show when={!shift() && page() === "jual"}><OpenShift onShift={setShift} /></Show>
              <Show when={help()}><Help page={page()} name={pages().find((p) => p.id === page())?.name ?? ""} /></Show>
              <Show when={missed()}>
                <Modal title="Struk belum tercetak" onClose={() => setMissed(false)}><div class="pad"><p>{device()?.missed} struk gagal dicetak waktu printer bermasalah. Penjualannya sudah tersimpan.</p><div class="row"><button class="soft" disabled={printing()} onClick={() => settle("DELETE")}>Tidak perlu</button><button class="go" autofocus disabled={printing()} onClick={() => settle("POST")}>Cetak sekarang</button></div></div></Modal>
              </Show>
              <Show when={account()}>
                <Show when={boot().online} fallback={<Account me={me()} onClose={() => setAccount(false)} />}>
                  <Modal title={boot().shop.name} onClose={() => setAccount(false)}><div class="pad"><p>Halaman ini hanya untuk melihat. Harga, stok, dan pengaturan diubah di toko.</p><div class="row"><button class="go" autofocus onClick={logout}>Keluar</button></div></div></Modal>
                </Show>
              </Show>
              <Show when={passAsk()} keyed>{(a) => <Approval users={boot().users.filter((u) => boot().approvers[a.perm].includes(u.id))} />}</Show>
            </div>
          )}
        </Show>
      </Show>
      <Show when={loginAsk() && boot().online}><OnlineLogin onDone={() => loginAsk()?.()} /></Show>
      <Show when={loginAsk() && !boot().online}><Login shop={boot().shop.name} users={boot().users} first={me()?.id} onDone={signedIn} /></Show>
      <Show when={ended()}><div class="login ended"><div class="modal" role="dialog" aria-label="Program ditutup"><div class="pad"><h1>Kasir sudah ditutup</h1><p>Buka lagi lewat ikon Kasir. Belanjaan yang belum dibayar tetap tersimpan.</p></div></div></div></Show>
      <Show when={!ended() && toast()}>
        {(t) => <div class="toast" classList={{ above: open() > 0 || page() !== "jual", clear: !open() }} role="status"><span>{t().text}</span><Show when={t().act}>{(a) => <button onClick={() => { setToast(null); a().run(); }}>{a().name} <kbd>Ctrl ↵</kbd></button>}</Show></div>}
      </Show>
    </>
  );
}
