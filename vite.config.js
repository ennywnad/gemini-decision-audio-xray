import { resolve } from "node:path";
import { defineConfig } from "vite";
import basicSsl from "@vitejs/plugin-basic-ssl";

const multiPageRoutePlugin = () => ({
  name: "multi-page-route-rewrite",
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (req.url === "/ascii" || req.url?.startsWith("/ascii?")) {
        req.url = req.url.replace("/ascii", "/ascii.html");
      } else if (req.url === "/animals" || req.url?.startsWith("/animals?")) {
        req.url = req.url.replace("/animals", "/animals.html");
      } else if (req.url === "/lab" || req.url?.startsWith("/lab?")) {
        req.url = req.url.replace("/lab", "/lab.html");
      } else if (req.url === "/birds" || req.url?.startsWith("/birds?")) {
        req.url = req.url.replace("/birds", "/birds.html");
      } else if (req.url === "/coach" || req.url?.startsWith("/coach?")) {
        req.url = req.url.replace("/coach", "/coach.html");
      }
      next();
    });
  },
});

export default defineConfig({
  plugins: [basicSsl(), multiPageRoutePlugin()], // phones require a secure context for getUserMedia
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
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        ascii: resolve(import.meta.dirname, "ascii.html"),
        animals: resolve(import.meta.dirname, "animals.html"),
        lab: resolve(import.meta.dirname, "lab.html"),
        birds: resolve(import.meta.dirname, "birds.html"),
        coach: resolve(import.meta.dirname, "coach.html"),
      },
    },
  },
});
