import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri expects a fixed port so the native WebView knows where to connect in dev mode.
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("/node_modules/katex/")) return "katex";
          if (id.includes("/node_modules/@lezer/")) return "parsers";
          if (id.includes("/node_modules/@codemirror/")) return "editor";
          if (id.includes("/node_modules/react-dom/")) return "react";
        },
      },
    },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // Tell Vite not to watch Rust build output.
      ignored: ["**/src-tauri/**"],
    },
  },
});
