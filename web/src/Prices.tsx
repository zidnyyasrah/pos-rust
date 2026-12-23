import { createMemo, createRoot, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { api, ApiError } from "./api.ts";
import { Art } from "./art.tsx";
import { queueLabels } from "./Labels.tsx";
import { useDraft } from "./pick.tsx";
import { byBarcode, num, raise, rp, type Product } from "./pos.ts";
import { takeScans } from "./scanner.ts";
import { buzz, digits, Modal, Num, open, say, useBusy } from "./ui.tsx";

type Typed = { price: number; tiers: number[] };
/** Prices that were typed but not saved survive a visit to another page. */
const [draft, set, clear] = createRoot(() => useDraft("pos-harga-v1", () => ({ n: {} as Record<string, Typed> })));
const of = (p: Product): Typed => { const d = draft.n[p.id]; return d && d.tiers.length === p.tiers.length ? d : { price: p.price, tiers: p.tiers.map((t) => t.price) }; };
const moved = (p: Product) => { const d = of(p); return d.price !== p.price || p.tiers.some((t, i) => t.price !== d.tiers[i]); };
export const typedPrices = (list: Product[]) => list.filter((p) => draft.n[p.id] && moved(p));

/** The product list with its prices open for typing. */
export function Prices(props: { list: Product[]; hits: Product[]; about: string; onFind: (q: string) => void; onSaved: () => Promise<void>; onStale: () => void }) {
  const [limit, setLimit] = createSignal(100);
  const [many, setMany] = createSignal(false);
  const [busy, run] = useBusy();
  const changed = createMemo(() => typedPrices(props.list));
  const empty = () => changed().find((p) => { const d = of(p); return !d.price || d.tiers.some((n) => !n); });
  const type = (p: Product, x: Partial<Typed>) => set("n", String(p.id), { ...of(p), ...x });
  const save = () => run(async () => {
    const list = changed();
    await api("POST", "/prices", list.map((p) => ({ id: p.id, was: p.price, was_tiers: p.tiers, price: of(p).price, tiers: p.tiers.map((t, i) => ({ min: t.min, price: of(p).tiers[i] })) })))
      .catch((e) => { if (e instanceof ApiError && e.status === 409) props.onStale(); throw e; });
    clear();
    await props.onSaved();
    say(`${num(list.length)} harga disimpan`, { name: "Cetak labelnya", run: () => queueLabels(list.map((p) => ({ id: p.id, n: 1 }))) });
  });
  onMount(() => onCleanup(takeScans((code) => {
    const p = open() ? undefined : byBarcode(props.list, code);
    if (!p) { buzz(); return say(open() ? "Selesaikan dulu jendela ini, lalu scan lagi" : `Barcode ${code} belum terdaftar`); }
    props.onFind(code);
    queueMicrotask(() => { const e = document.querySelector<HTMLInputElement>(`#h-${p.id}`); e?.focus(); e?.select(); });
  })));
  const Box = (b: { id: string; label: string; value: number; onValue: (n: number) => void }) => (
    <input id={b.id} inputmode="numeric" autocomplete="off" aria-label={b.label} placeholder="Harga" value={b.value ? num(b.value) : ""} onInput={(e) => { const n = digits(e.currentTarget.value); b.onValue(n); e.currentTarget.value = n ? num(n) : ""; }} />
  );
  return (
    <>
      <div class="head"><p class="sub grow">{num(props.hits.length)} barang. Ketik harga baru, lalu Enter ke barang berikutnya.</p><button class="soft" data-k="F4" disabled={!props.hits.length} onClick={() => setMany(true)}>Ubah sekaligus</button></div>
      <ul class="docs prices">
        <For each={props.hits.slice(0, limit())}>
          {(p) => (
            <li class="pack" classList={{ moved: moved(p) }}>
              <span class="thumb" style={{ "--c": p.color }}><Art p={p} /></span>
              <span class="grow"><b>{p.name}</b><small>{moved(p) ? `Tadinya ${rp(p.price)}${p.tiers.map((t) => `, mulai ${t.min} ${rp(t.price)}`).join("")}` : p.cat}</small></span>
              <Show when={of(p).tiers.some((n, i) => n > (i ? of(p).tiers[i - 1] : of(p).price))}><span class="pill bad">Grosir lebih mahal</span></Show>
              <label class="field"><Box id={`h-${p.id}`} label={`Harga ${p.name}`} value={of(p).price} onValue={(price) => type(p, { price })} /></label>
              <span class="whole"><For each={p.tiers}>{(t, i) => <label class="field"><small>Mulai {t.min}</small><Box id={`h-${p.id}-${i()}`} label={`Harga ${p.name} mulai ${t.min}`} value={of(p).tiers[i()]} onValue={(n) => type(p, { tiers: of(p).tiers.map((v, j) => (j === i() ? n : v)) })} /></label>}</For>
                <Show when={p.kind === "curah"}><span class="unit">per kg</span></Show></span>
            </li>
          )}
        </For>
      </ul>
      <Show when={props.hits.length > limit()}><button class="soft more" onClick={() => setLimit((n) => n + 200)}>Tampilkan lagi</button></Show>
      <Show when={changed().length}>
        <div class="savebar"><p><Show when={!empty()} fallback={<b>Harga {empty()!.name} masih kosong</b>}><b>{num(changed().length)} harga berubah</b></Show></p><div class="row"><button class="link" data-k="F7" onClick={clear}>Kembalikan semua</button><button class="go" data-k="F9" disabled={busy() || !!empty()} onClick={save}>Simpan harga</button></div></div>
      </Show>
      <Show when={many()}><Many list={props.hits} about={props.about} onClose={() => setMany(false)} onPick={(f) => { set("n", Object.fromEntries([...Object.entries(draft.n), ...props.hits.map((p) => [p.id, { price: f(p.price), tiers: p.tiers.map((t) => f(t.price)) }])])); setMany(false); }} /></Show>
    </>
  );
}

/** One rule for every product in the list. It only fills in the new prices; saving comes after looking at them. */
function Many(props: { list: Product[]; about: string; onClose: () => void; onPick: (f: (price: number) => number) => void }) {
  const [up, setUp] = createSignal(true);
  const [pct, setPct] = createSignal(true);
  const [n, setN] = createSignal(0);
  const [step, setStep] = createSignal(100);
  let input!: HTMLInputElement;
  const f = (price: number) => raise(price, (up() ? 1 : -1) * n(), pct(), step());
  const low = () => props.list.find((p) => [p.price, ...p.tiers.map((t) => t.price)].some((x) => f(x) <= 0));
  const ok = () => n() > 0 && !low();
  const show = () => props.list.slice(0, 3);
  return (
    <Modal title="Ubah harga sekaligus" onClose={props.onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (ok()) props.onPick(f); }}>
        <p>Untuk <b>{num(props.list.length)} barang</b> yang tampil{props.about ? `: ${props.about}` : ""}. Harga grosir ikut berubah.</p>
        <div class="seg"><For each={[[true, "Naik"], [false, "Turun"]] as const}>{([v, name]) => <button type="button" data-k={up() !== v ? "F7" : undefined} aria-pressed={up() === v} onClick={() => { setUp(v); input.focus(); }}>{name}</button>}</For></div>
        <div class="seg"><For each={[[true, "Persen"], [false, "Rupiah"]] as const}>{([v, name]) => <button type="button" data-k={pct() !== v ? "F8" : undefined} aria-pressed={pct() === v} onClick={() => { setPct(v); setN(0); input.focus(); }}>{name}</button>}</For></div>
        <Num big id="many" ref={(e) => (input = e)} autofocus before={pct() ? "%" : "Rp"} label={up() ? "Naik berapa" : "Turun berapa"} value={n()} onValue={setN} />
        <label class="field"><span>Bulatkan ke atas</span><select id="many-step" data-k="F6" aria-label="Bulatkan ke atas" onChange={(e) => setStep(+e.currentTarget.value)}><For each={[100, 500, 1000]}>{(s) => <option value={s} selected={step() === s}>Kelipatan {rp(s)}</option>}</For></select></label>
        <Show when={n()}><dl class="tint sample"><For each={show()}>{(p) => <><dt>{p.name}</dt><dd>{rp(p.price)} → {rp(f(p.price))}</dd></>}</For></dl></Show>
        <Show when={n() && low()}><p class="warn">Harga {low()!.name} jadi nol atau kurang.</p></Show>
        <button class="go" data-k="F9" disabled={!ok()}>Isi harga baru</button>
        <p class="sub">Belum disimpan. Cek dulu di daftar, lalu Simpan harga.</p>
      </form>
    </Modal>
  );
}
