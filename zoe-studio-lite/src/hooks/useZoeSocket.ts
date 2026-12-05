import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TranscriptChunk } from "@/data/bible";

export const ZOE_SOCKET_URL = "ws://127.0.0.1:17893";
const RECONNECT_DELAY_MS = 1000;
const MAX_SETTLED_CHUNKS = 200;

export type ZoeSocketStatus = "connecting" | "open" | "closed";

export type ZoeDetectionMessage = {
  type: "DETECTION";
  reference?: string | null;
  confidence?: number;
  raw?: string;
  passed?: boolean;
  kind?: string;
  source?: string;
  matched_text?: string;
};

export type BibleConfigMessage = {
  type: "BIBLE_CONFIG";
  translation?: string;
  ready?: boolean;
  verses?: number;
};

export type DeepseekConfigMessage = {
  type: "DEEPSEEK_CONFIG";
  enabled?: boolean;
  hasKey?: boolean;
  model?: string;
};

export type ZoeDetectionPendingMessage = {
  type: "DETECTION_PENDING";
  raw?: string;
  source?: string;
};

export type ZoeDetectionCancelledMessage = {
  type: "DETECTION_CANCELLED";
  raw?: string;
};

export type ZoeDetectionCorrectionMessage = {
  type: "DETECTION_CORRECTION";
  previous?: string | null;
  reference?: string | null;
  confidence?: number;
  passed?: boolean;
  kind?: string;
  source?: string;
  matched_text?: string;
  raw?: string;
};

type ZoeSocketMessage =
  | { type: "TRANSCRIPT_LIVE"; text?: string }
  | { type: "TRANSCRIPT_SETTLED"; text?: string }
  | ZoeDetectionMessage
  | ZoeDetectionPendingMessage
  | ZoeDetectionCancelledMessage
  | ZoeDetectionCorrectionMessage
  | DeepseekConfigMessage
  | BibleConfigMessage
  | { type: "AI_STATE"; listening?: boolean };

type UseZoeSocketOptions = {
  url?: string;
  onDetection?: (message: ZoeDetectionMessage) => void;
  onDetectionPending?: (message: ZoeDetectionPendingMessage) => void;
  onDetectionCancelled?: (message: ZoeDetectionCancelledMessage) => void;
  onDetectionCorrection?: (message: ZoeDetectionCorrectionMessage) => void;
  deepseekApiKey?: string;
  deepseekEnabled?: boolean;
  deepseekClearKey?: boolean;
  translationId?: string;
};

type UseZoeSocketResult = {
  status: ZoeSocketStatus;
  connected: boolean;
  listening: boolean;
  chunks: TranscriptChunk[];
  liveText: string;
  settledCount: number;
  deepseekStatus: DeepseekConfigMessage | null;
  bibleStatus: BibleConfigMessage | null;
  sendCommand: (command: "START_LISTENING" | "STOP_LISTENING") => boolean;
  sendDeepseekConfig: (
    apiKey: string,
    enabled: boolean,
    clearKey?: boolean,
  ) => boolean;
  sendBibleConfig: (translationId: string) => boolean;
  clearTranscript: () => void;
};

