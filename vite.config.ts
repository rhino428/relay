import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { defineConfig } from "vite";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
const relayPort = process.env.RELAY_PORT ?? "8787";

export default defineConfig({
  root: resolve(rootDir, "web"),
  base: process.env.VITE_BASE ?? "/",
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/ws": {
        target: `ws://127.0.0.1:${relayPort}`,
        ws: true,
      },
      "/api": {
        target: `http://127.0.0.1:${relayPort}`,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: resolve(rootDir, "dist"),
    emptyOutDir: true,
  },
});
