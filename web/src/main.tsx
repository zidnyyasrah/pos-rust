import { render } from "solid-js/web";
import "@fontsource/open-sans/latin-400.css";
import "@fontsource/open-sans/latin-600.css";
import "@fontsource/open-sans/latin-700.css";
import "./style.css";
import { App } from "./App.tsx";
import type { Product } from "./pos.ts";

const root = document.getElementById("root")!;

async function load(): Promise<Product[]> {
  // The standalone preview carries its products inside the page.
  const inline = document.getElementById("products");
  if (inline) return JSON.parse(inline.textContent!);
  const r = await fetch("/api/products");
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}

load().then(
  (products) => render(() => <App products={products} />, root),
  () => (root.textContent = "Daftar barang gagal dimuat. Pastikan program kasir berjalan, lalu muat ulang halaman ini."),
);
