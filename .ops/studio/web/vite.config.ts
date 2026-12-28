import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@shared": path.resolve(__dirname, "../shared"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4450",
        changeOrigin: true,
      },
      "/ws": {
        target: "http://127.0.0.1:4450",
        ws: true,
        changeOrigin: true,
      },
      "/mcp": {
        target: "http://127.0.0.1:4450",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: {
          "vendor-react": ["react", "react-dom", "react-router-dom"],
          "vendor-heroui": ["@heroui/react", "react-aria", "react-aria-components"],
          "vendor-xyflow": ["@xyflow/react", "@dagrejs/dagre"],
          "vendor-markdown": [
            "react-markdown",
            "remark-gfm",
            "remark-math",
            "rehype-raw",
            "rehype-sanitize",
            "rehype-katex",
            "katex",
          ],
        },
      },
    },
  },
});
