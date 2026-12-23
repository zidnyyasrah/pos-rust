import { createSignal, For, Match, onMount, Show, Switch, type JSX } from "solid-js";
import { api, type Copy, type Printer, type Settings as Data } from "./api.ts";
import { lookAtDevices, setDevice, type DeviceState } from "./device.ts";
import { Devices } from "./Devices.tsx";
import { OnlineSettings } from "./Online.tsx";
import { num } from "./pos.ts";
import { ReceiptDesign } from "./Receipt.tsx";
import { Users } from "./Users.tsx";
import { clock, message, Modal, Num, say, Text, useBusy, TextSize } from "./ui.tsx";

const date = (d: Date) => d.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
function copyName(c: Copy) {
  const [, before, y, m, d, time] = /^(pos|sebelum-pulih)-(\d{4})-(\d\d)-(\d\d)(?:-(\d{4}))?/.exec(c.name) ?? [];
  if (!before) return c.name.startsWith("sebelum-versi-") ? "Sebelum program diperbarui" : c.name;
  const day = date(new Date(+y, +m - 1, +d));
  return before === "pos" ? day : `Sebelum dipulihkan, ${day} ${time.slice(0, 2)}.${time.slice(2)}`;
}
/** Puts an earlier backup back. The server first saves what is there now. */
function Restore(props: { onClose: () => void }) {
  const [list, setList] = createSignal<Copy[]>();
  const [one, setOne] = createSignal<Copy | null>(null);
  const [pin, setPin] = createSignal("");
  const [busy, run] = useBusy();
  onMount(() => api<Copy[]>("GET", "/backups").then(setList, (e) => { say(message(e)); props.onClose(); }));
  const go = () => run(async () => {
    await api("POST", "/restore", { name: one()!.name, second: one()!.second, pin: pin() });
    // Unfinished carts and forms point at goods in the data that was just replaced.
    try { Object.keys(localStorage).filter((k) => k.startsWith("pos-")).forEach((k) => localStorage.removeItem(k)); } catch { /* storage may be off */ }
    location.reload();
  });
  const about = (c: Copy) => `${c.shop}, ${num(c.sales)} transaksi${c.last_sale ? `, terakhir ${date(new Date(c.last_sale))} ${clock(c.last_sale)}` : ""}`;
  return (
    <Modal wide title="Pulihkan dari cadangan" onClose={props.onClose}>
      <Show when={one()} keyed fallback={
        <div class="pad"><Show when={list()} fallback={<p class="sub">Membaca cadangan…</p>}>
          <p class="sub">Pilih cadangan yang mau dipakai. Untuk PC baru, isi dulu folder flashdisk di "Salin juga ke folder ini", simpan, lalu buka lagi.</p>
          <ul class="rows" id="copies"><For each={list()} fallback={<li class="sub">Belum ada cadangan.</li>}>{(c) => <li><button type="button" onClick={() => { setOne(c); queueMicrotask(() => document.querySelector<HTMLInputElement>("#r-pin")?.focus()); }}><span class="grow"><b>{copyName(c)}</b><small>{about(c)}</small></span><Show when={c.second}><span class="pill">Folder kedua</span></Show></button></li>}</For></ul>
        </Show></div>}>
        {(c) => (
          <form onSubmit={(e) => { e.preventDefault(); if (pin().length >= 4) go(); }}>
            <p><b>{copyName(c)}</b><br />{about(c)}</p>
            <p class="warn">Penjualan, stok, barang, pengguna, dan pengaturan sesudah cadangan ini akan hilang dari program. Data sekarang disimpan dulu, jadi masih bisa dikembalikan lewat daftar yang sama.</p>
            <Text id="r-pin" label="PIN Anda" type="password" autofocus value={pin()} onValue={setPin} />
            <div class="row"><button type="button" class="soft" disabled={busy()} onClick={() => { setPin(""); setOne(null); }}>Kembali</button><button class="go danger" disabled={busy() || pin().length < 4}>Pulihkan</button></div>
          </form>
        )}
      </Show>
    </Modal>
  );
}

export const Group = (props: { name: string; children: JSX.Element }) => <section class="group"><h2>{props.name}</h2><div>{props.children}</div></section>;

/** The shop's settings while they are being changed; every tab works on the same copy. */
function shopForm(first: Data, onChanged: () => Promise<void>) {
  const [d, setD] = createSignal(first);
  const [saved, setSaved] = createSignal(first.shop);
  const [busy, run] = useBusy();
  const shop = (x: Partial<Data["shop"]>) => setD((o) => ({ ...o, shop: { ...o.shop, ...x } }));
  const printer = (x: Partial<Printer>) => shop({ printer: { ...d().shop.printer, ...x } });
  const store = async () => {
    const s = d().shop, other = JSON.stringify(s.printer) !== JSON.stringify(saved().printer);
    await api("PUT", "/settings", s);
    setSaved(s);
    if (other) api<DeviceState>("POST", "/devices/check").then(setDevice, () => {});
    await onChanged();
  };
  const dirty = () => JSON.stringify(d().shop) !== JSON.stringify(saved());
  /** Saves first, so what is tested is what is on the screen. */
  const test = (what: "printer" | "receipt" | "drawer") => run(async () => {
    if (dirty()) await store();
    const r = await api<{ virtual: boolean }>("POST", "/printer/test", { what }).finally(lookAtDevices);
    say(r.virtual ? "Belum ada printer, jadi tidak ada yang dicetak" : what === "drawer" ? "Perintah buka laci dikirim" : "Dikirim ke printer");
  });
  const reload = async () => { const x = await api<Data>("GET", "/settings"); setSaved(x.shop); setD(x); };
  return { d, setD, saved, busy, run, shop, printer, store, dirty, test, reload };
}
export type ShopForm = ReturnType<typeof shopForm>;

