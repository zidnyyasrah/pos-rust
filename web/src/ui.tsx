import { createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { num } from "./pos.ts";

export const digits = (s: string) => +s.replace(/\D/g, "").slice(0, 9);
export const clock = (ms: number) => new Date(ms).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Toast = { text: string; act?: { name: string; run: () => void } };
export const [toast, setToast] = createSignal<Toast | null>(null);
let timer = 0;
export function say(text: string, act?: Toast["act"]) {
  clearTimeout(timer);
  setToast({ text, act });
  timer = window.setTimeout(() => setToast(null), act ? 8000 : Math.max(3500, text.length * 70));
}

const SIZES = [["1", "Normal"], ["1.12", "Besar"], ["1.25", "Sangat besar"]] as const;
const ZOOM = "pos-ukuran";
const [size, setSize] = createSignal<string>((() => { try { const s = localStorage.getItem(ZOOM); return SIZES.some(([z]) => z === s) ? s! : "1"; } catch { return "1"; } })());
const useSize = (z: string) => {
  setSize(z);
  document.documentElement.style.setProperty("--zoom", z);
  try { localStorage.setItem(ZOOM, z); } catch { /* until the next start */ }
};
useSize(size());
/** One step larger or smaller, or back to normal with 0. */
export function resize(by: number) {
  const at = SIZES.findIndex(([z]) => z === size());
  const next = SIZES[by ? Math.max(0, Math.min(SIZES.length - 1, at + by)) : 0];
  useSize(next[0]);
  say(`Ukuran teks: ${next[1]}`);
}
/** How large everything is on this computer's screen. Printing is not affected. */
export const TextSize = () => <div class="seg" role="group" aria-label="Ukuran teks"><For each={SIZES}>{([z, name]) => <button type="button" aria-pressed={size() === z} onClick={() => useSize(z)}>{name}</button>}</For></div>;

/** A button to choose a file, which also takes one dropped on it. */
export function FilePick(props: { id: string; label: string; button: string; accept: string; onFile: (f: File) => void; hint?: string; autofocus?: boolean }) {
  const [name, setName] = createSignal("");
  const [over, setOver] = createSignal(false);
  const take = (f?: File) => {
    if (!f) return;
    const fits = props.accept.split(",").some((a) => (a.endsWith("/*") ? f.type.startsWith(a.slice(0, -1)) : f.name.toLowerCase().endsWith(a)));
    if (!fits) return say(`${f.name} tidak bisa dipakai di sini`);
    setName(f.name);
    props.onFile(f);
  };
  return (
    <div class="field"><span>{props.label}</span>
      <label class="file" classList={{ over: over() }} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer?.files[0]); }}>
        <input id={props.id} class="hide" type="file" accept={props.accept} aria-label={`${props.label}: ${props.button}`} autofocus={props.autofocus} onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ""; take(f); }} />
        <span class="soft">{props.button}</span><span class="grow">{name() || "atau tarik ke sini"}</span>
      </label>
      <Show when={props.hint}><small>{props.hint}</small></Show>
    </div>
  );
}

