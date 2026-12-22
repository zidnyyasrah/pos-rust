import { render } from "solid-js/web";
import "@fontsource-variable/nunito-sans/wght.css";
import "./style.css";
import { api, type Boot } from "./api.ts";
import { App } from "./App.tsx";

const root = document.getElementById("root")!;
api<Boot>("GET", "/boot").then(
  (boot) => render(() => <App boot={boot} />, root),
  () => (root.textContent = "Data toko gagal dimuat. Pastikan program kasir berjalan, lalu muat ulang halaman ini."),
);
