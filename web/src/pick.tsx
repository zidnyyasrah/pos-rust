import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { Art } from "./art.tsx";
import { buildIndex, search, stockText, type Product } from "./pos.ts";
import { takeScans } from "./scanner.ts";
import { buzz, open, say, Text } from "./ui.tsx";

/** Keeps a half-filled form through a reload or a visit to another page. */
export function useDraft<T extends object>(key: string, blank: () => T) {
  let first = blank();
  try { first = { ...first, ...JSON.parse(localStorage.getItem(key)!) }; } catch { /* nothing saved */ }
  const [d, set] = createStore<T>(first);
  createEffect(() => { try { localStorage.setItem(key, JSON.stringify(d)); } catch { /* storage may be off */ } });
  return [d, set, () => set(reconcile(blank()))] as const;
}

/** Search box that adds a product by name or by scan. */
export function Pick(props: { id: string; label: string; list: Product[]; skip?: (p: Product) => boolean; onPick: (p: Product) => void }) {
  const [q, setQ] = createSignal("");
  const usable = createMemo(() => props.list.filter((p) => !props.skip?.(p)));
  const index = createMemo(() => buildIndex(usable()));
  const hits = createMemo(() => (q().trim() ? search(index(), q()).slice(0, 7) : []));
  // A scan counts wherever the cursor is, for one delivery after another.
  const level = open(); // a dialog opened later covers this box
  onMount(() => onCleanup(takeScans((code) => {
    if (open() > level) return buzz();
    const p = props.list.find((x) => x.barcode === code);
    if (p && !props.skip?.(p)) return pick(p);
    buzz();
    say(p ? `${p.name} tidak bisa ditambahkan, atau sudah ada di daftar` : `Barcode ${code} belum terdaftar`);
  })));
  const pick = (p?: Product) => { if (p) { setQ(""); props.onPick(p); } };
  const type = (v: string) => {
    setQ(v);
    const code = v.trim();
    if (code.length >= 8) pick(usable().find((p) => p.barcode === code)); // a scan needs no Enter
  };
  return (
    <div class="pick">
      <Text id={props.id} label={props.label} scan value={q()} onValue={type} placeholder="Ketik nama atau scan" onEnter={() => pick(hits()[0])} />
      <Show when={q().trim()}>
        <ul class="rows menu">
          <For each={hits()} fallback={<li class="sub">Tidak ditemukan. Barang baru ditambahkan di halaman Barang.</li>}>
            {(p) => <li><button type="button" onClick={() => pick(p)}><span class="thumb" style={{ "--c": p.color }}><Art p={p} /></span><span class="grow"><b>{p.name}</b><small>Stok {stockText(p)}</small></span></button></li>}
          </For>
        </ul>
      </Show>
    </div>
  );
}
