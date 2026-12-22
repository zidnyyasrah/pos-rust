import { createSignal, For, Match, onMount, Show, Switch } from "solid-js";
import { api, type Printer, type Settings as Data } from "./api.ts";
import { Users } from "./Users.tsx";
import { message, Num, say, Text, useBusy } from "./ui.tsx";

const KINDS: [string, string][] = [["virtual", "Virtual, tampil di layar saja"], ["windows", "Printer yang terpasang di Windows"], ["lan", "Printer jaringan (LAN)"], ["serial", "Port serial (COM)"], ["file", "Perangkat Linux"]];

function ShopSettings(props: { onChanged: () => Promise<void>; onLeave: () => void }) {
  const [d, setD] = createSignal<Data>();
  const [sure, setSure] = createSignal(false);
  const [busy, run] = useBusy();
  const [kept, setKept] = createSignal("");
  const dirty = () => !!d() && JSON.stringify(d()!.shop) !== kept();
  const load = () => api<Data>("GET", "/settings").then((x) => { setKept(JSON.stringify(x.shop)); setD(x); }, (e) => { say(message(e)); props.onLeave(); });
  onMount(load);
  const shop = (x: Partial<Data["shop"]>) => setD((o) => ({ ...o!, shop: { ...o!.shop, ...x } }));
  const printer = (x: Partial<Printer>) => shop({ printer: { ...d()!.shop.printer, ...x } });
  const store = async () => { const shop = d()!.shop; await api("PUT", "/settings", shop); setKept(JSON.stringify(shop)); await props.onChanged(); };
  const test = (drawer: boolean) => run(async () => {
    await store();
    const r = await api<{ virtual: boolean }>("POST", "/printer/test", { drawer });
    say(r.virtual ? "Printer virtual: tidak ada alat yang dipakai" : drawer ? "Perintah buka laci dikirim" : "Tes cetak dikirim");
  });
  return (
    <>
      <Show when={d()}>
        {(s) => {
          const p = () => s().shop.printer;
          return (
            <form class="bare" onSubmit={(e) => { e.preventDefault(); run(async () => { await store(); say("Pengaturan disimpan"); }); }}>
              <h2>Struk</h2>
              <Text id="s-name" label="Nama toko" value={s().shop.name} onValue={(name) => shop({ name })} />
              <Text id="s-addr" label="Alamat atau telepon" value={s().shop.address} onValue={(address) => shop({ address })} />
              <Text id="s-foot" label="Pesan penutup" value={s().shop.footer} onValue={(footer) => shop({ footer })} />
              <h2>Printer dan laci</h2>
              <label class="field"><span>Sambungan printer</span>
                <select id="s-kind" value={p().kind} onChange={(e) => printer({ kind: e.currentTarget.value, target: "" })}>
                  <For each={KINDS.filter(([k]) => (k !== "windows" || s().windows) && (k !== "file" || !s().windows))}>{([k, n]) => <option value={k} selected={p().kind === k}>{n}</option>}</For>
                </select></label>
              <Switch>
                <Match when={p().kind === "windows" || p().kind === "serial"}>
                  <label class="field"><span>{p().kind === "windows" ? "Nama printer" : "Port"}</span>
                    <select id="s-target" value={p().target} onChange={(e) => printer({ target: e.currentTarget.value })}>
                      <option value="">Pilih</option>
                      <For each={[...new Set([...(p().kind === "windows" ? s().printers : s().ports), p().target])].filter(Boolean)}>{(n) => <option value={n} selected={p().target === n}>{n}</option>}</For>
                    </select></label>
                </Match>
                <Match when={p().kind === "lan"}><Text id="s-ip" label="Alamat IP printer" value={p().target} onValue={(target) => printer({ target })} placeholder="192.168.1.50" /></Match>
                <Match when={p().kind === "file"}><Text id="s-dev" label="Perangkat" value={p().target} onValue={(target) => printer({ target })} placeholder="/dev/usb/lp0" /></Match>
              </Switch>
              <Show when={p().kind === "serial"}>
                <label class="field"><span>Kecepatan (baud)</span><select id="s-baud" onChange={(e) => printer({ baud: +e.currentTarget.value })}><For each={[9600, 19200, 38400, 115200]}>{(b) => <option selected={p().baud === b}>{b}</option>}</For></select></label>
              </Show>
              <div class="seg">
                <button type="button" aria-pressed={p().paper !== 80} onClick={() => printer({ paper: 58 })}>Kertas 58 mm</button>
                <button type="button" aria-pressed={p().paper === 80} onClick={() => printer({ paper: 80 })}>Kertas 80 mm</button>
              </div>
              <label class="check"><input type="checkbox" checked={p().cut} onChange={(e) => printer({ cut: e.currentTarget.checked })} />Potong kertas otomatis</label>
              <label class="check"><input type="checkbox" checked={p().drawer} onChange={(e) => printer({ drawer: e.currentTarget.checked })} />Buka laci saat bayar tunai</label>
              <Show when={p().drawer}>
                <div class="two">
                  <label class="field"><span>Pin laci</span><select id="s-pin" onChange={(e) => printer({ pin: +e.currentTarget.value })}><option value="0" selected={p().pin === 0}>Pin 2 (umum)</option><option value="1" selected={p().pin === 1}>Pin 5</option></select></label>
                  <Num id="s-pulse" label="Lama sinyal (milidetik)" value={p().pulse} onValue={(pulse) => printer({ pulse })} />
                </div>
              </Show>
              <div class="row"><button type="button" class="soft" disabled={busy()} onClick={() => test(false)}>Tes cetak</button><button type="button" class="soft" disabled={busy()} onClick={() => test(true)}>Tes buka laci</button></div>
              <h2>Diskon</h2>
              <Num id="s-free" label="Diskon tanpa persetujuan, paling besar (%)" value={s().shop.free_discount} onValue={(n) => shop({ free_discount: Math.min(n, 100) })} />
              <h2>Stok</h2>
              <Num id="s-expiry" label="Ingatkan kedaluwarsa berapa hari sebelumnya" value={s().shop.expiry_days} onValue={(expiry_days) => shop({ expiry_days })} />
              <h2>Cadangan data</h2>
              <p class="sub">Dibuat otomatis tiap hari dan saat kasir ditutup, 30 hari terakhir disimpan. Terakhir: {s().backup ?? "belum ada"}. Folder: {s().folder}</p>
              <Text id="s-back" label="Salin juga ke folder ini" value={s().shop.backup_dir} onValue={(backup_dir) => shop({ backup_dir })} placeholder="Misalnya flashdisk E:\cadangan" />
              <button type="button" class="soft" disabled={busy()} onClick={() => run(async () => { await store(); await api("POST", "/backup"); await load(); say("Cadangan dibuat"); })}>Buat cadangan sekarang</button>
              <h2>Lainnya</h2>
              <Show when={s().windows}>
                <label class="check"><input type="checkbox" checked={s().autostart} onChange={(e) => { const on = e.currentTarget.checked; run(async () => { await api("PUT", "/autostart", { on }); setD((o) => ({ ...o!, autostart: on })); }); }} />Jalankan saat Windows menyala</label>
              </Show>
              <Show when={s().samples}>
                <button type="button" class="soft bad" disabled={busy()} onClick={() => sure() ? run(async () => { await api("DELETE", "/samples"); setD((o) => ({ ...o!, samples: 0 })); await props.onChanged(); say("Barang contoh dihapus"); }) : setSure(true)}>{sure() ? "Yakin hapus semua barang contoh?" : `Hapus ${s().samples} barang contoh`}</button>
              </Show>
              <Show when={dirty()}><div class="savebar"><p>Ada perubahan yang belum disimpan</p><button class="go" disabled={busy()}>Simpan pengaturan</button></div></Show>
            </form>
          );
        }}
      </Show>
    </>
  );
}

export function Settings(props: { onChanged: () => Promise<void>; onLeave: () => void; admin: boolean; me: number }) {
  const [tab, setTab] = createSignal("toko");
  return (
    <main class="page narrow">
      <h1>Pengaturan</h1>
      <Show when={props.admin}>
        <div class="seg tabs"><button aria-pressed={tab() === "toko"} onClick={() => setTab("toko")}>Toko dan alat</button><button aria-pressed={tab() === "orang"} onClick={() => setTab("orang")}>Pengguna</button></div>
      </Show>
      <Show when={tab() === "toko"} fallback={<Users me={props.me} onChanged={props.onChanged} />}><ShopSettings onChanged={props.onChanged} onLeave={props.onLeave} /></Show>
    </main>
  );
}
