import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

// `vite build --mode preview` makes the clickable sample that needs no server.
export default defineConfig(({ mode }) => ({
  plugins: [solid()],
  server: { proxy: { "/api": "http://127.0.0.1:7878" } },
  build: mode === "preview" ? { outDir: "dist-preview", rolldownOptions: { output: { codeSplitting: false } } } : {},
}));
