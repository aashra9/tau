import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import pkg from "./package.json";
export default defineConfig({ plugins: [react()], clearScreen: false, server: { strictPort: true, host: "127.0.0.1", port: 1420 }, envPrefix: ["VITE_", "TAURI_ENV_*"], define: { __APP_VERSION__: JSON.stringify(pkg.version) }, build: { target: "safari13" } });
