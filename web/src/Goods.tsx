import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { api, ApiError, type Bundle } from "./api.ts";
import { Bundles } from "./Bundles.tsx";
import { goodsTab, Labels, setGoodsTab } from "./Labels.tsx";
import { Art } from "./art.tsx";
import { buildIndex, byBarcode, num, parseStock, rp, search, stockText, type Product } from "./pos.ts";
import { takeScans } from "./scanner.ts";
import { Prices, typedPrices } from "./Prices.tsx";
import { buzz, FilePick, message, Modal, Num, open, say, Text, useBusy } from "./ui.tsx";

const BLANK: Product = { id: 0, barcode: null, name: "", cat: "", kind: "pcs", price: 0, cost: 0, unit: "pcs", stock: 0, tiers: [], shape: "", color: "", label: "", alias: "", photo: 0, min_stock: 0, grams: 0, expires: null };

/** Shrinks a photo to 480 px before upload, so the list stays quick. */
async function shrink(file: File): Promise<Blob> {
  const img = await createImageBitmap(file).catch(() => { throw new Error("Foto tidak bisa dibaca"); });
  const k = Math.min(1, 480 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * k);
  c.height = Math.round(img.height * k);
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("Foto tidak bisa dibaca"))), "image/jpeg", 0.85));
}

