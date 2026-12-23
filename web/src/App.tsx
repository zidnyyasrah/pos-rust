import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, onMount, Show, Switch } from "solid-js";
import { api, lock, loginAsk, passAsk, type Boot, type Perm, type Shift } from "./api.ts";
import { startBundle } from "./Bundles.tsx";
import { Goods, startGoods } from "./Goods.tsx";
import { History } from "./History.tsx";
import { Account, Approval, Login, ROLES, Setup } from "./Login.tsx";
import type { Product } from "./pos.ts";
import { Reports } from "./Reports.tsx";
import { listenScanner } from "./scanner.ts";
import { Sell } from "./Sell.tsx";
import { Settings } from "./Settings.tsx";
import { Stock } from "./Stock.tsx";
import { OpenShift, since, Till } from "./Till.tsx";
import { open, say, setToast, toast } from "./ui.tsx";

const PAGES: { id: string; name: string; any: Perm[] }[] = [
  { id: "jual", name: "Jual", any: ["sell"] },
  { id: "riwayat", name: "Riwayat", any: ["sell", "report"] },
  { id: "kas", name: "Kas", any: ["sell"] },
  { id: "barang", name: "Barang", any: ["goods"] },
  { id: "stok", name: "Stok", any: ["stock"] },
  { id: "laporan", name: "Laporan", any: ["report"] },
  { id: "atur", name: "Pengaturan", any: ["settings"] },
];
const IDLE = 10 * 60_000;

export function App(props: { boot: Boot }) {
  const [boot, setBoot] = createSignal(props.boot);
  const [shift, setShift] = createSignal<Shift | null>(props.boot.shift);
  const [account, setAccount] = createSignal(false);
  const me = () => boot().me;
  const can = (p: Perm) => !!me()?.perms.includes(p);
  const pages = createMemo(() => PAGES.filter((p) => p.any.some(can)));
  const [hash, setHash] = createSignal(location.hash.slice(1));
  // Someone without the right to a page lands on the first one they may open.
  const page = createMemo(() => pages().find((p) => p.id === hash())?.id ?? pages()[0]?.id ?? "");
  const go = (p: string) => { location.hash = p; setHash(p); };
  const home = () => go(pages()[0]?.id ?? "");
  const refresh = async () => { const b = await api<Boot>("GET", "/boot"); setBoot(b); setShift(b.shift); };
  const setProducts = (products: Product[]) => setBoot((b) => ({ ...b, products }));

  onMount(() => {
    onCleanup(listenScanner());
    const f = () => setHash(location.hash.slice(1));
    addEventListener("hashchange", f);
    // Anyone who can do more than sell is locked out after ten quiet minutes.
    let timer = 0;
    const alive = () => { clearTimeout(timer); timer = window.setTimeout(() => { if (me()?.perms.some((p) => p !== "sell")) lock(); }, IDLE); };
    addEventListener("pointerdown", alive, true);
    addEventListener("keydown", alive, true);
    createEffect(on(me, alive));
    onCleanup(() => { removeEventListener("hashchange", f); removeEventListener("pointerdown", alive, true); removeEventListener("keydown", alive, true); clearTimeout(timer); });
  });
  // A till left open overnight mixes two days of cash in one count.
  createEffect(on(() => (page() === "jual" ? shift()?.id : undefined), (id) => {
    const at = shift()?.opened_at ?? Date.now();
    if (id && Date.now() - at > 16 * 3600_000) say(`Kasir belum ditutup sejak ${since(at)}`, { name: "Ke halaman Kas", run: () => go("kas") });
  }));
  const signedIn = async (user: number) => {
    if (me() && me()!.id !== user) return location.reload(); // someone else: start clean
    const done = loginAsk();
    if (done) done(); else await refresh();
  };

  return (
    <>
      <Show when={!boot().setup} fallback={<Setup onDone={refresh} />}>
        <Show when={me()} fallback={<Login shop={boot().shop.name} users={boot().users} onDone={signedIn} />}>
          {(me) => (
            <div class="app" inert={!!loginAsk()}>
              <header class="top">
                <div class="logo"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M5 15h22q0 13-11 13T5 15z" fill="#fff" /><path d="M16 13Q14 5 23 4q1 8-7 9z" fill="#ffc53d" /><path d="M15 13Q14 7 8 7q0 6 7 6z" fill="#8fe0b0" /></svg><span>{boot().shop.name}</span></div>
                <nav aria-label="Halaman">
                  <For each={pages()}>{(p) => <button aria-current={page() === p.id ? "page" : undefined} onClick={() => go(p.id)}>{p.name}<Show when={p.id === "atur" && boot().backup_error}><i class="alert" title="Cadangan data gagal" /></Show></button>}</For>
                </nav>
                <button class="who" aria-label={`Akun ${me().name}`} onClick={() => setAccount(true)}><span class="face">{me().name[0].toUpperCase()}</span><span class="who-text"><b>{me().name}</b><small>{ROLES[me().role]}</small></span></button>
              </header>
              <Switch fallback={<main class="page"><p>Akun ini belum punya akses. Minta admin mengaturnya.</p></main>}>
                <Match when={page() === "jual"}><Sell boot={boot()} mayDiscount={can("discount")} onNew={can("goods") ? (code) => { startGoods(code); go("barang"); } : undefined} products={boot().products} shift={shift()} onProducts={setProducts} onRefresh={refresh} /></Match>
                <Match when={page() === "riwayat"}><History onChanged={refresh} canVoid={!!shift() && can("sell")} full={can("report")} /></Match>
                <Match when={page() === "kas"}><Till shift={shift()} onShift={setShift} full={can("report")} onOpen={() => go("jual")} /></Match>
                <Match when={page() === "barang"}><Goods onSell={can("sell") ? () => go("jual") : undefined} bundles={boot().bundles} onChanged={refresh} onLeave={home} /></Match>
                <Match when={page() === "stok"}><Stock onChanged={refresh} onLeave={home} onLabels={can("goods") ? () => go("barang") : undefined} /></Match>
                <Match when={page() === "laporan"}><Reports products={boot().products} onStock={can("stock") ? () => go("stok") : undefined} onBundle={can("goods") ? (ids) => { startBundle(ids); go("barang"); } : undefined} /></Match>
                <Match when={page() === "atur"}><Settings onChanged={refresh} onLeave={home} admin={me().role === "admin"} me={me().id} /></Match>
              </Switch>
              <Show when={!shift() && page() === "jual"}><OpenShift onShift={setShift} /></Show>
              <Show when={account()}><Account me={me()} onClose={() => setAccount(false)} /></Show>
              <Show when={passAsk()} keyed>{(a) => <Approval users={boot().users.filter((u) => boot().approvers[a.perm].includes(u.id))} />}</Show>
            </div>
          )}
        </Show>
      </Show>
      <Show when={loginAsk()}><Login shop={boot().shop.name} users={boot().users} first={me()?.id} onDone={signedIn} /></Show>
      <Show when={toast()}>
        {(t) => <div class="toast" classList={{ above: open() > 0 || page() !== "jual", clear: !open() }} role="status"><span>{t().text}</span><Show when={t().act}>{(a) => <button onClick={() => { setToast(null); a().run(); }}>{a().name}</button>}</Show></div>}
      </Show>
    </>
  );
}
