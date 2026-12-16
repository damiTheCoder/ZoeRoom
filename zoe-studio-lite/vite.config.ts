import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import fs from "node:fs";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

const host = process.env.TAURI_DEV_HOST;
const packageJson = JSON.parse(
  fs.readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { version?: string };
const appVersion = packageJson.version ?? "0.0.0";
const splashSource = fileURLToPath(
  new URL("./src-tauri/splash.html", import.meta.url),
);

/**
 * The splash window must load before React. Keep the canonical HTML in
 * src-tauri/splash.html, serve it in dev, and emit it into dist for the
 * production bundle.
 */
function splashHtmlPlugin(): Plugin {
  return {
    name: "zoe-splash-html",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = request.url?.split("?")[0];
        if (pathname !== "/splash.html") {
          next();
          return;
        }

        fs.readFile(splashSource, "utf8", (error, html) => {
          if (error) {
            next(error);
            return;
          }
          response.statusCode = 200;
          response.setHeader("Content-Type", "text/html; charset=utf-8");
          response.end(html);
        });
      });
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "splash.html",
        source: fs.readFileSync(splashSource, "utf8"),
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(() => ({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  plugins: [react(), tailwindcss(), splashHtmlPlugin()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
