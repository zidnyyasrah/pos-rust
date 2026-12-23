import { createMemo, createResource, createSignal, For, Show } from "solid-js";
import { unwrap } from "solid-js/store";
import { Portal } from "solid-js/web";
import { api } from "./api.ts";
import { bars } from "./barcode.ts";
import { Pick, useDraft } from "./pick.tsx";
import { dayText, num, rp, type Product } from "./pos.ts";
import { digits, message, say, useBusy } from "./ui.tsx";

export const [goodsTab, setGoodsTab] = createSignal<"daftar" | "paket" | "label">("daftar");
const KEY = "pos-label-v1";
type Draft = { size: string; dates: boolean; lines: { id: number; n: number }[] };
/** Fills the label page, for example after repacking. */
export function queueLabels(lines: Draft["lines"]) {
  try {
    const old = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    localStorage.setItem(KEY, JSON.stringify({ ...old, lines }));
  } catch { /* the page opens empty */ }
  setGoodsTab("label");
}

const SIZES: Record<string, { name: string; page: string; w: number; h: number }> = {
  l40: { name: "Printer label 40 × 30 mm", page: "40mm 30mm", w: 40, h: 30 },
  l50: { name: "Printer label 50 × 30 mm", page: "50mm 30mm", w: 50, h: 30 },
  a4: { name: "Kertas stiker A4, 24 label", page: "A4", w: 70, h: 37 },
  struk: { name: "Printer struk", page: "", w: 50, h: 34 },
};

function Label(props: { p: Product; w: number; h: number; dates: boolean }) {
  const b = () => bars(props.p.barcode);
  return (
    <div class="label" style={{ width: `${props.w}mm`, height: `${props.h}mm` }}>
      <div class="n">{props.p.name}</div>
      <div class="r">{rp(props.p.price)}{props.p.kind === "curah" ? "/kg" : ""}</div>
      <Show when={props.dates && props.p.expires}><div class="d">Baik sebelum {dayText(props.p.expires!)}</div></Show>
      <Show when={b()}>
        {(s) => <><svg viewBox={`0 0 ${s().length} 10`} preserveAspectRatio="none" shape-rendering="crispEdges"><path d={[...s().matchAll(/1+/g)].map((m) => `M${m.index} 0h${m[0].length}v10h-${m[0].length}z`).join("")} /></svg><div class="c">{props.p.barcode}</div></>}
      </Show>
    </div>
  );
}

