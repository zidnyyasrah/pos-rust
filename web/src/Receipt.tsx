import { createEffect, createResource, createSignal, For, onCleanup, Show } from "solid-js";
import { api, type Design, type Row } from "./api.ts";
import { bars } from "./barcode.ts";
import type { ShopForm } from "./Settings.tsx";
import { Area, message, say, Text } from "./ui.tsx";

type Logo = { w: number; h: number; hex: string };
const [logo, setLogo] = createSignal<Logo | null>();
let asked = false;
function needLogo() {
  if (asked) return;
  asked = true;
  api<Logo | null>("GET", "/logo").then(setLogo, () => { asked = false; });
}

const DOTS = 12; // printer dots in one letter
function Picture(props: { l: Logo }) {
  let c!: HTMLCanvasElement;
  createEffect(() => {
    const { w, h, hex } = props.l;
    c.width = w; c.height = h;
    const g = c.getContext("2d")!, img = g.createImageData(w, h);
    for (let i = 0; i < w * h; i++) if (parseInt(hex[i >> 2], 16) & (8 >> (i & 3))) img.data.set([23, 25, 20, 255], i * 4);
    g.putImageData(img, 0, 0);
  });
  return <canvas ref={c} style={{ width: `${props.l.w / DOTS}ch` }} aria-label="Logo toko" />;
}

/** A receipt as it comes out of the printer. */
export function Paper(props: { rows: Row[] }) {
  const w = () => props.rows.find((r) => /^-{10,}$/.test(r.t))?.t.length ?? 32;
  createEffect(() => { if (props.rows.some((r) => r.logo)) needLogo(); });
  return (
    <div class="roll"><pre class="paper"><For each={props.rows}>
      {(r) => r.logo ? <Show when={logo()}>{(l) => <Picture l={l()} />}</Show>
        : r.code ? <Show when={bars(r.t)}>{(s) => <svg viewBox={`0 0 ${s().length} 10`} preserveAspectRatio="none" shape-rendering="crispEdges" aria-label="Barcode struk"><path d={[...s().matchAll(/1+/g)].map((m) => `M${m.index} 0h${m[0].length}v10h-${m[0].length}z`).join("")} /></svg>}</Show>
        : <span classList={{ "p-bold": r.bold, "p-big": r.big, "p-tall": r.tall }} style={{ width: `${r.big ? w() / 2 : w()}ch` }}>{r.t || " "}</span>}
    </For></pre></div>
  );
}

/** Turns a picture into the black and white dots a receipt printer can make. */
async function dots(file: File, most: number): Promise<Logo> {
  const img = await createImageBitmap(file).catch(() => { throw new Error("Gambar tidak bisa dibaca. Pakai PNG atau JPG."); });
  const k = Math.min(most / img.width, 200 / img.height);
  const iw = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k)), w = Math.ceil(iw / 8) * 8;
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, w, h);
  g.imageSmoothingQuality = "high";
  g.drawImage(img, (w - iw) >> 1, 0, iw, h);
  const d = g.getImageData(0, 0, w, h).data;
  const grey = Float32Array.from({ length: w * h }, (_, i) => d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11);
  // Flat colours become solid black; only photos and shades need the dots.
  const levels = new Array<number>(16).fill(0);
  grey.forEach((v) => levels[Math.min(15, v >> 4)]++);
  if ([...levels].sort((a, b) => b - a).slice(0, 4).reduce((a, b) => a + b, 0) > grey.length * 0.85) grey.forEach((v, i) => { grey[i] = v < 200 ? 0 : 255; });
  const bits = new Uint8Array((w / 8) * h);
  // Each dot passes its rounding error on, so photos and light colours keep their shape.
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, dark = grey[i] < 128, off = grey[i] - (dark ? 0 : 255);
    if (dark) bits[i >> 3] |= 128 >> (i & 7);
    if (x + 1 < w) grey[i + 1] += (off * 7) / 16;
    if (y + 1 < h) { if (x) grey[i + w - 1] += (off * 3) / 16; grey[i + w] += (off * 5) / 16; if (x + 1 < w) grey[i + w + 1] += off / 16; }
  }
  return { w, h, hex: Array.from(bits, (b) => b.toString(16).padStart(2, "0")).join("") };
}

