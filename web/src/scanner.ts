/**
 * USB scanners type like a very fast keyboard and finish with Enter.
 * Spot that burst anywhere on the page, so a scan never lands in a cash field.
 */
export function listenScanner(onScan: (code: string, fieldBefore: string) => void) {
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
        field.value = before;
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
      onScan(code, before);
    }
    code = "";
  };
  window.addEventListener("keydown", onKey, true);
  return () => window.removeEventListener("keydown", onKey, true);
}