function Edit(props: { p: Product; cats: string[]; onClose: () => void; onSaved: (next?: Product) => void; onStale: () => void }) {
  const first = props.p;
  const [p, setP] = createSignal<Product>({ ...first, tiers: first.tiers.map((t) => ({ ...t })) });
  const set = (x: Partial<Product>) => setP((o) => ({ ...o, ...x }));
  const loose = () => p().kind === "curah";
  // Loose stock is typed in kilograms with a comma, such as 2,5.
  const [stock, setStock] = createSignal(String(loose() ? first.stock / 1000 : first.stock).replace(".", ","));
  const [least, setLeast] = createSignal(first.min_stock ? String(loose() ? first.min_stock / 1000 : first.min_stock).replace(".", ",") : "");
  const amount = (s: string) => parseStock(p(), s);
  const [photo, setPhoto] = createSignal<File>();
  const look = createMemo(() => { const f = photo(); if (!f) return; const u = URL.createObjectURL(f); onCleanup(() => URL.revokeObjectURL(u)); return u; });
  const [sure, setSure] = createSignal(false);
  const [busy, run] = useBusy();
  const ok = () => p().name.trim() && p().price > 0 && Number.isFinite(amount(stock())) && amount(least()) >= 0;
  const tier = (i: number, x: Partial<Product["tiers"][number]>) => set({ tiers: p().tiers.map((t, j) => (j === i ? { ...t, ...x } : t)) });
  let was = first.id ? first : undefined;
  const save = (more = false) => run(async () => {
    const saved = await api<Product>("PUT", "/products", { ...p(), was, stock: amount(stock()), min_stock: amount(least()), tiers: loose() ? [] : p().tiers.filter((t) => t.min && t.price) })
      .catch((e) => { if (e instanceof ApiError && e.status === 409) props.onStale(); throw e; });
    was = saved; // the photo below may fail, and then this is saved once more
    set({ id: saved.id });
    if (photo()) await api("PUT", `/products/${saved.id}/photo`, await shrink(photo()!));
    say(`${saved.name} disimpan`);
    // The next one is usually from the same shelf.
    props.onSaved(more ? { ...BLANK, cat: saved.cat, kind: saved.kind, unit: saved.unit } : undefined);
  });
  const remove = () => run(async () => { await api("DELETE", `/products/${first.id}`);
    props.onSaved();
    say(`${first.name} dihapus`, { name: "Batalkan", run: () => void api("POST", `/products/${first.id}/back`).then(() => props.onSaved(), (e) => say(message(e))) });
  });
  return (
    <Modal wide guard title={first.id ? "Ubah barang" : "Barang baru"} onClose={props.onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (ok()) save(); }}>
        <Text id="p-name" label="Nama barang" autofocus value={p().name} onValue={(name) => set({ name })} />
        <div class="two">
          <Text id="p-code" label="Barcode" scan value={p().barcode ?? ""} onValue={(barcode) => set({ barcode })} placeholder="Scan di sini, boleh kosong" />
          <Text id="p-cat" label="Kategori" list="cats" value={p().cat} onValue={(cat) => set({ cat })} />
          <datalist id="cats"><For each={props.cats}>{(c) => <option value={c} />}</For></datalist>
        </div>
        <Show when={!first.id}>
          <div class="seg">
            <button type="button" aria-pressed={!loose()} onClick={() => set({ kind: "pcs", unit: "pcs" })}>Per buah</button>
            <button type="button" aria-pressed={loose()} onClick={() => set({ kind: "curah", unit: "kg" })}>Curah, ditimbang</button>
          </div>
        </Show>
        <div class="two">
          <Num id="p-price" label={loose() ? "Harga jual per kg (Rp)" : "Harga jual (Rp)"} value={p().price} onValue={(price) => set({ price })} />
          <Show when={!first.id} fallback={<div class="field"><span>Stok</span><p class="fixed">{stockText(first)}</p><small>Ubah lewat halaman Stok</small></div>}>
            <Text id="p-stock" label={loose() ? "Stok awal (kg)" : "Stok awal"} value={stock()} onValue={setStock} />
          </Show>
          <Text id="p-min" label={loose() ? "Stok minimum (kg)" : "Stok minimum"} value={least()} onValue={setLeast} hint="Kosong: dihitung dari penjualan" />
          <Show when={!loose()}><Text id="p-unit" label="Satuan" value={p().unit} onValue={(unit) => set({ unit })} />
            <Num id="p-grams" label="Isi bersih (gram)" value={p().grams} onValue={(grams) => set({ grams })} /></Show>
        </div>
        <Show when={!loose()}>
          <div class="tiers">
            <For each={p().tiers.map((_, i) => i)}>
              {(i) => (
                <div class="two">
                  <Num id={`t-min${i}`} label="Grosir mulai beli" value={p().tiers[i]?.min ?? 0} onValue={(min) => tier(i, { min })} />
                  <Num id={`t-price${i}`} label="Harga satuannya (Rp)" value={p().tiers[i]?.price ?? 0} onValue={(price) => tier(i, { price })} />
                </div>
              )}
            </For>
            <button type="button" class="link" data-k="F4" onClick={() => { queueMicrotask(() => document.querySelector<HTMLInputElement>(`#t-min${p().tiers.length - 1}`)?.focus()); set({ tiers: [...p().tiers, { min: 0, price: 0 }] }); }}>Tambah harga grosir</button>
          </div>
        </Show>
        <Text id="p-alias" label="Kata lain untuk pencarian" value={p().alias} onValue={(alias) => set({ alias })} placeholder="Misalnya lada untuk merica" />
        <div class="photo">
          <Show when={look()} fallback={<Show when={first.id}><span class="thumb" style={{ "--c": first.color }}><Art p={first} /></span></Show>}>{(u) => <span class="thumb"><img src={u()} alt="" /></span>}</Show>
          <FilePick id="p-photo" label="Foto" button={first.photo ? "Ganti foto" : "Pilih foto"} accept="image/*" onFile={setPhoto} />
        </div>
        <div class="row">
          <Show when={first.id}><button type="button" class="soft bad" data-k="Ctrl+Delete" disabled={busy()} onClick={() => (sure() ? remove() : setSure(true))}>{sure() ? "Yakin hapus?" : "Hapus barang"}</button></Show>
          <Show when={!first.id}><button type="button" class="soft" data-k="F8" disabled={!ok() || busy()} onClick={() => save(true)}>Simpan, tambah lagi</button></Show>
          <button class="go" data-k="F9" disabled={!ok() || busy()}>Simpan</button>
        </div>
      </form>
    </Modal>
  );
}

type Trial = { added: number; updated: number; failed: number; columns: string[]; rows: { row: number; is: "new" | "update" | "error"; name: string; error?: string; price?: number; kind?: string; cat?: string }[] };

