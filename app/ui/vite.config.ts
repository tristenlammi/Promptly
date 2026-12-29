/// <reference types="vitest/config" />
import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// `vite` talks to a real engine; `vite --mode mock` runs the in-browser mock engine.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    port: 5173,
    strictPort: false,
    // One test reads the script the desktop app puts in its browser window.
    fs: { allow: [".", "../shell/src-tauri/src/browser_driver.js", "../../frontend/src/theme/palette.ts"] },
  },
  // The page for other devices is served from under a path that is not known here.
  base: "./",
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: Object.fromEntries(["index", "away", "private"].map((page) => [page, fileURLToPath(new URL(`./${page}.html`, import.meta.url))])),
    },
  },
  test: {
    environment: "jsdom",
    // The page's own origin: a port no test frames (the Preview panel refuses the app's own).
    environmentOptions: { jsdom: { url: "http://localhost:4999/" } },
    globals: false,
    setupFiles: ["./src/test/setup.ts"],
    css: false,
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
