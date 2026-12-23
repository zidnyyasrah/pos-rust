import { createSignal, For, onMount, Show } from "solid-js";
import { api, type Bundle } from "./api.ts";
import { Art } from "./art.tsx";
import { setGoodsTab } from "./Labels.tsx";
import { Pick } from "./pick.tsx";
import { parseAmount, weight, type Product } from "./pos.ts";
import { Modal, say, Text, useBusy } from "./ui.tsx";

const [draft, setDraft] = createSignal<number[]>([]);
/** Opens the bundle page with a new bundle holding these goods. */
export function startBundle(ids: number[]) {
  setDraft(ids);
  setGoodsTab("paket");
}

export function Bundles(props: { list: Product[]; bundles: Bundle[]; onChanged: () => Promise<void> }) {
  const [edit, setEdit] = createSignal<Bundle | null>(null);
  const byId = () => new Map(props.list.map((p) => [p.id, p]));
  onMount(() => {
    if (draft().length) setEdit({ id: 0, name: "", lines: draft().map((id) => ({ id, qty: byId().get(id)?.kind === "curah" ? 100 : 1 })) });
    setDraft([]);
  });
  const text = (b: Bundle) => b.lines.flatMap((l) => { const p = byId().get(l.id); return p ? [`${p.name} ${p.kind === "curah" ? weight(l.qty) : `${l.qty} ${p.unit}`}`] : []; }).join(", ");
  const done = async () => { setEdit(null); await props.onChanged(); };
  return (
    <>
      <div class="head"><p class="sub grow">Sekali pilih, semua bahan masuk keranjang. Harganya mengikuti harga tiap bahan.</p><button class="go" data-k="F3" onClick={() => setEdit({ id: 0, name: "", lines: [] })}>Paket baru</button></div>
      <ul class="rows"><For each={props.bundles} fallback={<li class="sub">Belum ada paket. Contohnya "Bolu pandan, 2 loyang".</li>}>{(b) => <li><button onClick={() => setEdit(b)}><span class="grow"><b>{b.name}</b><small>{text(b)}</small></span><span class="pill">{b.lines.length} bahan</span></button></li>}</For></ul>
      <Show when={edit()} keyed>{(b) => <Edit b={b} list={props.list} onClose={() => setEdit(null)} onDone={done} />}</Show>
    </>
  );
}

function Edit(props: { b: Bundle; list: Product[]; onClose: () => void; onDone: () => Promise<void> }) {
  const byId = new Map(props.list.map((p) => [p.id, p]));
  const [name, setName] = createSignal(props.b.name);
  const [lines, setLines] = createSignal(props.b.lines.filter((l) => byId.has(l.id)).map((l) => ({ id: l.id, n: String(l.qty) })));
  const [sure, setSure] = createSignal(false);
  const [busy, run] = useBusy();
  const whole = (n: string) => Number.isInteger(parseAmount(n)) && parseAmount(n) >= 1;
  const wrong = () => lines().find((l) => l.n.trim() && !whole(l.n));
  const ok = () => name().trim() && lines().length && lines().every((l) => whole(l.n));
  const save = () => run(async () => { await api("PUT", "/bundles", { id: props.b.id, name: name(), lines: lines().map((l) => ({ id: l.id, qty: parseAmount(l.n) })) }); say("Paket disimpan"); await props.onDone(); });
  return (
    <Modal wide guard title={props.b.id ? "Ubah paket" : "Paket baru"} onClose={props.onClose}>
      <form data-steps onSubmit={(e) => { e.preventDefault(); if (ok()) save(); }}>
        <Text id="k-name" label="Nama paket" autofocus value={name()} onValue={setName} placeholder="Bolu pandan, 2 loyang" />
        <ul class="docs">
          <For each={lines().map((l) => l.id)}>
            {(id, i) => {
              const p = byId.get(id)!;
              return <li class="pack"><span class="thumb" style={{ "--c": p.color }}><Art p={p} /></span><b class="grow">{p.name}</b>
                <label class="field"><span class="hide">Jumlah {p.name}</span><input id={`bn-${i()}`} inputmode="numeric" autocomplete="off" value={lines().find((l) => l.id === id)?.n ?? ""} onInput={(e) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, n: e.currentTarget.value } : l)))} /></label>
                <span class="unit">{p.kind === "curah" ? "gram" : p.unit}</span>
                <button type="button" class="x" aria-label={`Hapus ${p.name}`} onClick={() => setLines((ls) => ls.filter((l) => l.id !== id))}>×</button></li>;
            }}
          </For>
        </ul>
        <Pick id="bundle-pick" label="Tambah bahan" list={props.list} skip={(p) => lines().some((l) => l.id === p.id)} onPick={(p) => { setLines((ls) => [...ls, { id: p.id, n: p.kind === "curah" ? "100" : "1" }]); queueMicrotask(() => document.querySelector<HTMLInputElement>(`#bn-${lines().length - 1}`)?.select()); }} />
        <Show when={wrong()}>{(l) => <p class="warn">Jumlah {byId.get(l().id)!.name} harus angka bulat, paling sedikit 1.</p>}</Show>
        <div class="row">
          <Show when={props.b.id}><button type="button" class="soft bad" data-k="F8" disabled={busy()} onClick={() => (sure() ? run(async () => { await api("DELETE", `/bundles/${props.b.id}`); await props.onDone(); }) : setSure(true))}>{sure() ? "Yakin hapus?" : "Hapus paket"}</button></Show>
          <button class="go" data-k="F9" disabled={!ok() || busy()}>Simpan</button>
        </div>
      </form>
    </Modal>
  );
}
