import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// `npm run dev` proxies the API to snapreacherd (SNAPREACHER_API, default 127.0.0.1:7780).
const api = process.env.SNAPREACHER_API ?? "http://127.0.0.1:7780";
const apiPaths = ["/runs", "/branches", "/forks", "/replays", "/diff", "/templates", "/machines", "/artifacts"];

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: { proxy: Object.fromEntries(apiPaths.map((p) => [p, api])) },
});