function Import(props: { onClose: () => void; onSaved: () => void }) {
  const [file, setFile] = createSignal<File>();
  const [trial, setTrial] = createSignal<Trial>();
  const [busy, run] = useBusy();
  const send = (commit: boolean) => api<Trial>("POST", `/import?name=${encodeURIComponent(file()!.name)}&commit=${commit}`, new Blob([file()!]));
  const pick = (f?: File) => { setTrial(); setFile(f); if (f) run(async () => void setTrial(await send(false))); };
  const save = () => run(async () => { const t = await send(true); say(`${num(t.added)} barang baru, ${num(t.updated)} diperbarui`); props.onSaved(); });
  return (
    <Modal wide title="Impor dari Excel" onClose={props.onClose}>
      <div class="pad">
        <p>Pilih file .xlsx, .xls, atau .csv. Yang wajib hanya kolom <b>Nama</b> dan <b>Harga</b>. Barang yang sudah ada akan diperbarui. <a href="/api/template.csv" download="">Unduh contoh file</a></p>
        <FilePick id="file" label="File barang" button="Pilih file" autofocus accept=".xlsx,.xls,.csv,.ods" onFile={pick} />
        <Show when={trial()}>
          {(t) => (
            <>
              <p><b>{num(t().added)}</b> barang baru, <b>{num(t().updated)}</b> diperbarui, <b>{num(t().failed)}</b> dilewati. Kolom terbaca: {t().columns.join(", ")}.</p>
              <ul class="rows small">
                <For each={t().rows}>
                  {(r) => <li><span>{r.row}</span><span class="grow"><b>{r.name || "(kosong)"}</b><Show when={r.error}><small class="warn">{r.error}</small></Show></span><Show when={r.is !== "error"} fallback={<span class="pill bad">Dilewati</span>}><span class="pill">{r.is === "new" ? "Baru" : "Diperbarui"}</span><strong>{rp(r.price!)}{r.kind === "curah" ? "/kg" : ""}</strong></Show></li>}
                </For>
              </ul>
              <button class="go" data-k="F9" disabled={busy() || !(t().added + t().updated)} onClick={save}>Simpan {num(t().added + t().updated)} barang</button>
            </>
          )}
        </Show>
      </div>
    </Modal>
  );
}

const SHOWN: Record<string, string> = { "@habis": "stok habis", "@polos": "belum punya barcode" };
const TABS = [["daftar", "Daftar barang"], ["paket", "Paket resep"], ["label", "Cetak label"]] as const;

const [newCode, setNewCode] = createSignal("");
/** Opens the goods page with a new product for a barcode that was just scanned. */
export function startGoods(code: string) {
  setNewCode(code);
  setGoodsTab("daftar");
}