function ShopSettings(props: { form: ShopForm; admin: boolean; onChanged: () => Promise<void> }) {
  const { d: s, setD, busy, run, shop, store, reload } = props.form;
  const [sure, setSure] = createSignal(false);
  const [restoring, setRestoring] = createSignal(false);
  return (
    <>
      <Group name="Toko"><Text id="s-shop" label="Nama toko" value={s().shop.name} onValue={(name) => shop({ name })} /></Group>
              <Group name="Diskon">
              <Num id="s-free" label="Diskon tanpa persetujuan, paling besar (%)" value={s().shop.free_discount} onValue={(n) => shop({ free_discount: Math.min(n, 100) })} />
              </Group>
              <Group name="Layar"><div class="field"><span>Ukuran teks di komputer ini</span><TextSize /></div></Group>
              <Group name="Stok">
              <Num id="s-expiry" label="Ingatkan kedaluwarsa berapa hari sebelumnya" value={s().shop.expiry_days} onValue={(expiry_days) => shop({ expiry_days })} />
              </Group>
              <Group name="Cadangan data">
              <p class="sub">Dibuat otomatis tiap hari dan saat kasir ditutup, 30 hari terakhir disimpan. Terakhir: {s().backup ?? "belum ada"}. Folder: {s().folder}</p>
              <Show when={s().backup_error}>{(e) => <p class="warn" role="alert">Cadangan terakhir gagal: {e()}. Dicoba lagi otomatis tiap setengah jam.</p>}</Show>
              <Text id="s-back" label="Salin juga ke folder ini" value={s().shop.backup_dir} onValue={(backup_dir) => shop({ backup_dir })} placeholder="Misalnya flashdisk E:\cadangan" />
              <button type="button" class="soft" data-k="F4" disabled={busy()} onClick={() => run(async () => { await store(); try { await api("POST", "/backup"); say("Cadangan dibuat"); } finally { await reload(); await props.onChanged(); } })}>Buat cadangan sekarang</button>
              <Show when={props.admin}><button type="button" class="link" onClick={() => setRestoring(true)}>Pulihkan dari cadangan</button></Show>
              </Group>
              <Show when={s().windows || s().samples}><Group name="Lainnya">
              <Show when={s().windows}>
                <label class="check"><input type="checkbox" checked={s().autostart} onChange={(e) => { const on = e.currentTarget.checked; run(async () => { await api("PUT", "/autostart", { on }); setD((o) => ({ ...o, autostart: on })); }); }} />Jalankan saat Windows menyala</label>
                <label class="check"><input type="checkbox" checked={s().shortcut} onChange={(e) => { const on = e.currentTarget.checked; run(async () => { await api("PUT", "/shortcut", { on }); setD((o) => ({ ...o, shortcut: on })); }); }} />Ikon Kasir di desktop</label>
              </Show>
              <Show when={s().samples}>
                <button type="button" class="soft bad" disabled={busy()} onClick={() => sure() ? run(async () => { await api("DELETE", "/samples"); setD((o) => ({ ...o, samples: 0 })); await props.onChanged(); say("Barang contoh dihapus"); }) : setSure(true)}>{sure() ? "Yakin hapus semua barang contoh?" : `Hapus ${s().samples} barang contoh`}</button>
              </Show>
              </Group></Show>
      <Show when={restoring()}><Restore onClose={() => setRestoring(false)} /></Show>
    </>
  );
}

const [tab, setTab] = createSignal("toko");
export const showDevices = () => setTab("alat");

export function Settings(props: { onChanged: () => Promise<void>; onLeave: () => void; admin: boolean; me: number }) {
  const [form, setForm] = createSignal<ShopForm>();
  onMount(() => api<Data>("GET", "/settings").then((x) => setForm(shopForm(x, props.onChanged)), (e) => { say(message(e)); props.onLeave(); }));
  const tabs = () => [["toko", "Toko"], ["alat", "Perangkat"], ["struk", "Struk"], ...(props.admin ? [["orang", "Pengguna"], ["online", "Online"]] : [])];
  const at = () => (tabs().some(([id]) => id === tab()) ? tab() : "toko");
  return (
    <main class="page">
      <h1>Pengaturan</h1>
      <div class="seg tabs"><For each={tabs()}>{([id, name]) => <button aria-pressed={at() === id} onClick={() => setTab(id)}>{name}</button>}</For></div>
      <Show when={form()}>
        {(f) => (
          <>
            <Switch>
              <Match when={at() === "toko"}><ShopSettings form={f()} admin={props.admin} onChanged={props.onChanged} /></Match>
              <Match when={at() === "alat"}><Devices form={f()} /></Match>
              <Match when={at() === "struk"}><ReceiptDesign form={f()} /></Match>
              <Match when={at() === "orang"}><Users me={props.me} onChanged={props.onChanged} /></Match>
              <Match when={at() === "online"}><OnlineSettings /></Match>
            </Switch>
            <Show when={f().dirty()}><div class="savebar"><p>Ada perubahan yang belum disimpan</p><button class="go" data-k="F9" disabled={f().busy()} onClick={() => f().run(async () => { await f().store(); say("Pengaturan disimpan"); lookAtDevices(); })}>Simpan pengaturan</button></div></Show>
          </>
        )}
      </Show>
    </main>
  );
}
