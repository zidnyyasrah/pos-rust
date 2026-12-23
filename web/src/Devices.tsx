import { createResource, createSignal, For, Match, onCleanup, onMount, Show, Switch, type JSX } from "solid-js";
import { api } from "./api.ts";
import { device, lookAtDevices, setDevice, size, type Devices as All, type DeviceState, type Health } from "./device.ts";
import { dayText, num } from "./pos.ts";
import { judge, lastScan, listenRaw, noteScan, type Verdict } from "./scanner.ts";
import { Group, type ShopForm } from "./Settings.tsx";
import { since } from "./Till.tsx";
import { message, Modal, Num, say, Text, useBusy } from "./ui.tsx";

const KINDS: [string, string][] = [["virtual", "Belum ada, tampil di layar saja"], ["windows", "Printer yang terpasang di Windows"], ["lan", "Printer jaringan (LAN)"], ["serial", "Port serial (COM)"], ["file", "Perangkat Linux"]];
const WORDS = { ok: "Baik", warn: "Perhatikan", bad: "Bermasalah", off: "Tidak dipakai" };

function Card(props: { id: string; name: string; h: Health; icon: JSX.Element; children?: JSX.Element }) {
  return (
    <li class="tint device" id={props.id}>
      <span class="sign" classList={{ [props.h.level]: true }}>{props.icon}</span>
      <div class="grow"><p class="l-head"><b>{props.name}</b><span class="pill" classList={{ bad: props.h.level === "bad", soon: props.h.level === "warn", none: props.h.level === "off" }}>{props.h.text === "Memeriksa…" ? "Tunggu" : WORDS[props.h.level]}</span></p>
        <p role="status">{props.h.text}</p><Show when={props.h.hint}><p class="sub">{props.h.hint}</p></Show>
        <div class="row">{props.children}</div></div>
    </li>
  );
}
const Icon = (props: { d: string }) => <svg viewBox="0 0 24 24" aria-hidden="true"><path d={props.d} /></svg>;
const PRINTER = "M7 9V3h10v6M7 17H4v-7h16v7h-3M7 14h10v7H7z", DRAWER = "M4 6h16v5H4zM3 11h18v8H3zM10 15h4", SCANNER = "M3 7V4h4M17 4h4v3M21 17v3h-4M7 20H3v-3M7 8v8M11 8v8M14 8v8M17 8v8", COMPUTER = "M3 4h18v12H3zM9 20h6M12 16v4";

/** Scan anything here: it says what the scanner sent and what is wrong with it. */
function ScannerTest(props: { onClose: () => void }) {
  const [last, setLast] = createSignal<Verdict | null>(null);
  onMount(() => {
    let text = "", times: number[] = [], timer = 0;
    const end = (enter: boolean) => {
      clearTimeout(timer);
      const v = judge(text, times, enter);
      if (v) { setLast(v); if (v.level === "ok") noteScan(); }
      text = ""; times = [];
    };
    onCleanup(listenRaw((e) => {
      if (e.key === "Escape" || (e.key === "Tab" && !text)) return false;
      if (e.key === "Enter" || e.key === "Tab") { if (!text) return false; times.push(e.timeStamp); end(e.key === "Enter"); return true; }
      if (e.key.length !== 1 || e.ctrlKey || e.altKey || e.metaKey) return false;
      clearTimeout(timer);
      text += e.key; times.push(e.timeStamp);
      timer = window.setTimeout(() => end(false), 400);
      return true;
    }));
    onCleanup(() => clearTimeout(timer));
  });
  return (
    <Modal title="Tes scanner" onClose={props.onClose}>
      <div class="pad" id="scan-test">
        <Show when={last()} fallback={<><p>Scan barcode apa saja, misalnya di kemasan tepung.</p><p class="sub">Tidak terjadi apa-apa? Lampu scanner harus menyala. Cabut lalu pasang lagi kabelnya, atau coba port USB lain.</p></>}>
          {(v) => <><p class="verdict" classList={{ [v().level]: true }} role="status">{v().text}</p><p class="code">{v().code}</p><Show when={v().hint}><p>{v().hint}</p></Show><p class="sub">{num(v().code.length)} karakter dalam {num(v().ms)} milidetik. Scan lagi untuk mengulang.</p></>}
        </Show>
      </div>
    </Modal>
  );
}

