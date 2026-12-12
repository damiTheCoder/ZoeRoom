import { spawnSync } from "node:child_process";

/**
 * Builds the permanent, unlocked Local Church edition. Equivalent to setting
 * VITE_CHURCH_EDITION=true and passing the church Tauri config. Any extra
 * arguments are forwarded to `tauri build`, for example:
 *
 *   npm run tauri:build:church -- --target universal-apple-darwin --bundles dmg
 */
const result = spawnSync(
  process.platform === "win32" ? "npx.cmd" : "npx",
  ["tauri", "build", "--config", "src-tauri/tauri.church.conf.json", ...process.argv.slice(2)],
  {
    stdio: "inherit",
    env: { ...process.env, VITE_CHURCH_EDITION: "true" },
    shell: process.platform === "win32",
  },
);

process.exit(result.status ?? 1);
