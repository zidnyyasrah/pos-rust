import { createSignal } from "solid-js";
import type { Line, Method, Product } from "./pos.ts";

export type Shift = {
  id: number; cashier: string; opened_at: number; opening: number; closed_at: number | null; counted: number | null;
  cash: number; qris: number; transfer: number; count: number; expected: number;
  moves: { at: number; amount: number; note: string }[]; backup_failed?: boolean;
};
export type Sale = {
  id: number; no: string; at: number; method: Method; total: number; paid: number; voided_at: number | null;
  void_reason: string | null; void_by: string | null; discount: number; cashier: string; items: string; receipt?: Row[];
  lines?: { id: number; qty: number; kind: "pcs" | "curah"; total: number; disc: number }[];
};
/** One line of a receipt; see receipt.rs. */
export type Row = { t: string; bold?: boolean; big?: boolean; tall?: boolean; code?: boolean; logo?: boolean };
export type Design = { auto: boolean; logo: boolean; big_name: boolean; compact: boolean; cashier: boolean; saved: boolean; code: boolean };
export type Perm = "sell" | "void" | "discount" | "goods" | "stock" | "report" | "settings";
export type Role = "admin" | "supervisor" | "kasir" | "gudang";
export type User = { id: number; name: string; role: Role; perms: Perm[] };
export type Bundle = { id: number; name: string; lines: { id: number; qty: number }[] };
export type Boot = {
  setup: boolean; backup_error: string | null; online_error?: string | null; clock_ahead?: number | null; register: number; me: User | null; users: Pick<User, "id" | "name" | "role">[]; approvers: { void: number[]; discount: number[] };
  shift: Shift | null; products: Product[]; bundles: Bundle[]; popular: number[]; shop: { name: string; virtual: boolean; free_discount: number; auto_print?: boolean };
  /** Only on the server that shows reports online: when the shop last reported in. */
  online?: { at: number | null; now: number; rev: string };
};
export type Printer = { kind: string; target: string; baud: number; paper: number; cut: boolean; drawer: boolean; pin: number; pulse: number };
export type Settings = {
  shop: { name: string; address: string; footer: string; backup_dir: string; expiry_days: number; free_discount: number; printer: Printer; receipt: Design };
  samples: number; backup: string | null; backup_error: string | null; folder: string; shortcut: boolean; windows: boolean; autostart: boolean;
};
export type Copy = { name: string; second: boolean; shop: string; sales: number; last_sale: number | null };
export type SaleIn = { key: string; lines: (Pick<Line, "id" | "qty" | "total"> & { disc: number })[]; discount: number; total: number; method: Method; paid: number };

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const store = {
  get: () => { try { return sessionStorage.getItem("pos-session") ?? ""; } catch { return ""; } },
  set: (t: string) => { try { sessionStorage.setItem("pos-session", t); } catch { /* stays in memory */ } },
};
let token = store.get();
/** One-time approval by someone else, sent along until it is used. */
let pass = "";

/** Set while someone has to sign in again before work can go on. */
export const [loginAsk, setLoginAsk] = createSignal<(() => void) | null>(null);
/** Set while another person is asked to approve one action. */
export const [passAsk, setPassAsk] = createSignal<{ perm: "void" | "discount"; limit: number; done: (ok: boolean) => void } | null>(null);

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const raw = body instanceof Blob;
  try {
    return await fetch("/api" + path, {
      method,
      headers: { "x-session": token, "x-pass": pass, ...(body === undefined || raw ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, token === "cookie" ? "Server tidak terjangkau. Cek internet, lalu coba lagi." : "Program kasir tidak menjawab. Pastikan masih berjalan, lalu coba lagi.");
  }
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let r = await send(method, path, body);
  if (r.status === 401 && token) {
    await signInAgain();
    r = await send(method, path, body);
  }
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(r.status, data?.error ?? `Gagal (${r.status})`);
  return data as T;
}
/** For checks in the background: no sign-in question, and null when it fails. */
export const quiet = <T,>(path: string): Promise<T | null> => send("GET", path).then((r) => (r.ok ? (r.json() as Promise<T>) : null)).catch(() => null);
let waiting: Promise<void> | null = null;
const signInAgain = () => (waiting ??= new Promise<void>((done) => setLoginAsk(() => () => { waiting = null; setLoginAsk(null); done(); })));

const start = (t: string) => { token = t; store.set(t); };
export const login = async (user: number, pin: string) => start((await api<{ token: string }>("POST", "/login", { user, pin })).token);
/** Online the session is a cookie that scripts cannot read; this only remembers that there is one. */
export const onlineSession = () => start("cookie");
export const isOnline = () => token === "cookie";
export const loginOnline = async (password: string) => { await api("POST", "/login", { password }); onlineSession(); };
export const setupShop = async (s: { name: string; admin: string; pin: string; samples: boolean }) => start((await api<{ token: string }>("POST", "/setup", s)).token);
export async function logout() {
  await api("POST", "/logout").catch(() => {});
  start("");
  location.reload();
}
/** Hides the screen until someone signs in, keeping what is on it. */
export function lock() {
  if (loginAsk()) return;
  send("POST", "/logout").catch(() => {});
  signInAgain();
}

export async function approve(user: number, pin: string, perm: string, limit: number) {
  pass = (await api<{ pass: string }>("POST", "/approve", { user, pin, perm, limit })).pass;
}
export const askPass = (perm: "void" | "discount", limit: number) =>
  new Promise<boolean>((done) => setPassAsk({ perm, limit, done: (ok) => { setPassAsk(null); done(ok); } }));
/** Runs something that may need approval, asking for it at most once. */
export async function approved<T>(perm: "void" | "discount", limit: number, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 428) || !(await askPass(perm, limit))) throw e;
    return await run();
  } finally {
    pass = "";
  }
}

export const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
