import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { api, loginAsk, loginOnline, type Boot } from "./api.ts";
import { Art } from "./art.tsx";
import { buildIndex, num, rp, search, stockText, type Product } from "./pos.ts";
import { Before, since } from "./Till.tsx";
import { message, Modal, say, setOpen, Text, useBusy } from "./ui.tsx";

/** The owner's way in from outside the shop. A real password box, so the phone can remember it. */
export function OnlineLogin(props: { onDone: () => void }) {
  const [word, setWord] = createSignal("");
  const [wrong, setWrong] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  onMount(() => setOpen((n) => n + 1));
  onCleanup(() => setOpen((n) => n - 1));
  const go = async (e: Event) => {
    e.preventDefault();
    if (busy() || !word()) return;
    setBusy(true);
    try { await loginOnline(word()); props.onDone(); } catch (x) { setWrong(message(x)); }
    setBusy(false);
  };
  return (
    <div class="login">
      <div class="modal" role="dialog" aria-label="Masuk"><div class="pad"><h1>Laporan toko</h1><p class="sub">Kata sandinya diatur di program kasir, Pengaturan, bagian Online.</p></div>
        <form onSubmit={go}>
          <input type="text" name="username" autocomplete="username" value="pemilik" hidden />
          <label class="field"><span>Kata sandi</span><input id="o-word" type="password" name="password" autocomplete="current-password" autofocus value={word()} onInput={(e) => setWord(e.currentTarget.value)} /></label>
          <Show when={wrong()}><p class="warn" role="alert">{wrong()}</p></Show>
          <button class="go" disabled={busy() || !word()}>Masuk</button>
        </form>
      </div>
    </div>
  );
}

/** How old the numbers are. The shop reports in every minute, even when nothing is sold. */
export function Fresh(props: { online: NonNullable<Boot["online"]>; onNews: () => void }) {
  const [s, setS] = createSignal(props.online);
  const [lost, setLost] = createSignal(false);
  const load = () => {
    if (loginAsk() || document.hidden) return;
    api<NonNullable<Boot["online"]>>("GET", "/status").then((x) => { const news = x.rev !== s().rev; setS(x); setLost(false); if (news) props.onNews(); }, () => setLost(true));
  };
  onMount(() => {
    const t = setInterval(load, 30_000);
    document.addEventListener("visibilitychange", load);
    onCleanup(() => { clearInterval(t); document.removeEventListener("visibilitychange", load); });
  });
  const quiet = () => !!s().at && s().now - s().at! > 5 * 60_000;
  return (
    <p class="fresh" classList={{ old: lost() || quiet() || !s().at }} role="status">
      {lost() ? "Internet di perangkat ini terputus. " : !s().at ? "Menunggu data pertama dari toko." : quiet() ? "Toko sedang tidak tersambung. " : ""}
      <Show when={s().at}>{(at) => <>Data per {since(at())}</>}</Show>
    </p>
  );
}

export function StockView(props: { products: Product[]; onOpen: () => void }) {
  const list = () => props.products;
  const [q, setQ] = createSignal("");
  const [only, setOnly] = createSignal("");
  const [limit, setLimit] = createSignal(100);
  onMount(() => props.onOpen());
  const index = createMemo(() => buildIndex(list()));
  const cats = createMemo(() => [...new Set(list().map((p) => p.cat))]);
  const hits = createMemo(() => (only() === "@habis" ? search(index(), q()).filter((p) => p.stock <= 0) : search(index(), q(), only())));
  return (
    <main class="page">
      <h1>Stok</h1>
      <div class="head">
        <input id="find" class="find" placeholder="Cari barang" aria-label="Cari barang" autocomplete="off" value={q()} onInput={(e) => { setQ(e.currentTarget.value); setLimit(100); }} />
        <select id="only" class="only" aria-label="Tampilkan" onChange={(e) => { setOnly(e.currentTarget.value); setLimit(100); }}><option value="">Semua kategori</option><For each={cats()}>{(c) => <option>{c}</option>}</For><option value="@habis">Stok habis</option></select>
      </div>
      <Show when={list().length}>
        <p class="sub">{hits().length ? `${num(hits().length)} barang` : "Barang tidak ditemukan."}</p>
        <ul class="rows"><For each={hits().slice(0, limit())}>{(p) => (
          <li class="flat"><span class="thumb" style={{ "--c": p.color }}><Art p={p} /></span><span class="grow"><b>{p.name}</b><small>{p.cat}, {rp(p.price)}{p.kind === "curah" ? "/kg" : ""}</small></span><strong classList={{ warn: p.stock <= 0 }}>{stockText(p)}</strong></li>
        )}</For></ul>
        <Show when={hits().length > limit()}><button class="soft more" onClick={() => setLimit((n) => n + 200)}>Tampilkan lagi</button></Show>
      </Show>
    </main>
  );
}
export const TillView = () => <main class="page narrow"><h1>Kas</h1><Before tick={null} none="Belum ada kasir yang ditutup." /></main>;

