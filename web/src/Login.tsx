import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { api, approve, login, logout, passAsk, setupShop, type Role, type User } from "./api.ts";
import { message, Modal, say, setOpen, Text, TextSize, useBusy } from "./ui.tsx";

export const ROLES: Record<Role, string> = { admin: "Admin", supervisor: "Supervisor", kasir: "Kasir", gudang: "Gudang" };
type Person = Pick<User, "id" | "name" | "role">;

/** Pick a name, then a PIN by keyboard or touch. */
function People(props: { users: Person[]; first?: number; button: string; onPin: (user: number, pin: string) => Promise<void> }) {
  const [who, setWho] = createSignal(props.users.find((u) => u.id === props.first)?.id ?? (props.users.length === 1 ? props.users[0].id : 0));
  const [pin, setPin] = createSignal("");
  const [wrong, setWrong] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  let input!: HTMLInputElement;
  let faces!: HTMLDivElement;
  onMount(() => { if (!who()) setTimeout(() => faces.querySelector("button")?.focus()); });
  // With the PIN still empty, the arrows choose another name.
  const other = (e: KeyboardEvent) => {
    if (pin() || props.users.length < 2 || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    const at = props.users.findIndex((u) => u.id === who());
    setWho(props.users[(at + (e.key === "ArrowRight" ? 1 : -1) + props.users.length) % props.users.length].id);
    setWrong("");
  };
  const put = (s: string) => { setPin(s.replace(/\D/g, "").slice(0, 8)); input.value = pin(); };
  const go = async (e: Event) => {
    e.preventDefault();
    if (!who() || pin().length < 4 || busy()) return;
    setBusy(true);
    try { await props.onPin(who(), pin()); } catch (x) { setWrong(message(x)); put(""); input.focus(); }
    setBusy(false);
  };
  return (
    <form onSubmit={go}>
      <div class="people" ref={faces}>
        <For each={props.users}>{(u) => <button type="button" aria-pressed={who() === u.id} onClick={() => { setWho(u.id); setWrong(""); input.focus(); }}><span class="face">{u.name[0].toUpperCase()}</span><b>{u.name}</b><small>{ROLES[u.role]}</small></button>}</For>
      </div>
      <input id="pin" ref={input} class="pin secret" type="text" spellcheck={false} inputmode="numeric" autocomplete="off" autofocus aria-label="PIN" placeholder={who() ? "PIN" : "Pilih nama dulu"} disabled={!who()} onInput={(e) => put(e.currentTarget.value)} onKeyDown={other} />
      <Show when={wrong()}><p class="warn" role="alert">{wrong()}</p></Show>
      <div class="keys"><For each={["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"]}>{(k) => <Show when={k} fallback={<i />}><button type="button" tabindex="-1" aria-label={k === "⌫" ? "Hapus" : k} disabled={!who()} onClick={() => put(k === "⌫" ? pin().slice(0, -1) : pin() + k)}>{k}</button></Show>}</For></div>
      <button class="go" disabled={!who() || pin().length < 4 || busy()}>{props.button}</button>
    </form>
  );
}

export function Login(props: { shop: string; users: Person[]; first?: number; onDone: (user: number) => void }) {
  // Counts as a dialog, so scans and shortcuts cannot reach the page behind it.
  onMount(() => setOpen((n) => n + 1));
  onCleanup(() => setOpen((n) => n - 1));
  return (
    <div class="login">
      <div class="modal" role="dialog" aria-label="Masuk"><div class="pad"><h1>{props.shop}</h1><p class="sub">Siapa yang jaga?</p></div>
        <People users={props.users} first={props.first} button="Masuk" onPin={async (u, pin) => { await login(u, pin); props.onDone(u); }} />
      </div>
    </div>
  );
}

export function Approval(props: { users: Person[] }) {
  const ask = passAsk()!;
  return (
    <Modal title={ask.perm === "void" ? "Izin membatalkan transaksi" : "Izin memberi diskon"} onClose={() => ask.done(false)}>
      <Show when={props.users.length} fallback={<p class="pad">Belum ada yang punya hak ini. Admin bisa mengaturnya di Pengaturan.</p>}>
        <People users={props.users} button="Izinkan sekali ini" onPin={async (u, pin) => { await approve(u, pin, ask.perm, ask.limit); ask.done(true); }} />
      </Show>
    </Modal>
  );
}

export function Setup(props: { onDone: () => void }) {
  const [name, setName] = createSignal("");
  const [admin, setAdmin] = createSignal("");
  const [pin, setPin] = createSignal("");
  const [again, setAgain] = createSignal("");
  const [samples, setSamples] = createSignal(true);
  const [busy, run] = useBusy();
  const ok = () => name().trim() && admin().trim() && /^\d{4,8}$/.test(pin()) && pin() === again();
  return (
    <div class="login">
      <div class="modal" role="dialog" aria-label="Siapkan toko">
        <header><h2>Siapkan toko</h2></header>
        <form onSubmit={(e) => { e.preventDefault(); if (ok()) run(async () => { await setupShop({ name: name(), admin: admin(), pin: pin(), samples: samples() }); props.onDone(); }); }}>
          <Text id="shop-name" label="Nama toko" autofocus value={name()} onValue={setName} placeholder="Tercetak di struk" />
          <Text id="admin-name" label="Nama Anda" value={admin()} onValue={setAdmin} hint="Akun admin pertama, bisa membuka semuanya." />
          <div class="two">
            <Text id="new-pin" label="PIN" type="password" value={pin()} onValue={setPin} hint="4 sampai 8 angka. Catat baik-baik." />
            <Text id="new-pin2" label="Ulangi PIN" type="password" value={again()} onValue={setAgain} hint={again() && again() !== pin() ? "Belum sama" : ""} />
          </div>
          <label class="check"><input type="checkbox" checked={samples()} onChange={(e) => setSamples(e.currentTarget.checked)} />Isi dulu dengan 69 barang contoh</label>
          <button class="go" disabled={!ok() || busy()}>Mulai</button>
        </form>
      </div>
    </div>
  );
}

/** The program was closed from the screen. */
export const [ended, setEnded] = createSignal(false);

export function Account(props: { me: User; onClose: () => void }) {
  const [old, setOld] = createSignal("");
  const [pin, setPin] = createSignal("");
  const [busy, run] = useBusy();
  return (
    <Modal title={props.me.name} onClose={props.onClose}>
      <form onSubmit={(e) => { e.preventDefault(); run(async () => { await api("PUT", "/pin", { old: old(), pin: pin() }); say("PIN diganti"); props.onClose(); }); }}>
        <button type="button" class="go" autofocus onClick={logout}>Keluar, ganti orang</button>
        <button type="button" class="soft" data-k="F4" disabled={busy()} onClick={() => run(async () => { await api("POST", "/quit"); setEnded(true); setTimeout(() => window.close(), 300); })}>Tutup program</button>
        <h2>Ukuran teks</h2>
        <TextSize />
        <h2>Ganti PIN</h2>
        <div class="two"><Text id="pin-old" label="PIN lama" type="password" value={old()} onValue={setOld} /><Text id="pin-next" label="PIN baru" type="password" value={pin()} onValue={setPin} /></div>
        <button class="soft" disabled={busy() || !/^\d{4,8}$/.test(pin()) || !old()}>Ganti PIN</button>
      </form>
    </Modal>
  );
}
