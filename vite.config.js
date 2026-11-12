import { defineConfig } from "vite";
import basicSsl from "@vitejs/plugin-basic-ssl";

export default defineConfig({
  plugins: [basicSsl()], // phones require a secure context for getUserMedia
  server: {
    host: true,
    proxy: {
      "/api": { target: "http://localhost:8787", changeOrigin: true },
    },
  },
  build: {
    target: "es2022",
    // Never inline the AudioWorklet as a data: URL — Safari rejects those in addModule().
    assetsInlineLimit: (file) => (file.includes("worklet") ? false : undefined),
  },
});