export function Labels(props: { list: Product[]; onChanged: () => Promise<void> }) {
  const [d, set] = useDraft<Draft>(KEY, () => ({ size: "l40", dates: false, lines: [] }));
  const [busy, run] = useBusy();
  const byId = createMemo(() => new Map(props.list.map((p) => [p.id, p])));
  const lines = createMemo(() => d.lines.filter((l) => byId().has(l.id)));
  const size = () => SIZES[d.size] ?? SIZES.l40;
  const count = () => lines().reduce((s, l) => s + l.n, 0);
  const [old, { refetch }] = createResource(() => api<number[]>("GET", "/labels/old").catch(() => []));
  const stale = createMemo(() => (old.latest ?? []).filter((id) => byId().has(id)));
  const plain = createMemo(() => props.list.filter((p) => !p.barcode));
  const bare = () => lines().filter((l) => !byId().get(l.id)!.barcode);
  const print = () => run(async () => {
    if (d.size !== "struk") {
      window.print();
      // The browser does not tell whether it was printed or cancelled.
      const ids = lines().map((l) => l.id);
      return say("Labelnya sudah keluar?", { name: "Sudah", run: () => void api("POST", "/labels/done", { ids }).then(() => { set("lines", []); void refetch(); }, (e) => say(message(e))) });
    }
    const r = await api<{ virtual: boolean }>("POST", "/labels", { dates: d.dates, lines: lines().map((l) => ({ id: l.id, copies: l.n })) });
    say(r.virtual ? "Printer virtual: tidak ada kertas yang keluar" : "Label dicetak");
    void refetch();
  });
  return (
    <>
      <form class="bare" data-steps onSubmit={(e) => { e.preventDefault(); print(); }}>
        <div class="two">
          <label class="field"><span>Cetak ke</span><select id="l-size" data-k="F6" aria-label="Cetak ke" onChange={(e) => set("size", e.currentTarget.value)}><For each={Object.entries(SIZES)}>{([k, s]) => <option value={k} selected={d.size === k}>{s.name}</option>}</For></select></label>
          <label class="check low-check"><input type="checkbox" checked={d.dates} onChange={(e) => set("dates", e.currentTarget.checked)} />Tulis tanggal kedaluwarsa</label>
        </div>
        <Pick id="label-pick" label="Barang yang diberi label" list={props.list} skip={(p) => d.lines.some((l) => l.id === p.id)} onPick={(p) => { set("lines", d.lines.length, { id: p.id, n: 1 }); queueMicrotask(() => document.querySelector<HTMLInputElement>(".pack:last-child input")?.select()); }} />
        <ul class="docs">
          <For each={lines()}>
            {(l, i) => {
              const p = () => byId().get(l.id)!;
              return <li class="pack"><span class="grow"><b>{p().name}</b><small>{p().barcode ?? "Belum punya barcode"}</small></span>
                <label class="field"><span class="hide">Jumlah label {p().name}</span><input id={`ln-${i()}`} inputmode="numeric" autocomplete="off" value={l.n || ""} onInput={(e) => set("lines", (o) => o === unwrap(l), "n", Math.min(digits(e.currentTarget.value), 500))} /></label><span class="unit">label</span>
                <button type="button" class="x" aria-label={`Hapus ${p().name}`} onClick={() => set("lines", (ls) => ls.filter((x) => x !== unwrap(l)))}>×</button></li>;
            }}
          </For>
        </ul>
        <Show when={!lines().length}><p class="sub">Pilih barang, lalu isi jumlah labelnya.</p>
          <Show when={stale().length}><section class="tint"><h2>{num(stale().length)} harga berubah, labelnya belum dicetak</h2><p>{stale().slice(0, 4).map((id) => byId().get(id)!.name).join(", ")}{stale().length > 4 ? `, dan ${stale().length - 4} lainnya` : ""}</p><button type="button" class="go fit" data-k="F7" onClick={() => set("lines", stale().map((id) => ({ id, n: 1 })))}>Pilih semuanya</button></section></Show>
          <Show when={plain().length}><button type="button" class="soft" data-k="F4" onClick={() => set("lines", plain().map((p) => ({ id: p.id, n: 1 })))}>Pilih {num(plain().length)} barang yang belum punya barcode</button></Show></Show>
        <Show when={bare().length}><div class="row"><p class="grow">{bare().length} barang belum punya barcode.</p><button type="button" class="soft" data-k="F8" disabled={busy()} onClick={() => run(async () => { await api("POST", "/barcodes", { ids: bare().map((l) => l.id) }); await props.onChanged(); say("Barcode dibuat"); })}>Buatkan barcode</button></div></Show>
        <Show when={lines()[0]}>{(l) => <div class="tint preview"><Label p={byId().get(l().id)!} w={size().w} h={size().h} dates={d.dates} /></div>}</Show>
        <Show when={lines().length}><button class="go" data-k="F9" disabled={busy() || !count()}>Cetak {num(count())} label</button></Show>
      </form>
      <Show when={d.size !== "struk"}>
        <Portal>
          <style>{`@page { size: ${size().page}; margin: 0; }`}</style>
          <div class="sheet" classList={{ a4: d.size === "a4" }}><For each={lines()}>{(l) => <For each={Array.from({ length: l.n })}>{() => <Label p={byId().get(l.id)!} w={size().w} h={size().h} dates={d.dates} />}</For>}</For></div>
        </Portal>
      </Show>
    </>
  );
}
