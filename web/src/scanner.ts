import { createSignal } from "solid-js";
import { isEan } from "./barcode.ts";

/**
 * USB scanners type like a very fast keyboard and finish with Enter.
 * Spot that burst anywhere on the page, so a scan never lands in a cash field.
 */
type OnScan = (code: string, fieldBefore: string) => void;
let onScan: OnScan | null = null;
/** The page that wants scans which are not aimed at a barcode field. */
export function takeScans(f: OnScan) {
  onScan = f;
  return () => { if (onScan === f) onScan = null; };
}

const PAUSE = 150; // ms; keys further apart than this are never one scan
const GAP = 50; // ms; scanners are normally faster, people normally slower

/**
 * Where in a run of digits the scan begins, or -1 when it was typed by hand.
 * `times` holds the moment of each digit and, last, of Enter. A gap may be the
 * edge between typing and a scan, or just a busy screen: the barcode's own
 * check digit tells which.
 */
export function scanStart(digits: string, times: number[]): number {
  const edges = times.slice(0, -1).flatMap((t, i) => (i === 0 || t - times[i - 1] > GAP ? [i] : []));
  const end = times[times.length - 1];
  const whole = edges.find((i) => isEan(digits.slice(i)) && end - times[i] <= GAP * (digits.length - i) + PAUSE);
  if (whole !== undefined) return whole;
  const last = edges[edges.length - 1] ?? 0;
  return digits.length - last >= 8 && end - times[times.length - 2] <= GAP ? last : -1;
}

const SEEN = "pos-last-scan";
const [seen, setSeen] = createSignal((() => { try { return +(localStorage.getItem(SEEN) ?? 0); } catch { return 0; } })());
/** When this computer last got a good scan, or 0. */
export const lastScan = seen;
export function noteScan() {
  setSeen(Date.now());
  try { localStorage.setItem(SEEN, String(Date.now())); } catch { /* only for show */ }
}

export type Verdict = { level: "ok" | "warn" | "bad"; code: string; ms: number; text: string; hint: string };
/** What a burst of keys says about the scanner. `times` has one moment for each key, and Enter's when it came. */
export function judge(code: string, times: number[], enter: boolean): Verdict | null {
  if (code.length < 4) return null;
  const ms = Math.round(times[code.length - 1] - times[0]);
  const say = (level: Verdict["level"], text: string, hint = ""): Verdict => ({ level, code, ms, text, hint });
  if (ms / (code.length - 1) > GAP) return say("warn", "Terlalu lambat untuk scanner", "Ini seperti diketik tangan. Kalau memang dari scanner, atur jeda antar karakter jadi 0 di buku panduannya.");
  if (/^[!@#$%^&*()"\/=?_+]{4,}$/.test(code)) return say("bad", "Angka berubah jadi simbol", "Matikan Caps Lock, dan pilih tata letak keyboard English (US) di Windows.");
  if (!enter) return say("bad", "Scanner tidak menekan Enter", "Scan barcode pengaturan bernama Enter, CR, atau Suffix di buku panduan scanner.");
  if (/^(\d{8}|\d{12,13})$/.test(code) && !isEan(code)) return say("warn", "Ada angka yang tidak cocok", "Bisa jadi angkanya hilang atau barcode-nya rusak. Coba barcode lain.");
  return say("ok", "Scanner berfungsi");
}
let raw: ((e: KeyboardEvent) => boolean) | null = null;
/** Hands every key to the scanner test. It returns true for a key it used. */
export function listenRaw(f: (e: KeyboardEvent) => boolean) {
  raw = f;
  return () => { if (raw === f) raw = null; };
}

export function listenScanner() {
  let run: { digit: string; at: number; field: HTMLInputElement | null; before: string }[] = [];
  const onKey = (e: KeyboardEvent) => {
    if (raw) { if (raw(e)) { e.preventDefault(); e.stopImmediatePropagation(); } return; }
    if (run.length && e.timeStamp - run[run.length - 1].at > PAUSE) run = [];
    if (/^\d$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const el = document.activeElement;
      const field = el instanceof HTMLInputElement ? el : null;
      run.push({ digit: e.key, at: e.timeStamp, field, before: field?.value ?? "" });
      return;
    }
    const digits = run.map((r) => r.digit).join("");
    const start = e.key === "Enter" && run.length >= 8 ? scanStart(digits, [...run.map((r) => r.at), e.timeStamp]) : -1;
    const first = run[start];
    run = [];
    if (!first) return;
    const code = digits.slice(start);
    noteScan();
    e.preventDefault();
    e.stopImmediatePropagation();
    if (first.field) {
      // Fields that expect a barcode take it; every other field is put back.
      const wanted = first.field.dataset.scan !== undefined;
      // Some fields act on the last digit already; Enter must not repeat it.
      if (wanted && !first.field.value.includes(code)) return;
      first.field.value = wanted ? code : first.before;
      first.field.dispatchEvent(new Event("input", { bubbles: true }));
      if (wanted) return;
    }
    onScan?.(code, first.before);
  };
  window.addEventListener("keydown", onKey, true);
  return () => window.removeEventListener("keydown", onKey, true);
}
