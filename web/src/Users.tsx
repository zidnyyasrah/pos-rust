import { createResource, createSignal, For, Show } from "solid-js";
import { api, type Perm, type Role, type User } from "./api.ts";
import { ROLES } from "./Login.tsx";
import { message, Modal, say, Text, useBusy } from "./ui.tsx";

const PERMS: [Perm, string, string][] = [
  ["sell", "Berjualan", "Kasir, buka tutup laci, transaksi hari ini"],
  ["void", "Membatalkan transaksi", "Tanpa ini, perlu izin orang lain"],
  ["discount", "Diskon bebas", "Tanpa ini, hanya sampai batas di Pengaturan"],
  ["goods", "Barang dan harga", "Ubah barang, paket resep, label"],
  ["stock", "Stok", "Barang masuk, kemas ulang, hitung stok"],
  ["report", "Laporan penjualan", "Omzet, terlaris, riwayat semua tanggal"],
  ["settings", "Pengaturan toko", "Struk, printer, cadangan data"],
];
const START: Record<Role, Perm[]> = { admin: PERMS.map((p) => p[0]), supervisor: ["sell", "void", "discount", "goods", "stock"], kasir: ["sell"], gudang: ["stock"] };

export function Users(props: { me: number; onChanged: () => Promise<void> }) {
  const [list, { refetch }] = createResource(() => api<User[]>("GET", "/users").catch((e) => (say(message(e)), [])));
  const [edit, setEdit] = createSignal<User | null>(null);
  const done = async () => { setEdit(null); await refetch(); await props.onChanged(); };
  return (
    <>
      <div class="head"><p class="sub grow">Setiap orang masuk dengan nama dan PIN sendiri.</p><button class="go" data-k="F3" onClick={() => setEdit({ id: 0, name: "", role: "kasir", perms: START.kasir })}>Tambah pengguna</button></div>
      <ul class="rows">
        <For each={list()}>
          {(u) => <li><button onClick={() => setEdit(u)}><span class="face">{u.name[0].toUpperCase()}</span><span class="grow"><b>{u.name}{u.id === props.me ? " (Anda)" : ""}</b><small>{u.role === "admin" ? "Semua akses" : PERMS.filter(([p]) => u.perms.includes(p)).map(([, n]) => n).join(", ") || "Belum punya akses"}</small></span><span class="pill">{ROLES[u.role]}</span></button></li>}
        </For>
      </ul>
      <Show when={edit()} keyed>{(u) => <Edit u={u} me={props.me} onClose={() => setEdit(null)} onDone={done} />}</Show>
    </>
  );
}

function Edit(props: { u: User; me: number; onClose: () => void; onDone: () => Promise<void> }) {
  const [name, setName] = createSignal(props.u.name);
  const [role, setRole] = createSignal(props.u.role);
  const [perms, setPerms] = createSignal<Perm[]>(props.u.perms);
  const [pin, setPin] = createSignal("");
  const [sure, setSure] = createSignal(false);
  const [busy, run] = useBusy();
  const ok = () => name().trim() && (pin() ? /^\d{4,8}$/.test(pin()) : props.u.id);
  const save = () => run(async () => { await api("PUT", "/users", { id: props.u.id, name: name(), role: role(), perms: perms(), pin: pin() || null }); say("Pengguna disimpan"); await props.onDone(); });
  return (
    <Modal wide guard title={props.u.id ? "Ubah pengguna" : "Pengguna baru"} onClose={props.onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (ok()) save(); }}>
        <div class="two">
          <Text id="u-name" label="Nama" autofocus value={name()} onValue={setName} />
          <Text id="u-pin" label={props.u.id ? "PIN baru" : "PIN"} type="password" value={pin()} onValue={setPin} hint={props.u.id ? "Kosongkan kalau tidak diganti" : "4 sampai 8 angka"} />
        </div>
        <div class="seg tabs"><For each={Object.entries(ROLES) as [Role, string][]}>{([r, n]) => <button type="button" aria-pressed={role() === r} onClick={() => { setRole(r); setPerms(START[r]); }}>{n}</button>}</For></div>
        <Show when={role() !== "admin"} fallback={<p>Admin bisa membuka semuanya, termasuk laporan, pengaturan, dan menambah pengguna.</p>}>
          <ul class="docs perms">
            <For each={PERMS}>{([p, n, hint]) => <li><label class="check"><input type="checkbox" checked={perms().includes(p)} onChange={(e) => setPerms((x) => (e.currentTarget.checked ? [...x, p] : x.filter((y) => y !== p)))} /><span>{n}<small>{hint}</small></span></label></li>}</For>
          </ul>
        </Show>
        <div class="row">
          <Show when={props.u.id && props.u.id !== props.me}><button type="button" class="soft bad" data-k="Ctrl+Delete" disabled={busy()} onClick={() => (sure() ? run(async () => { await api("DELETE", `/users/${props.u.id}`); await props.onDone(); }) : setSure(true))}>{sure() ? "Yakin hapus?" : "Hapus pengguna"}</button></Show>
          <button class="go" data-k="F9" disabled={!ok() || busy()}>Simpan</button>
        </div>
      </form>
    </Modal>
  );
}
