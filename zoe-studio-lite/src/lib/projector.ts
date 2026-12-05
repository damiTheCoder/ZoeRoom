import { isTauri } from "@tauri-apps/api/core";
import { emitTo, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";

export const PROJECTOR_LABEL = "projector";
export const PROJECTOR_VERSE_EVENT = "push_verse";
export const PROJECTOR_BLACK_EVENT = "black_screen";
export const PROJECTOR_CLEAR_EVENT = "clear_screen";
export const PROJECTOR_READY_EVENT = "projector_ready";
export const PROJECTOR_STORAGE_KEY = "zoe:projector-state";
export const PROJECTOR_CHANNEL = "zoe-projector";

export type ProjectorVerse = {
  reference: string;
  text: string;
  translation: string;
};

export type ProjectorState =
  | { kind: "verse"; verse: ProjectorVerse }
  | { kind: "black" }
  | { kind: "clear" };

let outboundChannel: BroadcastChannel | null = null;

const getOutboundChannel = () => {
  if (typeof BroadcastChannel === "undefined") return null;
  if (!outboundChannel) {
    outboundChannel = new BroadcastChannel(PROJECTOR_CHANNEL);
  }
  return outboundChannel;
};

const writeState = (state: ProjectorState) => {
  try {
    localStorage.setItem(PROJECTOR_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // localStorage can be unavailable in restricted contexts.
  }

  try {
    getOutboundChannel()?.postMessage(state);
  } catch {
    // BroadcastChannel is a best-effort fallback for the browser preview.
  }
};

export const readProjectorState = (): ProjectorState | null => {
  try {
    const raw = localStorage.getItem(PROJECTOR_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as ProjectorState;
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

export const presentOnProjector = async (verse: ProjectorVerse) => {
  writeState({ kind: "verse", verse });
  await showProjector();
  await emit(PROJECTOR_VERSE_EVENT, verse);
};

export const blackProjector = async () => {
  writeState({ kind: "black" });
  await emit(PROJECTOR_BLACK_EVENT);
};

export const clearProjector = async () => {
  writeState({ kind: "clear" });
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
      onState(JSON.parse(event.newValue) as ProjectorState);
    } catch {
      // Ignore malformed storage payloads.
    }
  };

  channel?.addEventListener("message", onChannelMessage);
  window.addEventListener("storage", onStorage);

  if (isTauri()) {
    void listen<ProjectorVerse>(PROJECTOR_VERSE_EVENT, (event) => {
      onState({ kind: "verse", verse: event.payload });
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
