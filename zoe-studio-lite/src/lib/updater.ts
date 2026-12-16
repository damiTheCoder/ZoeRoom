import { getVersion } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";

export const LANDING_ORIGIN = "https://zoe-landing-kappa.vercel.app";
export const VERSION_MANIFEST_URL = `${LANDING_ORIGIN}/version.json`;

const UPDATE_REQUEST_TIMEOUT_MS = 12_000;

export type VersionManifest = {
  version: string;
  mac_url: string;
  windows_url: string;
  notes: string;
};

export type UpdateInfo = {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  macUrl: string;
  windowsUrl: string;
  notes: string;
};

type ParsedVersion = {
  core: number[];
  prerelease: string[];
};

export class UpdateCheckError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UpdateCheckError";
  }
}

function parseVersion(version: string): ParsedVersion | null {
  const match =
    /^v?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/i.exec(
      version.trim(),
    );
  if (!match) return null;
  return {
    core: match[1].split(".").map(Number),
    prerelease: match[2] ? match[2].split(".") : [],
  };
}

function comparePrerelease(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;

  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const left = a[index];
    const right = b[index];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (left === right) continue;

    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) {
      return Number(left) > Number(right) ? 1 : -1;
    }
    if (leftNumeric) return -1;
    if (rightNumeric) return 1;
    return left > right ? 1 : -1;
  }
  return 0;
}

/**
 * Returns 1 when `a` is newer than `b`, -1 when it is older, and 0 when equal.
 */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return 0;

  const length = Math.max(left.core.length, right.core.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = left.core[index] ?? 0;
    const rightPart = right.core[index] ?? 0;
    if (leftPart !== rightPart) return leftPart > rightPart ? 1 : -1;
  }
  return comparePrerelease(left.prerelease, right.prerelease);
}

function resolveDownloadUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  try {
    const url = new URL(value.trim(), `${LANDING_ORIGIN}/`);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

function parseManifest(value: unknown): VersionManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new UpdateCheckError(
      "The update server returned an unexpected response.",
    );
  }

  const record = value as Record<string, unknown>;
  if (
    typeof record.version !== "string" ||
    parseVersion(record.version) === null
  ) {
    throw new UpdateCheckError(
      "The update server returned an invalid version.",
    );
  }

  const macUrl = resolveDownloadUrl(record.mac_url);
  const windowsUrl = resolveDownloadUrl(record.windows_url);
  if (!macUrl || !windowsUrl) {
    throw new UpdateCheckError(
      "The update server returned an incomplete download manifest.",
    );
  }

  return {
    version: record.version.trim(),
    mac_url: macUrl,
    windows_url: windowsUrl,
    notes: typeof record.notes === "string" ? record.notes.trim() : "",
  };
}

export async function getCurrentAppVersion(): Promise<string> {
  if (isTauri()) {
    try {
      const version = await getVersion();
      if (version.trim() !== "") return version.trim();
    } catch {
      // Fall back to the version bundled from package.json at build time.
    }
  }
  return typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.0.0";
}

export async function fetchVersionManifest(
  signal?: AbortSignal,
): Promise<VersionManifest> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(
    () => controller.abort(),
    UPDATE_REQUEST_TIMEOUT_MS,
  );
  const abortFromCaller = () => controller.abort();

  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", abortFromCaller, { once: true });
  }

  try {
    const response = await fetch(VERSION_MANIFEST_URL, {
      method: "GET",
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new UpdateCheckError(
        "The update server is unavailable right now. Please try again.",
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new UpdateCheckError(
        "The update server returned an unexpected response.",
      );
    }

    return parseManifest(payload);
  } catch (error) {
    if (error instanceof UpdateCheckError) throw error;
    if (signal?.aborted) {
      throw new UpdateCheckError("The update check was cancelled.");
    }
    if (controller.signal.aborted) {
      throw new UpdateCheckError(
        "The update check timed out. Please try again.",
      );
    }
    throw new UpdateCheckError(
      "Couldn't reach the update server. Check your internet connection and try again.",
    );
  } finally {
    window.clearTimeout(timeoutId);
    signal?.removeEventListener("abort", abortFromCaller);
  }
}

export async function checkForUpdate(
  signal?: AbortSignal,
): Promise<UpdateInfo> {
  const currentVersion = await getCurrentAppVersion();
  const manifest = await fetchVersionManifest(signal);
  const latestVersion = manifest.version.replace(/^v/i, "");

  return {
    currentVersion,
    latestVersion,
    updateAvailable: compareVersions(latestVersion, currentVersion) > 0,
    macUrl: manifest.mac_url,
    windowsUrl: manifest.windows_url,
    notes:
      manifest.notes || "No release notes were provided for this update.",
  };
}

export async function openDownloadUrl(url: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid download URL.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Unsupported download URL.");
  }

  if (isTauri()) {
    await openUrl(parsed.toString());
    return;
  }

  const opened = window.open(parsed.toString(), "_blank");
  if (opened) {
    opened.opener = null;
  } else {
    window.location.assign(parsed.toString());
  }
}
