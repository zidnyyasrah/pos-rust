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

export function listenScanner() {
  const GAP = 50; // ms between keys; people are slower than this over 8+ digits
  let code = "";
  let last = 0;
  let field: HTMLInputElement | null = null;
  let before = "";
  const onKey = (e: KeyboardEvent) => {
    const slow = e.timeStamp - last > GAP;
    last = e.timeStamp;
    if (/^\d$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (slow || !code) {
        code = "";
        const el = document.activeElement;
        field = el instanceof HTMLInputElement ? el : null;
        before = field?.value ?? "";
      }
      code += e.key;
      return;
    }
    if (e.key === "Enter" && !slow && code.length >= 8) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (field) {
        // Fields that expect a barcode take it; every other field is put back.
        const wanted = field.dataset.scan !== undefined;
        field.value = wanted ? code : before;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        if (wanted) return void (code = "");
      }
      onScan?.(code, before);
    }
    code = "";
  };
  window.addEventListener("keydown", onKey, true);
  return () => window.removeEventListener("keydown", onKey, true);
}
