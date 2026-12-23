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

export function listenScanner() {
  let run: { digit: string; at: number; field: HTMLInputElement | null; before: string }[] = [];
  const onKey = (e: KeyboardEvent) => {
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
