import { convertFileSrc, isTauri } from "@tauri-apps/api/core";
import { emitTo, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { SlideBackground, SlideItem } from "@/lib/slide-deck";

export const PROJECTOR_LABEL = "projector";
export const PROJECTOR_CONTENT_EVENT = "push_content";
/** Legacy verse event kept so an already-open projector still updates. */
export const PROJECTOR_VERSE_EVENT = "push_verse";
export const PROJECTOR_BLACK_EVENT = "black_screen";
export const PROJECTOR_CLEAR_EVENT = "clear_screen";
export const PROJECTOR_READY_EVENT = "projector_ready";
export const PROJECTOR_BACKGROUND_EVENT = "push_background";
export const PROJECTOR_STORAGE_KEY = "zoe:projector-state";
export const PROJECTOR_BACKGROUND_STORAGE_KEY = "zoe:projector-background";
export const PROJECTOR_CHANNEL = "zoe-projector";

export const DEFAULT_BACKGROUND: ProjectorBackground = {
  colors: ["#1d4ed8", "#0f766e"],
  style: "liquid",
  animated: true,
};

export type ProjectorVerse = {
  reference: string;
  text: string;
  translation?: string;
};

export type ProjectorSlide = {
  title: string;
  content: string;
  backgroundColor: string;
  mediaPath?: string;
  mediaType?: "image" | "video" | "";
  mediaName?: string;
  /** Phase 60 deck items and background; absent for legacy slides. */
  items?: SlideItem[];
  background?: SlideBackground;
  section?: string;
};

export type ProjectorSong = {
  title: string;
  author?: string;
  lyrics: string;
};

export type ProjectorTimer = {
  durationSeconds: number;
  remainingSeconds: number;
  running: boolean;
  /** Epoch milliseconds when the timer reaches zero, while running. */
  endsAt?: number;
  chime?: boolean;
};

export type ProjectorBackgroundStyle = "liquid" | "space-warp" | "glass";

export type ProjectorBackground = {
  colors: [string, string];
  style: ProjectorBackgroundStyle;
  animated: boolean;
};

export type ProjectorPayload =
  | ({ type: "VERSE" } & ProjectorVerse)
  | ({ type: "SLIDE" } & ProjectorSlide)
  | ({ type: "SONG" } & ProjectorSong)
  | ({ type: "TIMER" } & ProjectorTimer);

export type ProjectorState =
  | { kind: "content"; payload: ProjectorPayload }
  | { kind: "black" }
  | { kind: "clear" };

/** Resolve a slide media path for use in an img/video src. */
export const mediaUrl = (path?: string) => {
  if (!path) return "";
  if (/^(blob:|data:|https?:|asset:)/i.test(path)) return path;
  return isTauri() ? convertFileSrc(path) : path;
};

let outboundChannel: BroadcastChannel | null = null;

const getOutboundChannel = () => {
  if (typeof BroadcastChannel === "undefined") return null;
  if (!outboundChannel) {
    outboundChannel = new BroadcastChannel(PROJECTOR_CHANNEL);
  }
  return outboundChannel;
};

// Last state persisted for each channel. Repeated identical writes skip both
// localStorage/broadcast and native event emission; projector-ready syncs
// pass `force` to re-send without rewriting storage.
let lastStateKey: string | null = null;
let lastBackgroundKey: string | null = null;

/**
 * Persist a projector state and broadcast it to browser preview tabs. Returns
 * whether the state should also be emitted to the native projector window.
 */
const writeState = (state: ProjectorState, force = false) => {
  const key = JSON.stringify(state);
  const changed = key !== lastStateKey;

  if (changed) {
    lastStateKey = key;
    try {
      localStorage.setItem(PROJECTOR_STORAGE_KEY, key);
    } catch {
      // localStorage can be unavailable in restricted contexts.
    }

    try {
      getOutboundChannel()?.postMessage(state);
    } catch {
      // BroadcastChannel is a best-effort fallback for the browser preview.
    }
  }

  return changed || force;
};

const isPayload = (value: unknown): value is ProjectorPayload => {
  if (!value || typeof value !== "object") return false;
  const type = (value as { type?: unknown }).type;
  return (
    type === "VERSE" ||
    type === "SLIDE" ||
    type === "SONG" ||
    type === "TIMER"
  );
};

const isHexColor = (value: unknown): value is string =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

const isBackground = (value: unknown): value is ProjectorBackground => {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ProjectorBackground>;
  return (
    Array.isArray(candidate.colors) &&
    candidate.colors.length === 2 &&
    candidate.colors.every(isHexColor) &&
    (candidate.style === "liquid" ||
      candidate.style === "space-warp" ||
      candidate.style === "glass") &&
    typeof candidate.animated === "boolean"
  );
};

export const readProjectorBackground = (): ProjectorBackground | null => {
  try {
    const raw = localStorage.getItem(PROJECTOR_BACKGROUND_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return isBackground(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

export const setProjectorBackground = async (
  background: ProjectorBackground,
  options?: { force?: boolean },
) => {
  const key = JSON.stringify(background);
  const changed = key !== lastBackgroundKey;

  if (changed) {
    lastBackgroundKey = key;
    try {
      localStorage.setItem(PROJECTOR_BACKGROUND_STORAGE_KEY, key);
    } catch {
      // localStorage can be unavailable in restricted contexts.
    }
  }

  if (!changed && !options?.force) return;

  await emit(PROJECTOR_BACKGROUND_EVENT, background);
};

/** Update the projector without forcing it on screen (used for live syncs). */
export const updateProjectorContent = async (
  payload: ProjectorPayload,
  options?: { force?: boolean },
) => {
  if (!writeState({ kind: "content", payload }, options?.force)) return;
  await emit(PROJECTOR_CONTENT_EVENT, payload);
};

export const readProjectorState = (): ProjectorState | null => {
  try {
    const raw = localStorage.getItem(PROJECTOR_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;

    const candidate = parsed as {
      kind?: unknown;
      payload?: unknown;
      verse?: ProjectorVerse;
    };

    if (candidate.kind === "black" || candidate.kind === "clear") {
      return { kind: candidate.kind };
    }
    if (candidate.kind === "content" && isPayload(candidate.payload)) {
      return { kind: "content", payload: candidate.payload };
    }
    // Migrate the Phase 21 storage shape.
    if (candidate.kind === "verse" && candidate.verse) {
      return {
        kind: "content",
        payload: { type: "VERSE", ...candidate.verse },
      };
    }
    return null;
  } catch {
    return null;
  }
};

const emit = async (event: string, payload?: unknown) => {
  if (!isTauri()) return;

  try {
    await emitTo(PROJECTOR_LABEL, event, payload);
  } catch (error) {
    console.warn(`Could not emit ${event} to projector`, error);
  }
};

export const showProjector = async () => {
  if (!isTauri()) return;

  try {
    const window = await WebviewWindow.getByLabel(PROJECTOR_LABEL);
    if (!window) return;

    // Show the webview before entering fullscreen. WKWebView can render an
    // empty frame when a hidden window is sent straight into fullscreen.
    if (!(await window.isVisible())) {
      await window.show();
      await new Promise((resolve) => setTimeout(resolve, 150));
    }

    if (!(await window.isFullscreen())) {
      await window.setFullscreen(true);
    }

    await window.setFocus();
  } catch (error) {
    console.warn("Could not show projector window", error);
  }
};

export const presentOnProjector = async (
  payload: ProjectorPayload,
  options?: { force?: boolean },
) => {
  const shouldEmit = writeState({ kind: "content", payload }, options?.force);
  await showProjector();
  if (!shouldEmit) return;
  await emit(PROJECTOR_CONTENT_EVENT, payload);
};

export const blackProjector = async (options?: { force?: boolean }) => {
  if (!writeState({ kind: "black" }, options?.force)) return;
  await emit(PROJECTOR_BLACK_EVENT);
};

export const clearProjector = async (options?: { force?: boolean }) => {
  if (!writeState({ kind: "clear" }, options?.force)) return;
  await emit(PROJECTOR_CLEAR_EVENT);
};

/**
 * The projector announces that its webview is mounted and visible. The studio
 * answers by re-sending the current slide, which keeps the output in sync even
 * if the window was hidden, reloaded, or moved to a fullscreen space.
 */
export const notifyProjectorReady = () => {
  if (!isTauri()) return;

  void emitTo("main", PROJECTOR_READY_EVENT).catch((error) => {
    console.warn("Could not notify the studio that the projector is ready", error);
  });
};

export const listenForProjectorReady = (onReady: () => void): (() => void) => {
  if (!isTauri()) return () => {};

  let disposed = false;
  let unlisten: UnlistenFn | null = null;

  void listen(PROJECTOR_READY_EVENT, () => onReady()).then((fn) => {
    if (disposed) fn();
    else unlisten = fn;
  });

  return () => {
    disposed = true;
    unlisten?.();
  };
};

/**
 * Subscribes the projector view to native events plus the browser fallbacks
 * used by `npm run dev` outside Tauri.
 */
export const subscribeToProjector = (
  onState: (state: ProjectorState) => void,
): (() => void) => {
  const unlisteners: UnlistenFn[] = [];
  let disposed = false;

  const channel =
    typeof BroadcastChannel !== "undefined"
      ? new BroadcastChannel(PROJECTOR_CHANNEL)
      : null;

  const onChannelMessage = (event: MessageEvent<ProjectorState>) => {
    if (event.data) onState(event.data);
  };

  const onStorage = (event: StorageEvent) => {
    if (event.key !== PROJECTOR_STORAGE_KEY || !event.newValue) return;

    try {
      const parsed = JSON.parse(event.newValue) as ProjectorState;
      if (parsed) onState(parsed);
    } catch {
      // Ignore malformed storage payloads.
    }
  };

  channel?.addEventListener("message", onChannelMessage);
  window.addEventListener("storage", onStorage);

  if (isTauri()) {
    void listen<ProjectorPayload>(PROJECTOR_CONTENT_EVENT, (event) => {
      onState({ kind: "content", payload: event.payload });
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlisteners.push(unlisten);
    });

    void listen<ProjectorVerse>(PROJECTOR_VERSE_EVENT, (event) => {
      onState({
        kind: "content",
        payload: { type: "VERSE", ...event.payload },
      });
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlisteners.push(unlisten);
    });

    void listen(PROJECTOR_BLACK_EVENT, () => {
      onState({ kind: "black" });
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlisteners.push(unlisten);
    });

    void listen(PROJECTOR_CLEAR_EVENT, () => {
      onState({ kind: "clear" });
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlisteners.push(unlisten);
    });
  }

  return () => {
    disposed = true;
    channel?.removeEventListener("message", onChannelMessage);
    channel?.close();
    window.removeEventListener("storage", onStorage);
    unlisteners.forEach((unlisten) => unlisten());
  };
};

/**
 * Subscribes the projector to background changes sent by the studio. Storage
 * events cover the browser preview, and the native event covers Tauri.
 */
export const subscribeToProjectorBackground = (
  onBackground: (background: ProjectorBackground) => void,
): (() => void) => {
  const unlisteners: UnlistenFn[] = [];
  let disposed = false;

  const onStorage = (event: StorageEvent) => {
    if (event.key !== PROJECTOR_BACKGROUND_STORAGE_KEY || !event.newValue) {
      return;
    }
    try {
      const parsed = JSON.parse(event.newValue) as unknown;
      if (isBackground(parsed)) onBackground(parsed);
    } catch {
      // Ignore malformed storage payloads.
    }
  };

  window.addEventListener("storage", onStorage);

  if (isTauri()) {
    void listen<ProjectorBackground>(PROJECTOR_BACKGROUND_EVENT, (event) => {
      if (isBackground(event.payload)) onBackground(event.payload);
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlisteners.push(unlisten);
    });
  }

  return () => {
    disposed = true;
    window.removeEventListener("storage", onStorage);
    unlisteners.forEach((unlisten) => unlisten());
  };
};
