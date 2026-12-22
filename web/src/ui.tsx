import { createSignal, onCleanup, onMount, Show, type JSX } from "solid-js";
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
  timer = window.setTimeout(() => setToast(null), act ? 8000 : 3500);
}

/** How many dialogs are open; a scan must not reach the cart behind one. */
export const [open, setOpen] = createSignal(0);

export function Modal(props: { title: string; onClose?: () => void; children: JSX.Element; wide?: boolean; under?: boolean }) {
  let box!: HTMLDivElement;
  const back = document.activeElement as HTMLElement | null;
  setOpen((n) => n + 1);
  onMount(() => (box.querySelector<HTMLElement>("[autofocus]") ?? box).focus());
  onCleanup(() => { setOpen((n) => n - 1); if (back?.isConnected) back.focus(); });
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.stopPropagation(); return props.onClose?.(); }
    if (e.key !== "Tab") return;
    const all = [...box.querySelectorAll<HTMLElement>("button:not(:disabled), input, select, textarea")];
    const edge = e.shiftKey ? all[0] : all.at(-1);
    if (document.activeElement === edge || document.activeElement === box) {
      e.preventDefault();
      (e.shiftKey ? all.at(-1) : all[0])?.focus();
    }
  };
  return (
    <div class="veil" classList={{ under: props.under }}>
      <div class="modal" classList={{ wide: props.wide }} role="dialog" aria-modal="true" aria-label={props.title} tabindex="-1" ref={box} onKeyDown={keys}>
        <header><h2>{props.title}</h2><Show when={props.onClose}><button type="button" class="x" aria-label="Tutup" onClick={() => props.onClose!()}>×</button></Show></header>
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
