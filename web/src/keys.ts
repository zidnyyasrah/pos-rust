import { createSignal } from "solid-js";
import { resize, setToast, toast } from "./ui.tsx";

/**
 * The keyboard, for every page at once. A button gets a shortcut by carrying
 * data-k="F3"; the style sheet prints that name on it and the F1 page lists it,
 * so the key, the hint and the help cannot disagree.
 *
 * F2 search, F3 new, F7 print, F9 the big green button, Ctrl+Delete remove.
 */
export const [help, setHelp] = createSignal(false);

const seen = (e: Element) => e.getClientRects().length > 0;
const all = <T extends HTMLElement = HTMLElement>(root: ParentNode, what: string) => [...root.querySelectorAll<T>(what)].filter((e) => seen(e) && !(e as unknown as HTMLButtonElement).disabled);
const dialog = () => [...document.querySelectorAll<HTMLElement>(".modal")].at(-1);
export const scope = (): HTMLElement => dialog() ?? document.querySelector<HTMLElement>(".page") ?? document.body;
const FIELD = 'input:not([type="checkbox"], [type="file"], [type="hidden"]), textarea, select';
const GROUP = ".seg, .chips, .people, .cats, .row, .top nav";
const SEARCH = ".find, .pick input, #count-find";

export function put(e?: HTMLElement | null) {
  if (!e) return;
  e.focus();
  if (e instanceof HTMLInputElement && e.type === "text") e.select();
  e.scrollIntoView({ block: "nearest" });
}
/** The keys that can be pressed right now, with what they do. */
export function shortcuts(): [string, string][] {
  const out = new Map<string, string>();
  for (const e of all(scope(), "[data-k]")) out.set(e.dataset.k!, (e.getAttribute("aria-label") ?? e.innerText).trim());
  return [...out];
}

let row = 0; // where the arrows were in the list, also after the list is loaded again
/** A new page or tab: the keyboard belongs to it, and PageDown scrolls it. */
export function arrive() {
  row = 0;
  requestAnimationFrame(() => {
    const p = document.querySelector<HTMLElement>(".page");
    if (!p || dialog() || (document.activeElement && document.activeElement !== document.body && !document.activeElement.closest(".top, .tabs"))) return;
    p.tabIndex = -1;
    p.focus({ preventScroll: true });
  });
}

/** Next field to fill in, then the button that saves. */
function step(from: HTMLElement, root: HTMLElement, empty = false) {
  const fields = all(root, `${FIELD}, .go`);
  const after = fields.slice(fields.indexOf(from) + 1);
  put(after.find((e) => !empty || !(e as HTMLInputElement).value) ?? (empty ? undefined : fields.at(-1)));
}

let typed = ""; // what the field held before Enter; picking a product empties its box
function onEnter(e: KeyboardEvent, t: HTMLElement) {
  if (!(t instanceof HTMLInputElement) || ["checkbox", "file"].includes(t.type)) return;
  const form = t.closest("form"), notes = t.closest<HTMLElement>(".notes");
  // An empty product box has nothing to add, so it leads on.
  if (e.defaultPrevented && !(t.closest(".pick") && !typed)) return;
  if (notes || form?.matches("[data-steps]")) { e.preventDefault(); return step(t, form!); }
  const list = t.closest<HTMLElement>(".docs");
  if (!form && list) { e.preventDefault(); return step(t, list); }
  // A form that is not complete yet: go to what is missing instead of doing nothing.
  const save = form?.querySelector<HTMLButtonElement>("button.go:not([type=button])");
  if (save?.disabled) { e.preventDefault(); step(t, form!, true); }
}

function upDown(e: KeyboardEvent, t: HTMLElement, d: 1 | -1) {
  if (t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement) return;
  const box = scope(), form = t.closest("form"), field = t instanceof HTMLInputElement;
  const amounts = field && form && (t.closest(".big") || t.id === "reason") ? all(form, ".chips button") : [];
  if (amounts.length) { // through the suggested amounts
    e.preventDefault();
    const at = +(form!.dataset.at ?? (d > 0 ? -1 : amounts.length));
    const next = Math.max(0, Math.min(amounts.length - 1, at + d));
    form!.dataset.at = String(next);
    return amounts[next].click();
  }
  const line = field && !t.closest(".pick") ? t.closest<HTMLElement>(".docs > li") : null;
  if (line) { // the same box one line up or down
    if ((t as HTMLInputElement).type === "date" || (t as HTMLInputElement).type === "checkbox") return;
    e.preventDefault();
    const near = (d > 0 ? line.nextElementSibling : line.previousElementSibling) as HTMLElement | null;
    if (near) { const boxes = all(near, "input"); return put(boxes[all(line, "input").indexOf(t)] ?? boxes[0]); }
    return d < 0 ? put(all(box, SEARCH)[0]) : undefined;
  }
  const pick = t.closest<HTMLElement>(".pick");
  if (field && !pick && !t.matches(SEARCH)) return;
  const rows = all(pick ?? box, pick ? ".menu button" : ".rows button:not(.x)");
  if (!rows.length) {
    if (d > 0 && t.id === "count-find") { e.preventDefault(); put(all(box, ".docs input")[0]); }
    return; // nothing to choose from: the page scrolls
  }
  e.preventDefault();
  const at = rows.indexOf(t);
  if (at < 0 && d < 0) return;
  const next = at < 0 ? (field ? 0 : Math.min(row, rows.length - 1)) : at + d;
  if (next < 0) return put(all(pick ?? box, SEARCH)[0]);
  if (next >= rows.length) {
    const more = pick ? undefined : all(box, ".more")[0];
    if (!more) return;
    more.click();
    return void requestAnimationFrame(() => { row = next; put(all(box, ".rows button:not(.x)")[next]); });
  }
  if (!pick) row = next;
  put(rows[next]);
}