type State = { url: string | null; at: number | null; error: string | null; waiting: number };
/** Settings in the shop: where the online copy lives. */
export function OnlineSettings() {
  const [s, setS] = createSignal<State>();
  const [url, setUrl] = createSignal("");
  const [code, setCode] = createSignal("");
  const [word, setWord] = createSignal("");
  const [sure, setSure] = createSignal(false);
  const [busy, run] = useBusy();
  const load = () => api<State>("GET", "/online").then(setS, (e) => say(message(e)));
  onMount(() => {
    load().then(() => setUrl(s()?.url ?? ""));
    const t = setInterval(() => { if (!document.hidden && !loginAsk() && s()?.url) load(); }, 4000);
    onCleanup(() => clearInterval(t));
  });
  const on = () => !!s()?.url;
  const ok = () => url().trim() && (on() ? code().trim() || word() || url() !== s()!.url : code().trim() && word());
  const save = () => run(async () => {
    await api("PUT", "/online", { url: url(), code: code(), password: word() });
    setCode(""); setWord("");
    await load();
    setUrl(s()?.url ?? "");
    say("Tersambung. Data mulai dikirim.");
  });
  return (
    <Show when={s()}>
      {(x) => (
        <>
          <p class="sub">Salinan data dikirim ke server Anda, jadi laporan, riwayat, dan stok bisa dilihat dari HP. Hanya bisa dilihat, tidak bisa mengubah toko. Kasir tetap jalan tanpa internet, dan yang tertunda dikirim nanti.</p>
          <Show when={on()}>
            <div class="tint online" id="o-state">
              <b classList={{ warn: !!x().error }}>{x().error ? `Belum terkirim: ${x().error}` : x().at ? "Tersambung" : "Menyambung…"}</b>
              <p>{x().at ? `Terakhir terkirim ${since(x().at!)}. ` : ""}{x().waiting ? `${num(x().waiting)} transaksi menunggu dikirim.` : ""}{x().error ? " Dicoba lagi otomatis." : ""}</p>
            </div>
          </Show>
          <form class="bare" onSubmit={(e) => { e.preventDefault(); if (ok()) save(); }}>
            <Text id="o-url" label="Alamat server" value={url()} onValue={setUrl} placeholder="https://laporan.tokoanda.com" />
            <label class="field"><span>Kode sambungan</span><input id="o-code" class="secret" autocomplete="off" spellcheck={false} value={code()} onInput={(e) => setCode(e.currentTarget.value)} placeholder={on() ? "Kosongkan kalau tidak diganti" : ""} /><small>Tampil di server setelah menjalankan "pos online kode"</small></label>
            <label class="field"><span>{on() ? "Kata sandi baru untuk masuk online" : "Kata sandi untuk masuk online"}</span><input id="o-pass" type="password" autocomplete="new-password" value={word()} onInput={(e) => setWord(e.currentTarget.value)} placeholder={on() ? "Kosongkan kalau tidak diganti" : ""} /><small>Paling sedikit 10 karakter, jangan hanya angka</small></label>
            <button class="go" disabled={busy() || !ok()}>{busy() ? "Menyambung…" : on() ? "Simpan" : "Sambungkan"}</button>
          </form>
          <Show when={on()}><button class="link" onClick={() => setSure(true)}>Putuskan sambungan</button></Show>
          <Show when={sure()}>
            <Modal title="Putuskan sambungan" onClose={() => setSure(false)}>
              <div class="pad"><p>Pengiriman berhenti. Data yang sudah ada di server tetap di sana sampai Anda menghapusnya.</p>
                <div class="row"><button class="soft" onClick={() => setSure(false)}>Tidak jadi</button><button class="go danger" disabled={busy()} onClick={() => run(async () => { await api("DELETE", "/online"); setSure(false); setUrl(""); await load(); })}>Putuskan</button></div></div>
            </Modal>
          </Show>
        </>
      )}
    </Show>
  );
}