/** Opens the drawer and, when nothing happens, tries the other pin before giving up. */
function DrawerTest(props: { form: ShopForm; onClose: () => void }) {
  const [step, setStep] = createSignal(0);
  const f = props.form;
  const kick = () => f.test("drawer");
  onMount(kick);
  const failed = () => {
    if (step() === 0) { f.printer({ pin: f.d().shop.printer.pin ? 0 : 1 }); setStep(1); kick(); }
    else { f.printer({ pin: f.d().shop.printer.pin ? 0 : 1 }); void f.run(f.store); setStep(2); }
  };
  return (
    <Modal title="Tes laci uang" onClose={props.onClose}>
      <div class="pad">
        <Show when={step() < 2} fallback={<><p><b>Laci belum bisa dibuka.</b></p><ul class="tips"><li>Kabel laci (seperti kabel telepon) harus masuk ke belakang printer, bukan ke komputer.</li><li>Kunci laci harus di posisi tengah, tidak terkunci.</li><li>Pastikan Tes cetak berhasil, karena laci dibuka lewat printer.</li><li>Kalau tetap tidak bisa, naikkan lama sinyal jadi 200 milidetik.</li></ul><div class="row"><button class="soft" onClick={props.onClose}>Tutup</button><button class="go" disabled={f.busy()} onClick={() => { setStep(0); kick(); }}>Coba dari awal</button></div></>}>
          <p>{step() ? "Dicoba lagi dengan pin yang lain. " : "Perintah buka sudah dikirim. "}<b>Apakah laci terbuka?</b></p>
          <div class="row"><button class="soft" data-k="F4" disabled={f.busy()} onClick={failed}>Tidak</button><button class="go" data-k="F9" disabled={f.busy()} onClick={() => { say(step() ? "Laci berfungsi, pin yang cocok disimpan" : "Laci berfungsi"); props.onClose(); }}>Ya, terbuka</button></div>
        </Show>
      </div>
    </Modal>
  );
}