function dropLine(t: HTMLElement): boolean {
  const line = t.closest<HTMLElement>(".doc-line, .pack, .held li"), x = line?.querySelector<HTMLElement>(".x");
  if (!line || !x) return false;
  const box = scope(), at = [...line.parentElement!.children].indexOf(line), list = line.parentElement!;
  x.click();
  requestAnimationFrame(() => {
    const left = list.isConnected ? (list.children[Math.min(at, list.children.length - 1)] as HTMLElement | undefined) : undefined;
    put((left && all(left, "input, button:not(.x)")[0]) ?? all(box, SEARCH)[0] ?? box);
  });
  return true;
}

type Way = { pages: () => { id: string }[]; go: (id: string) => void; account: () => void };
export function listenKeys(way: Way) {
  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const t = e.target as HTMLElement;
    if (e.key === "Enter" && !e.ctrlKey && !e.altKey) return onEnter(e, t);
    if (e.ctrlKey && !e.altKey && /^[-+=0]$/.test(e.key)) { e.preventDefault(); return resize(e.key === "0" ? 0 : e.key === "-" ? -1 : 1); }
    if (e.defaultPrevented) return;
    const name = `${e.ctrlKey ? "Ctrl+" : ""}${e.altKey ? "Alt+" : ""}${e.key}`;
    const did = () => e.preventDefault();

    const act = toast()?.act;
    if (act && (name === "Ctrl+Enter" || (name === "Ctrl+z" && act.name === "Batalkan"))) { did(); setToast(null); return act.run(); }
    const digit = e.altKey && !e.ctrlKey ? /^Digit(\d)$/.exec(e.code)?.[1] : undefined;
    if (digit) {
      did();
      if (dialog()) return;
      if (digit === "0") return way.account();
      const p = way.pages()[+digit - 1];
      return p && way.go(p.id);
    }
    if (name === "Alt+ArrowLeft" || name === "Alt+ArrowRight") {
      did(); // or the browser would go back a page
      const tabs = all(scope(), ".tabs button"), at = tabs.findIndex((b) => b.getAttribute("aria-pressed") === "true");
      if (tabs.length) { tabs[(at + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length].click(); arrive(); }
      return;
    }
    if (e.key === "F1") { did(); if (!document.querySelector(".login")) setHelp((h) => !h); return; }
    if (name === "F2" && !document.querySelector(".sell:not([inert] *)")) {
      did();
      const box = scope();
      return put(all(box, SEARCH)[0] ?? all(box, `${FIELD}, .filters button, .group button`).find((x) => !x.closest(".tabs")));
    }
    if (name === "Ctrl+Delete" && dropLine(t)) return did();
    const mine = all(scope(), `[data-k="${name}"]`)[0];
    if (mine) { did(); if (e.repeat) return; return mine instanceof HTMLSelectElement ? put(mine) : mine.click(); }
    if (name === "F9" && dialog()) {
      const go = dialog()!.querySelector("[data-own]") ? undefined : all(dialog()!, ".go")[0];
      if (go) { did(); if (!e.repeat) go.click(); }
      return;
    }
    if (name === "Escape") {
      const box = t.closest<HTMLInputElement>(".page .find");
      if (box?.value) { box.value = ""; box.dispatchEvent(new InputEvent("input", { bubbles: true })); }
      return;
    }
    if (name === "ArrowDown" || name === "ArrowUp") return upDown(e, t, name === "ArrowDown" ? 1 : -1);
    if ((name === "ArrowLeft" || name === "ArrowRight") && t instanceof HTMLButtonElement) {
      const g = t.closest(GROUP);
      if (!g) return;
      did();
      const b = all(g, "button");
      return put(b[(b.indexOf(t) + (e.key === "ArrowRight" ? 1 : -1) + b.length) % b.length]);
    }
    // Letters typed on a list page go to its search box. Digits may be a scan, so they do not.
    if (/^\p{L}$/u.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey && !dialog() && !t.matches("input, textarea, select")) all(document, ".page .find, .page #count-find, .page .pick input")[0]?.focus();
  };
  const before = (e: KeyboardEvent) => { if (e.key === "Enter") typed = (e.target as HTMLInputElement).value ?? ""; };
  window.addEventListener("keydown", before, true);
  window.addEventListener("keydown", onKey);
  return () => { window.removeEventListener("keydown", before, true); window.removeEventListener("keydown", onKey); };
}
