import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import vueDevTools from "vite-plugin-vue-devtools";

// https://vite.dev/config/
export default defineConfig({
  base: "./", // 必须使用相对路径以适配 iframe 代理
  plugins: [vue(), vueDevTools()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  build: {
    emptyOutDir: true,
  },
  server: {
    host: "127.0.0.1",
    proxy: {
      "/api": {
        target: "https://127.0.0.1:8080",
        changeOrigin: true,
        // 本地调试使用受信的回环证书，仅由 Vite 服务端读取测试令牌。
        headers: process.env.VEYDECK_DEV_ENTRY_TOKEN_FILE
          ? {
              "X-Veydeck-Entry-Token": readFileSync(
                process.env.VEYDECK_DEV_ENTRY_TOKEN_FILE,
                "utf8",
              ).trim(),
            }
          : undefined,
      },
    },
  },
});