export function Devices(props: { form: ShopForm }) {
  const f = props.form;
  const p = () => f.d().shop.printer;
  const [all, { refetch }] = createResource(() => api<All>("GET", "/devices").then((x) => (setDevice(x), x)).catch((e) => void say(message(e))));
  const [checking, check] = useBusy();
  const [looking, look] = useBusy();
  const [near, setNear] = createSignal<string[]>();
  const [test, setTest] = createSignal<"scan" | "drawer" | null>(null);
  const checkNow = () => check(async () => { setDevice(await api<DeviceState>("POST", "/devices/check")); await refetch(); });
  onMount(() => {
    checkNow();
    const t = setInterval(() => { if (!f.busy() && !checking()) lookAtDevices(); }, 5000);
    onCleanup(() => clearInterval(t));
  });
  const use = (kind: string, target: string) => f.run(async () => { f.printer({ kind, target }); await f.store(); say(`${target} dipakai untuk struk`); await refetch(); });
  const same = () => f.saved().printer.kind === p().kind && f.saved().printer.target === p().target;
  const printer = (): Health => (!same() ? { level: "warn", text: "Pilihan printer belum disimpan", hint: "Tekan Simpan pengaturan di bawah." } : device()?.printer ?? { level: "off", text: "Memeriksa…", hint: "" });
  const drawer = (): Health =>
    !p().drawer ? { level: "off", text: "Dimatikan", hint: "Nyalakan di bagian Laci uang di bawah." }
    : p().kind === "virtual" ? { level: "off", text: "Butuh printer struk", hint: "Laci dicolok ke printer dan dibuka lewat printer." }
    : printer().level === "bad" ? { level: "bad", text: "Tidak bisa dibuka sekarang", hint: "Laci dibuka lewat printer, dan printernya bermasalah." }
    : { level: "ok", text: "Lewat printer struk", hint: "Laci tidak bisa melaporkan keadaannya. Pakai Tes laci untuk memastikan." };
  const scanner = (): Health => {
    const at = lastScan();
    return at ? { level: "ok", text: `Terakhir scan ${since(at)}`, hint: "" } : { level: "warn", text: "Belum pernah scan di komputer ini", hint: "Scanner bekerja seperti keyboard, jadi baru terlihat setelah dipakai. Coba Tes scanner." };
  };
  const computer = (): Health => {
    const d = device(), pc = all()?.pc;
    const text = d?.disk_free != null ? `Sisa penyimpanan ${size(d.disk_free)}` : "Program berjalan";
    return { level: d?.disk_low ? "bad" : "ok", text, hint: d?.disk_low ? "Hampir penuh. Hapus file yang tidak dipakai, karena penjualan tidak bisa disimpan kalau penuh." : pc ? `Versi ${pc.version}, data toko ${size(pc.size)}, cadangan terakhir ${pc.backup ? dayText(pc.backup) : "belum ada"}` : "" };
  };
  return (
    <>
      <div class="head"><p class="sub grow">{device()?.at && same() ? `Printer diperiksa ${since(device()!.at!)}, diulang otomatis.` : ""}</p><button type="button" class="soft" data-k="F6" disabled={checking()} onClick={checkNow}>{checking() ? "Memeriksa…" : "Cek sekarang"}</button></div>
      <ul class="devices">
        <Card id="dev-printer" name="Printer struk" h={printer()} icon={<Icon d={PRINTER} />}><button type="button" class="soft" data-k="F7" disabled={f.busy() || p().kind === "virtual"} onClick={() => f.test("printer")}>Tes cetak</button></Card>
        <Card id="dev-drawer" name="Laci uang" h={drawer()} icon={<Icon d={DRAWER} />}><button type="button" class="soft" data-k="F8" disabled={f.busy() || !p().drawer || p().kind === "virtual"} onClick={() => setTest("drawer")}>Tes laci</button></Card>
        <Card id="dev-scanner" name="Scanner barcode" h={scanner()} icon={<Icon d={SCANNER} />}><button type="button" class="soft" data-k="F4" onClick={() => setTest("scan")}>Tes scanner</button></Card>
        <Card id="dev-pc" name="Komputer kasir" h={computer()} icon={<Icon d={COMPUTER} />} />
      </ul>
      <Group name="Printer struk">
        <label class="field"><span>Sambungan</span>
          <select id="s-kind" onChange={(e) => f.printer({ kind: e.currentTarget.value, target: "" })}>
            <For each={KINDS.filter(([k]) => (k !== "windows" || f.d().windows) && (k !== "file" || !f.d().windows))}>{([k, n]) => <option value={k} selected={p().kind === k}>{n}</option>}</For>
          </select></label>
        <Switch>
          <Match when={p().kind === "windows"}>
            <ul class="rows even" id="found"><For each={all()?.printers.filter((x) => !x.paperless)} fallback={<li class="sub">Belum ada printer di Windows. Pasang drivernya dulu, lalu tekan Cek sekarang.</li>}>
              {(x) => <li class="flat"><span class="grow"><b>{x.name}</b><small>{x.port}, {x.driver}. {x.health.text}</small></span><Show when={f.saved().printer.target === x.name} fallback={<button type="button" class="soft" disabled={f.busy()} onClick={() => use("windows", x.name)}>Pakai</button>}><span class="pill">Dipakai</span></Show></li>}
            </For></ul>
          </Match>
          <Match when={p().kind === "lan"}>
            <Text id="s-ip" label="Alamat IP printer" value={p().target} onValue={(target) => f.printer({ target })} placeholder="192.168.1.50" />
            <button type="button" class="soft" data-k="F3" disabled={looking()} onClick={() => look(async () => void setNear(await api<string[]>("POST", "/devices/search")))}>{looking() ? "Mencari…" : "Cari di jaringan"}</button>
            <Show when={near()}>{(l) => <ul class="rows even" id="near"><For each={l()} fallback={<li class="sub">Tidak ada yang ditemukan. Printer harus menyala dan tersambung ke jaringan yang sama. Alamatnya biasanya tercetak kalau tombol FEED ditahan saat printer dinyalakan.</li>}>{(ip) => <li class="flat"><span class="grow"><b>{ip}</b><small>Menerima cetakan</small></span><button type="button" class="soft" disabled={f.busy()} onClick={() => use("lan", ip)}>Pakai</button></li>}</For></ul>}</Show>
          </Match>
          <Match when={p().kind === "serial"}>
            <div class="two">
              <label class="field"><span>Port</span><select id="s-target" onChange={(e) => f.printer({ target: e.currentTarget.value })}><option value="">Pilih</option>
                <For each={[...(all()?.ports ?? []), ...(p().target && !all()?.ports.some((x) => x.name === p().target) ? [{ name: p().target, about: "tidak ditemukan" }] : [])]}>{(x) => <option value={x.name} selected={p().target === x.name}>{x.name}{x.about ? ` (${x.about})` : ""}</option>}</For></select></label>
              <label class="field"><span>Kecepatan (baud)</span><select id="s-baud" onChange={(e) => f.printer({ baud: +e.currentTarget.value })}><For each={[9600, 19200, 38400, 115200]}>{(b) => <option selected={p().baud === b}>{b}</option>}</For></select></label>
            </div>
          </Match>
          <Match when={p().kind === "file"}><Text id="s-dev" label="Perangkat" value={p().target} onValue={(target) => f.printer({ target })} placeholder="/dev/usb/lp0" /></Match>
        </Switch>
        <div class="seg">
          <button type="button" aria-pressed={p().paper !== 80} onClick={() => f.printer({ paper: 58 })}>Kertas 58 mm</button>
          <button type="button" aria-pressed={p().paper === 80} onClick={() => f.printer({ paper: 80 })}>Kertas 80 mm</button>
        </div>
        <label class="check"><input type="checkbox" checked={p().cut} onChange={(e) => f.printer({ cut: e.currentTarget.checked })} />Potong kertas otomatis</label>
      </Group>
      <Group name="Laci uang">
        <label class="check"><input id="s-drawer" type="checkbox" checked={p().drawer} onChange={(e) => f.printer({ drawer: e.currentTarget.checked })} />Buka laci saat bayar tunai</label>
        <Show when={p().drawer}>
          <div class="two">
            <label class="field"><span>Pin laci</span><select id="s-pin" onChange={(e) => f.printer({ pin: +e.currentTarget.value })}><option value="0" selected={p().pin === 0}>Pin 2 (umum)</option><option value="1" selected={p().pin === 1}>Pin 5</option></select></label>
            <Num id="s-pulse" label="Lama sinyal (milidetik)" value={p().pulse} onValue={(pulse) => f.printer({ pulse })} />
          </div>
        </Show>
      </Group>
      <Group name="Cetakan terakhir">
        <Show when={all()?.log.length} fallback={<p class="sub">Belum ada yang dikirim ke printer sejak program dibuka.</p>}>
          <ul class="rows even" id="print-log"><For each={all()!.log}>{(l) => <li class="flat"><span class="grow"><b>{l.what}</b><small classList={{ warn: !!l.error }}>{since(l.at)}{l.error ? `, ${l.error}` : ""}</small></span><span class="pill" classList={{ bad: !!l.error }}>{l.error ? "Gagal" : "Terkirim"}</span></li>}</For></ul>
        </Show>
      </Group>
      <Show when={test() === "scan"}><ScannerTest onClose={() => setTest(null)} /></Show>
      <Show when={test() === "drawer"}><DrawerTest form={f} onClose={() => { setTest(null); refetch(); }} /></Show>
    </>
  );
}