const clockTime = () =>
  new Date().toLocaleTimeString("en-US", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

export function useZoeSocket({
  url = ZOE_SOCKET_URL,
  onDetection,
  onDetectionPending,
  onDetectionCancelled,
  onDetectionCorrection,
  deepseekApiKey = "",
  deepseekEnabled = true,
  deepseekClearKey = false,
  translationId = "",
}: UseZoeSocketOptions = {}): UseZoeSocketResult {
  const [status, setStatus] = useState<ZoeSocketStatus>("connecting");
  const [listening, setListening] = useState(false);
  const [settled, setSettled] = useState<TranscriptChunk[]>([]);
  const [liveText, setLiveText] = useState("");
  const [liveTime, setLiveTime] = useState(clockTime);
  const [deepseekStatus, setDeepseekStatus] =
    useState<DeepseekConfigMessage | null>(null);
  const [bibleStatus, setBibleStatus] = useState<BibleConfigMessage | null>(
    null,
  );

  const socketRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const sequenceRef = useRef(0);
  const onDetectionRef = useRef(onDetection);
  const onDetectionPendingRef = useRef(onDetectionPending);
  const onDetectionCancelledRef = useRef(onDetectionCancelled);
  const onDetectionCorrectionRef = useRef(onDetectionCorrection);

  useEffect(() => {
    onDetectionRef.current = onDetection;
    onDetectionPendingRef.current = onDetectionPending;
    onDetectionCancelledRef.current = onDetectionCancelled;
    onDetectionCorrectionRef.current = onDetectionCorrection;
  }, [
    onDetection,
    onDetectionCancelled,
    onDetectionCorrection,
    onDetectionPending,
  ]);

  const handleMessage = useCallback((raw: string) => {
    let message: ZoeSocketMessage | null = null;
    try {
      message = JSON.parse(raw) as ZoeSocketMessage;
    } catch {
      return;
    }
    if (!message || typeof message !== "object" || !("type" in message)) return;

    switch (message.type) {
      case "TRANSCRIPT_LIVE": {
        const text = typeof message.text === "string" ? message.text.trim() : "";
        setLiveText(text);
        if (text) setLiveTime(clockTime());
        return;
      }
      case "TRANSCRIPT_SETTLED": {
        const text = typeof message.text === "string" ? message.text.trim() : "";
        setLiveText("");
        if (!text) return;
        sequenceRef.current += 1;
        const chunk: TranscriptChunk = {
          id: `zoe-settled-${sequenceRef.current}`,
          time: clockTime(),
          text,
          settled: true,
        };
        setSettled((current) =>
          [...current, chunk].slice(-MAX_SETTLED_CHUNKS),
        );
        return;
      }
      case "DETECTION": {
        onDetectionRef.current?.(message);
        return;
      }
      case "DETECTION_PENDING": {
        onDetectionPendingRef.current?.(message);
        return;
      }
      case "DETECTION_CANCELLED": {
        onDetectionCancelledRef.current?.(message);
        return;
      }
      case "DETECTION_CORRECTION": {
        onDetectionCorrectionRef.current?.(message);
        return;
      }
      case "AI_STATE": {
        setListening(Boolean(message.listening));
        return;
      }
      case "DEEPSEEK_CONFIG": {
        setDeepseekStatus(message);
        return;
      }
      case "BIBLE_CONFIG": {
        setBibleStatus(message);
        return;
      }
      default:
        return;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;

    const scheduleReconnect = () => {
      if (!mountedRef.current || reconnectRef.current !== null) return;
      reconnectRef.current = window.setTimeout(() => {
        reconnectRef.current = null;
        connect();
      }, RECONNECT_DELAY_MS);
    };

    const connect = () => {
      if (!mountedRef.current) return;

      if (
        socketRef.current &&
        (socketRef.current.readyState === WebSocket.OPEN ||
          socketRef.current.readyState === WebSocket.CONNECTING)
      ) {
        return;
      }

      setStatus("connecting");

      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch {
        setStatus("closed");
        scheduleReconnect();
        return;
      }

      socketRef.current = socket;

      socket.onopen = () => {
        if (!mountedRef.current || socketRef.current !== socket) return;
        // The config effect below pushes the current AI settings whenever the
        // status flips to "open", so reconnects are covered too.
        setStatus("open");
      };

      socket.onmessage = (event) => {
        if (!mountedRef.current || socketRef.current !== socket) return;
        if (typeof event.data === "string") handleMessage(event.data);
      };

      socket.onerror = () => {
        // onclose runs next and drives the reconnect loop.
      };

      socket.onclose = () => {
        if (socketRef.current !== socket) return;
        socketRef.current = null;
        if (!mountedRef.current) return;
        setStatus("closed");
        setListening(false);
        scheduleReconnect();
      };
    };

    connect();

    return () => {
      mountedRef.current = false;
      if (reconnectRef.current !== null) {
        window.clearTimeout(reconnectRef.current);
        reconnectRef.current = null;
      }
      const socket = socketRef.current;
      socketRef.current = null;
      socket?.close();
    };
  }, [url, handleMessage]);

  const sendCommand = useCallback(
    (command: "START_LISTENING" | "STOP_LISTENING") => {
      const socket = socketRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN) return false;

      try {
        socket.send(JSON.stringify({ command }));
      } catch {
        return false;
      }

      // Optimistic toggle; the engine's AI_STATE message is authoritative.
      setListening(command === "START_LISTENING");
      return true;
    },
    [],
  );

  const sendDeepseekConfig = useCallback(
    (apiKey: string, enabled: boolean, clearKey = false) => {
      const socket = socketRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN) return false;

      const payload: Record<string, unknown> = {
        command: "SET_DEEPSEEK_CONFIG",
        useLlmFallback: enabled,
      };
      // An empty field with no explicit clear means "leave the engine's
      // current key alone", so a DEEPSEEK_API_KEY from the environment is
      // not wiped out on every connect.
      if (apiKey) payload.apiKey = apiKey;
      if (clearKey) payload.clearApiKey = true;

      try {
        socket.send(JSON.stringify(payload));
      } catch {
        return false;
      }
      return true;
    },
    [],
  );

  // Send changes immediately while connected. The onopen handler covers the
  // initial connection, so this only matters when the user edits settings.
  useEffect(() => {
    if (status !== "open") return;
    sendDeepseekConfig(deepseekApiKey, deepseekEnabled, deepseekClearKey);
  }, [
    deepseekApiKey,
    deepseekEnabled,
    deepseekClearKey,
    sendDeepseekConfig,
    status,
  ]);

  const sendBibleConfig = useCallback((translation: string) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    if (!translation) return false;

    try {
      socket.send(
        JSON.stringify({
          command: "SET_BIBLE_CONFIG",
          translationId: translation,
        }),
      );
    } catch {
      return false;
    }
    return true;
  }, []);

  // Keep the engine's paraphrase index aligned with the visible translation.
  useEffect(() => {
    if (status !== "open" || !translationId) return;
    sendBibleConfig(translationId);
  }, [sendBibleConfig, status, translationId]);

  const clearTranscript = useCallback(() => {
    setSettled([]);
    setLiveText("");
  }, []);

  const chunks = useMemo(() => {
    if (!liveText.trim()) return settled;
    return [
      ...settled,
      {
        id: "zoe-live",
        time: liveTime,
        text: liveText,
        settled: false,
      },
    ];
  }, [settled, liveText, liveTime]);

  return {
    status,
    connected: status === "open",
    listening,
    chunks,
    liveText,
    settledCount: settled.length,
    deepseekStatus,
    bibleStatus,
    sendCommand,
    sendDeepseekConfig,
    sendBibleConfig,
    clearTranscript,
  };
}