export function Goods(props: { onSell?: () => void; bundles: Bundle[]; onChanged: () => Promise<void>; onLeave: () => void }) {
  const [list, setList] = createSignal<Product[]>();
  const [query, setQuery] = createSignal("");
  const [limit, setLimit] = createSignal(100);
  const [edit, setEdit] = createSignal<Product | null>(null);
  const [importing, setImporting] = createSignal(false);
  const [pricing, setPricing] = createSignal(false);
  const load = () => api<Product[]>("GET", "/products").then(setList, (e) => { say(message(e)); props.onLeave(); });
  const [only, setOnly] = createSignal("");
  let fromSale = false;
  onMount(async () => {
    const code = newCode();
    setNewCode("");
    await load();
    if (code) { fromSale = true; setEdit({ ...BLANK, barcode: code }); }
  });
  const index = createMemo(() => buildIndex(list() ?? []));
  const SPECIAL: Record<string, (p: Product) => boolean> = { "@habis": (p) => p.stock <= 0, "@polos": (p) => !p.barcode };
  const hits = createMemo(() => { const f = SPECIAL[only()]; return f ? search(index(), query()).filter(f) : search(index(), query(), only()); });
  const unknown = () => (/^\d{8,}$/.test(query().trim()) ? query().trim() : "");
  const cats = createMemo(() => [...new Set((list() ?? []).map((p) => p.cat))]);
  // A scan anywhere on the list opens that product, or a new one with the barcode filled in.
  createEffect(() => {
    if (goodsTab() !== "daftar" || pricing()) return;
    onCleanup(takeScans((code) => {
      if (open()) { buzz(); return say("Selesaikan dulu jendela ini, lalu scan lagi"); }
      if (list()) setEdit(byBarcode(list()!, code) ?? { ...BLANK, barcode: code });
    }));
  });
  const saved = async (next?: Product) => {
    setEdit(null);
    setImporting(false);
    await load();
    await props.onChanged();
    if (next) return void setEdit(next);
    if (fromSale && props.onSell) say("Barang disimpan, sudah bisa dijual", { name: "Kembali jualan", run: props.onSell });
    fromSale = false;
  };
  return (
    <main class="page">
      <h1>Barang</h1>
      <div class="seg tabs"><For each={TABS}>{([id, name]) => <button aria-pressed={goodsTab() === id} onClick={() => setGoodsTab(id)}>{name}</button>}</For></div>
      <Show when={list() && goodsTab() === "paket"}><Bundles list={list()!} bundles={props.bundles} onChanged={props.onChanged} /></Show>
      <Show when={list() && goodsTab() === "label"}><Labels list={list()!} onChanged={() => saved()} /></Show>
      <Show when={goodsTab() === "daftar"}>
      <div class="head">
        <input id="find" class="find" placeholder="Cari atau scan" aria-label="Cari barang" autocomplete="off" value={query()} onInput={(e) => { setQuery(e.currentTarget.value); setLimit(100); }}
          onKeyDown={(e) => { if (e.key !== "Enter" || !query().trim()) return; e.preventDefault(); if (pricing()) { const b = document.querySelector<HTMLInputElement>(".prices input"); b?.focus(); b?.select(); } else if (hits().length === 1) setEdit(hits()[0]); else if (!hits().length && unknown()) setEdit({ ...BLANK, barcode: unknown() }); }} />
        <select id="only" class="only" data-k="F6" aria-label="Pilih kategori" onChange={(e) => { setOnly(e.currentTarget.value); setLimit(100); }}><option value="" selected={!only()}>Semua kategori</option><For each={cats()}>{(c) => <option>{c}</option>}</For><option value="@habis">Stok habis</option><option value="@polos">Belum punya barcode</option></select>
        <Show when={!pricing()} fallback={<button class="soft" data-k="F8" onClick={() => setPricing(false)}>Selesai ubah harga</button>}>
          <button class="soft" data-k="F8" disabled={!list()?.length} onClick={() => setPricing(true)}>Ubah harga<Show when={typedPrices(list() ?? []).length}>{(n) => <span class="count-in">{n()}</span>}</Show></button>
          <button class="soft" data-k="F4" onClick={() => setImporting(true)}>Impor Excel</button>
          <button class="go" data-k="F3" onClick={() => setEdit({ ...BLANK })}>Barang baru</button>
        </Show>
      </div>
      <Show when={list()}>
        <Show when={hits().length} fallback={<><p class="sub">{list()!.length ? "Barang tidak ditemukan." : "Belum ada barang. Tambah satu per satu atau impor dari Excel."}</p><Show when={unknown()}><button class="go fit" onClick={() => setEdit({ ...BLANK, barcode: unknown() })}>Tambah barang dengan barcode ini</button></Show></>}>
          <Show when={!pricing()} fallback={<Prices list={list()!} hits={hits()} about={[SHOWN[only()] ?? only(), query().trim() && `"${query().trim()}"`].filter(Boolean).join(", ")} onFind={(q) => { setQuery(q); setOnly(""); }} onSaved={() => saved()} onStale={() => void load()} />}>
          <p class="sub">{num(hits().length)} barang</p>
          <ul class="rows">
            <For each={hits().slice(0, limit())}>
              {(p) => (
                <li><button onClick={() => setEdit(p)}>
                  <span class="thumb" style={{ "--c": p.color }}><Art p={p} /></span>
                  <span class="grow"><b>{p.name}</b><small>{p.cat}{p.barcode ? `, ${p.barcode}` : ""}</small></span>
                  <span class="num" classList={{ warn: p.stock <= 0 }}><small>Stok</small>{stockText(p)}</span>
                  <strong>{rp(p.price)}{p.kind === "curah" ? "/kg" : ""}</strong>
                </button></li>
              )}
            </For>
          </ul>
          <Show when={hits().length > limit()}><button class="soft more" onClick={() => setLimit((n) => n + 200)}>Tampilkan lagi</button></Show>
          </Show>
        </Show>
      </Show>
      </Show>
      <Show when={edit()} keyed>{(p) => <Edit p={p} cats={cats()} onClose={() => setEdit(null)} onSaved={saved} onStale={() => { setEdit(null); void load(); }} />}</Show>
      <Show when={importing()}><Import onClose={() => setImporting(false)} onSaved={saved} /></Show>
    </main>
  );
}
