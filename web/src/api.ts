import { createSignal } from "solid-js";
import type { Line, Method, Product } from "./pos.ts";

export type Shift = {
  id: number; cashier: string; opened_at: number; opening: number; closed_at: number | null; counted: number | null;
  cash: number; qris: number; transfer: number; count: number; expected: number;
  moves: { at: number; amount: number; note: string }[];
};
export type Sale = {
  id: number; no: string; at: number; method: Method; total: number; paid: number; voided_at: number | null;
  void_reason: string | null; cashier: string; items: string; receipt?: string;
};
export type Boot = { setup: boolean; register: number; shift: Shift | null; products: Product[]; shop: { name: string; virtual: boolean } };
export type Printer = { kind: string; target: string; baud: number; paper: number; cut: boolean; drawer: boolean; pin: number; pulse: number };
export type Settings = {
  shop: { name: string; address: string; footer: string; backup_dir: string; printer: Printer };
  samples: number; printers: string[]; ports: string[]; backup: string | null; folder: string; windows: boolean; autostart: boolean;
};
export type SaleIn = { key: string; lines: Pick<Line, "id" | "qty" | "total">[]; total: number; method: Method; paid: number };

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export const PREVIEW = import.meta.env.MODE === "preview";

let token = "";
/** Set while the owner's PIN is being asked for. */
export const [pinAsk, setPinAsk] = createSignal<((ok: boolean) => void) | null>(null);

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const raw = body instanceof Blob;
  try {
    return await fetch("/api" + path, {
      method,
      headers: { "x-owner": token, ...(body === undefined || raw ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Program kasir tidak menjawab. Pastikan masih berjalan, lalu coba lagi.");
  }
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (PREVIEW) return (await import("./demo.ts")).demo(method, path, body) as T;
  let r = await send(method, path, body);
  if (r.status === 401) {
    if (!(await new Promise<boolean>((done) => setPinAsk(() => done)))) throw new ApiError(401, "Perlu PIN pemilik");
    r = await send(method, path, body);
  }
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(r.status, data?.error ?? `Gagal (${r.status})`);
  return data as T;
}
export async function unlock(pin: string) {
  token = (await api<{ token: string }>("POST", "/unlock", { pin })).token;
}
export async function setupShop(s: { name: string; pin: string; samples: boolean }) {
  token = (await api<{ token: string }>("POST", "/setup", s)).token;
}
export const lock = () => { token = ""; };

export const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
