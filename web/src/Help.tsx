import { For, Show } from "solid-js";
import { setHelp, shortcuts } from "./keys.ts";
import { Modal } from "./ui.tsx";

type Keys = [string, string][];
const EVERYWHERE: Keys = [
  ["Alt+1 sampai Alt+8", "Pindah halaman, urut dari kiri"], ["Alt+← Alt+→", "Pindah tab"], ["Alt+0", "Akun, ganti orang, tutup program"], ["F2", "Ke kotak pencarian"],
  ["↑ ↓ lalu Enter", "Pilih baris dan buka"], ["Tab", "Kotak atau tombol berikutnya"], ["← →", "Pindah antar tombol yang berjajar"], ["F9", "Tombol hijau besar"],
  ["Ctrl + dan Ctrl −", "Perbesar, perkecil teks"], ["F11", "Layar penuh"], ["Esc", "Tutup jendela atau kosongkan pencarian"], ["Ctrl+Delete", "Hapus baris tempat kursor berada"], ["Ctrl+Enter", "Tekan tombol di dalam pesan"], ["Ctrl+Z", "Batalkan, selama pesannya masih tampil"],
];
const PAGE: Record<string, Keys> = {
  jual: [
    ["Ketik atau scan", "Cari atau masukkan barang"], ["3* lalu scan", "Langsung tiga buah"], ["↓ lalu ↑ ↓ ← →", "Pilih barang di layar"], ["Enter", "Masukkan barang yang dipilih"], ["PageUp PageDown", "Ganti kategori"],
    ["Ctrl+↑ Ctrl+↓", "Pilih baris di keranjang"], ["+ dan −", "Ubah jumlah baris itu"], ["F3", "Ketik jumlah atau berat baris itu"], ["Delete", "Hapus baris itu"], ["Ctrl+Delete", "Kosongkan keranjang"],
    ["F4", "Tahan belanjaan"], ["F8", "Lihat yang ditahan"], ["F6", "Diskon"], ["F7", "Cetak struk transaksi tadi"], ["F9", "Bayar"],
  ],
  bayar: [["Ketik angka", "Uang yang diterima"], ["↑ ↓", "Pilih pecahan uang"], ["F9", "Uang pas"], ["F8", "QRIS"], ["F7", "Transfer"], ["Enter", "Selesai"]],
  stok: [["Enter", "Ke kotak berikutnya"], ["↑ ↓ di dalam daftar", "Kotak yang sama di baris lain"]],
  laporan: [["PageDown PageUp", "Gulir halaman"], ["Tab ke grafik, lalu ← →", "Lihat angka tiap batang atau kotak"]],
};
const List = (p: { title: string; keys: Keys }) => <Show when={p.keys.length}><section><h2>{p.title}</h2><dl class="keylist"><For each={p.keys}>{([k, what]) => <><dt><kbd>{k}</kbd></dt><dd>{what}</dd></>}</For></dl></section></Show>;

export function Help(props: { page: string; name: string }) {
  const now = shortcuts(); // read before this dialog covers the page
  return (
    <Modal wide title="Tombol cepat" onClose={() => setHelp(false)}>
      <div class="pad help">
        <List title={props.name} keys={[...(PAGE[props.page] ?? []), ...now]} />
        <Show when={props.page === "jual"}><List title="Saat membayar" keys={PAGE.bayar} /></Show>
        <List title="Di semua halaman" keys={EVERYWHERE} />
      </div>
    </Modal>
  );
}
