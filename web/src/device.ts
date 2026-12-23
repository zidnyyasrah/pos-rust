import { createSignal } from "solid-js";
import { loginAsk, quiet } from "./api.ts";

export type Health = { level: "ok" | "warn" | "bad" | "off"; text: string; hint: string };
export type DeviceState = { printer: Health | null; at: number | null; disk_free: number | null; disk_low: boolean; missed: number };
export type Devices = DeviceState & {
  printers: { name: string; port: string; driver: string; paperless: boolean; health: Health }[];
  ports: { name: string; about: string }[];
  log: { at: number; what: string; error: string | null }[];
  pc: { version: string; system: string; folder: string; size: number; backup: string | null };
};

/** What the server's own check saw last. */
export const [device, setDevice] = createSignal<DeviceState | null>(null);
export async function lookAtDevices() {
  if (loginAsk() || document.hidden) return;
  const d = await quiet<DeviceState>("/devices/state");
  if (d) setDevice(d);
}
/** Trouble worth a warning on every page. A printer that merely cannot report is not. */
export function trouble(d: DeviceState | null): Health | null {
  if (!d) return null;
  if (d.printer && (d.printer.level === "bad" || (d.printer.level === "warn" && d.printer.text.startsWith("Kertas")))) return d.printer;
  if (d.disk_low) return { level: "bad", text: "Penyimpanan hampir penuh", hint: "Hapus file yang tidak dipakai di komputer ini. Kalau penuh, penjualan tidak bisa disimpan." };
  return null;
}
export const size = (bytes: number) => (bytes >= 1 << 30 ? `${(bytes / 2 ** 30).toLocaleString("id-ID", { maximumFractionDigits: 1 })} GB` : `${Math.max(1, Math.round(bytes / 2 ** 20)).toLocaleString("id-ID")} MB`);