/** A low buzz, for a cashier who is looking at the goods and not at the screen. */
let sound: AudioContext | undefined;
export function buzz() {
  try {
    sound ??= new AudioContext();
    const o = sound.createOscillator(), g = sound.createGain(), t = sound.currentTime;
    o.type = "square";
    o.frequency.value = 180;
    g.gain.setValueAtTime(0.08, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    o.connect(g).connect(sound.destination);
    o.start(t);
    o.stop(t + 0.3);
  } catch { /* no sound device */ }
}

/** How many dialogs are open; a scan must not reach the cart behind one. */
export const [open, setOpen] = createSignal(0);

const stack: HTMLElement[] = [];
/** With `guard`, a form that was typed in needs closing twice. */
export function Modal(props: { guard?: boolean; title: string; onClose?: () => void; children: JSX.Element; wide?: boolean; under?: boolean }) {
  let box!: HTMLDivElement;
  const back = document.activeElement as HTMLElement | null;
  setOpen((n) => n + 1);
  onMount(() => (box.querySelector<HTMLElement>("[autofocus]") ?? box).focus());
  onCleanup(() => { setOpen((n) => n - 1); if (back?.isConnected) back.focus(); });
  let typed = false, warned = 0;
  const close = () => {
    if (props.guard && typed && Date.now() - warned > 5000) {
      warned = Date.now();
      return say("Belum disimpan. Tutup sekali lagi untuk membuang perubahan.");
    }
    props.onClose?.();
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.stopPropagation(); return close(); }
    if (e.key !== "Tab") return;
    const all = [...box.querySelectorAll<HTMLElement>("button:not(:disabled), input, select, textarea")];
    const edge = e.shiftKey ? all[0] : all.at(-1);
    if (document.activeElement === edge || document.activeElement === box) {
      e.preventDefault();
      (e.shiftKey ? all.at(-1) : all[0])?.focus();
    }
  };
  // A clicked button may be gone afterwards, which drops focus to the page.
  const lost = (e: KeyboardEvent) => {
    if (stack.at(-1) !== box || (document.activeElement ?? document.body) !== document.body || (e.key !== "Escape" && e.key !== "Tab")) return;
    box.focus();
    keys(e);
  };
  onMount(() => { stack.push(box); window.addEventListener("keydown", lost); });
  onCleanup(() => { stack.splice(stack.indexOf(box), 1); window.removeEventListener("keydown", lost); });
  return (
    <div class="veil" classList={{ under: props.under }}>
      <div class="modal" classList={{ wide: props.wide }} role="dialog" aria-modal="true" aria-label={props.title} tabindex="-1" ref={box} onKeyDown={keys} onInput={() => { typed = true; }}>
        <header><h2>{props.title}</h2><Show when={props.onClose}><button type="button" class="x" aria-label="Tutup" onClick={close}>×</button></Show></header>
        {props.children}
      </div>
    </div>
  );
}

/** Whole-number input that shows Indonesian thousands dots. */
export function Num(props: { value: number; onValue: (n: number) => void; id: string; label: string; before?: string; big?: boolean; autofocus?: boolean; placeholder?: string; ref?: (e: HTMLInputElement) => void }) {
  return (
    <label class={props.big ? "big" : "field"}>
      <span>{props.big ? props.before : props.label}</span>
      <input id={props.id} ref={props.ref} aria-label={props.label} autofocus={props.autofocus} inputmode="numeric" autocomplete="off" placeholder={props.placeholder ?? "0"}
        value={props.value ? num(props.value) : ""}
        onInput={(e) => { const n = digits(e.currentTarget.value); props.onValue(n); e.currentTarget.value = n ? num(n) : ""; }} />
    </label>
  );
}

/** "password" is masked by CSS: a real password box makes the browser offer to save the PIN on a shared till. */
export function Text(props: { id: string; label: string; value: string; onValue: (s: string) => void; autofocus?: boolean; list?: string; scan?: boolean; type?: string; hint?: string; placeholder?: string; onEnter?: () => void }) {
  return (
    <label class="field">
      <span>{props.label}</span>
      <input id={props.id} type={props.type === "password" ? "text" : props.type ?? "text"} classList={{ secret: props.type === "password" }} spellcheck={props.type === "password" ? false : undefined} autofocus={props.autofocus} autocomplete="off" list={props.list} placeholder={props.placeholder}
        inputmode={props.type === "password" ? "numeric" : undefined} {...(props.scan ? { "data-scan": "" } : {})}
        value={props.value} onInput={(e) => props.onValue(e.currentTarget.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && props.onEnter) { e.preventDefault(); props.onEnter(); } }} />
      <Show when={props.hint}><small>{props.hint}</small></Show>
    </label>
  );
}

/** Text of a few lines that keeps its line breaks. */
export function Area(props: { id: string; label: string; value: string; onValue: (s: string) => void; placeholder?: string }) {
  return <label class="field"><span>{props.label}</span><textarea id={props.id} rows="3" placeholder={props.placeholder} value={props.value} onInput={(e) => props.onValue(e.currentTarget.value)} /></label>;
}

/** Runs one save at a time and shows the server's message when it fails. */
export function useBusy() {
  const [busy, setBusy] = createSignal(false);
  const run = async (f: () => Promise<void>) => {
    if (busy()) return;
    setBusy(true);
    try { await f(); } catch (e) { say(message(e)); } finally { setBusy(false); }
  };
  return [busy, run] as const;
}