const CHOICES: [keyof Design, string, string][] = [
  ["auto", "Cetak otomatis setelah bayar", "Kalau mati, tekan F7 saat pembeli minta struk"],
  ["big_name", "Nama toko besar", "Nama yang panjang otomatis dicetak kecil"],
  ["compact", "Hemat kertas", "Tiap barang satu baris kalau muat"],
  ["cashier", "Nama kasir", ""],
  ["saved", "Tulisan Anda hemat", "Muncul kalau ada diskon"],
  ["code", "Barcode struk", "Scan struk di Riwayat untuk membuka transaksinya"],
];

export function ReceiptDesign(props: { form: ShopForm }) {
  const f = () => props.form;
  const s = () => f().d().shop;
  const design = (x: Partial<Design>) => f().shop({ receipt: { ...s().receipt, ...x } });
  // The server draws the example with the same code that prints. Wait for a pause in typing.
  const [asking, setAsking] = createSignal(JSON.stringify(s()));
  createEffect(() => { const now = JSON.stringify(s()); const t = setTimeout(() => setAsking(now), 150); onCleanup(() => clearTimeout(t)); });
  const [rows] = createResource(asking, (body) => api<Row[]>("POST", "/receipt/preview", JSON.parse(body)).catch((e) => { say(message(e)); return []; }));
  const [file, setFile] = createSignal<File>();
  const [most, setMost] = createSignal(240);
  needLogo();
  const put = (from: File, width: number) => f().run(async () => {
    const l = await dots(from, width);
    await api("PUT", "/logo", l);
    setFile(from); setMost(width); setLogo(l);
    design({ logo: true });
  });
  return (
    <div class="design">
      <div class="fields">
        <h2>Isi struk</h2>
        <Text id="s-name" label="Nama toko" value={s().name} onValue={(name) => f().shop({ name })} />
        <Area id="s-addr" label="Alamat dan kontak" value={s().address} onValue={(address) => f().shop({ address })} placeholder={"Jl. Pasar Lama 5\nWA 0812-3456-7890"} />
        <Area id="s-foot" label="Pesan penutup" value={s().footer} onValue={(footer) => f().shop({ footer })} placeholder={"Terima kasih\nBarang bisa ditukar dalam 2 hari"} />
        <h2>Logo</h2>
        <label class="field"><span class="hide">Gambar logo</span><input id="s-logo" type="file" accept="image/*" onChange={(e) => { const x = e.currentTarget.files?.[0]; if (x) put(x, most()); }} /><small>Dicetak hitam putih. Gambar sederhana dengan garis tebal paling jelas.</small></label>
        <Show when={file()}>{(x) => <div class="seg"><For each={[[160, "Kecil"], [240, "Sedang"], [320, "Besar"]] as const}>{([n, name]) => <button type="button" aria-pressed={most() === n} onClick={() => put(x(), n)}>{name}</button>}</For></div>}</Show>
        <Show when={logo()}>
          <label class="check"><input type="checkbox" checked={s().receipt.logo} onChange={(e) => design({ logo: e.currentTarget.checked })} />Cetak logo</label>
          <button type="button" class="link start" onClick={() => f().run(async () => { await api("DELETE", "/logo"); setLogo(null); setFile(undefined); })}>Hapus logo</button>
        </Show>
        <h2>Tampilan</h2>
        <For each={CHOICES}>{([k, name, about]) => <label class="check"><input id={`d-${k}`} type="checkbox" checked={s().receipt[k]} onChange={(e) => design({ [k]: e.currentTarget.checked })} /><span>{name}<Show when={about}><small>{about}</small></Show></span></label>}</For>
      </div>
      <div class="show">
        <div class="l-head"><p>Contoh, kertas {s().printer.paper === 80 ? 80 : 58} mm</p><button type="button" class="soft" data-k="F7" disabled={f().busy()} onClick={() => f().test("receipt")}>Cetak contoh</button></div>
        <Show when={rows.latest}>{(r) => <Paper rows={r()} />}</Show>
      </div>
    </div>
  );
}
