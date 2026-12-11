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
  /** Full verse payload from the local engine; avoids a UI SQLite lookup. */
  book?: string;
  chapter?: number;
  verse?: number;
  text?: string;
  transcript?: string;
  translation?: string;
};

export type BibleConfigMessage = {
  type: "BIBLE_CONFIG";
  translation?: string;
  ready?: boolean;
  verses?: number;
};

export type ZoeSessionSummaryMessage = {
  type: "SESSION_SUMMARY";
  text?: string;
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
  book?: string;
  chapter?: number;
  verse?: number;
  text?: string;
  transcript?: string;
  translation?: string;
};

type ZoeSocketMessage =
  | { type: "TRANSCRIPT_LIVE"; text?: string }
  | { type: "TRANSCRIPT_SETTLED"; text?: string }
  | { type: "ASR_ERROR"; message?: string }
  | { type: "ASR_STATUS"; message?: string }
  | { type: "ASR_KEY_STATE"; configured?: boolean }
  | { type: "RECORDING_STARTED" }
  | ZoeDetectionMessage
  | ZoeDetectionCorrectionMessage
  | ZoeSessionSummaryMessage
  | BibleConfigMessage
  | { type: "AI_STATE"; listening?: boolean };

type ZoeCommand = "START_LISTENING" | "STOP_LISTENING" | "START_RECORDING" | "STOP_RECORDING";

type UseZoeSocketOptions = {
  url?: string;
  onDetection?: (message: ZoeDetectionMessage) => void;
  onDetectionCorrection?: (message: ZoeDetectionCorrectionMessage) => void;
  onSessionSummary?: (message: ZoeSessionSummaryMessage) => void;
  translationId?: string;
  apiKey?: string;
};

type UseZoeSocketResult = {
  status: ZoeSocketStatus;
  connected: boolean;
  reconnecting: boolean;
  listening: boolean;
  recording: boolean;
  asrStatus: string;
  asrError: string | null;
  chunks: TranscriptChunk[];
  liveText: string;
  settledCount: number;
  bibleStatus: BibleConfigMessage | null;
  sendCommand: (command: ZoeCommand) => boolean;
  setAsrKey: (apiKey: string) => boolean;
  sendBibleConfig: (translationId: string) => boolean;
  clearTranscript: () => void;
  /** Clear transcript/errors and force a brand-new socket connection. */
  refresh: () => void;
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
  onDetectionCorrection,
  onSessionSummary,
  translationId = "",
  apiKey = "",
}: UseZoeSocketOptions = {}): UseZoeSocketResult {
  const [status, setStatus] = useState<ZoeSocketStatus>("connecting");
  const [reconnecting, setReconnecting] = useState(false);
  const [listening, setListening] = useState(false);
  const [recording, setRecording] = useState(false);
  const [asrStatus, setAsrStatus] = useState("");
  const [asrError, setAsrError] = useState<string | null>(null);
  const [settled, setSettled] = useState<TranscriptChunk[]>([]);
  const [liveText, setLiveText] = useState("");
  const [liveTime, setLiveTime] = useState(clockTime);
  const [bibleStatus, setBibleStatus] = useState<BibleConfigMessage | null>(
    null,
  );

  const socketRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<number | null>(null);
  const connectRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef(true);
  const sequenceRef = useRef(0);
  const onDetectionRef = useRef(onDetection);
  const onDetectionCorrectionRef = useRef(onDetectionCorrection);
  const onSessionSummaryRef = useRef(onSessionSummary);

  useEffect(() => {
    onDetectionRef.current = onDetection;
    onDetectionCorrectionRef.current = onDetectionCorrection;
    onSessionSummaryRef.current = onSessionSummary;
  }, [onDetection, onDetectionCorrection, onSessionSummary]);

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
        // Muse partials are cumulative: replace the gray interim text.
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
      case "ASR_ERROR": {
        setAsrError(
          typeof message.message === "string"
            ? message.message
            : "Muse live transcription is unavailable.",
        );
        setAsrStatus("");
        setListening(false);
        setRecording(false);
        setLiveText("");
        return;
      }
      case "ASR_STATUS": {
        setAsrStatus(
          typeof message.message === "string" ? message.message : "",
        );
        return;
      }
      case "ASR_KEY_STATE": {
        // A key change starts a clean slate; stale Muse errors are confusing.
        setAsrError(null);
        return;
      }
      case "DETECTION_CORRECTION": {
        onDetectionCorrectionRef.current?.(message);
        return;
      }
      case "SESSION_SUMMARY": {
        onSessionSummaryRef.current?.(message);
        return;
      }
      case "RECORDING_STARTED": {
        setRecording(true);
        setAsrError(null);
        return;
      }
      case "AI_STATE": {
        const active = Boolean(message.listening);
        setListening(active);
        if (!active) setRecording(false);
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
        setReconnecting(false);
        scheduleReconnect();
        return;
      }

      socketRef.current = socket;

      socket.onopen = () => {
        if (!mountedRef.current || socketRef.current !== socket) return;
        // The config effect below pushes the current AI settings whenever the
        // status flips to "open", so reconnects are covered too.
        setReconnecting(false);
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
        setReconnecting(false);
        setListening(false);
        setRecording(false);
        setAsrStatus("");
        setLiveText("");
        scheduleReconnect();
      };
    };

    connectRef.current = connect;
    connect();

    return () => {
      mountedRef.current = false;
      connectRef.current = null;
      if (reconnectRef.current !== null) {
        window.clearTimeout(reconnectRef.current);
        reconnectRef.current = null;
      }
      const socket = socketRef.current;
      socketRef.current = null;
      socket?.close();
    };
  }, [url, handleMessage]);

  const sendCommand = useCallback((command: ZoeCommand) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;

    try {
      socket.send(JSON.stringify({ command }));
    } catch {
      return false;
    }

    // Optimistic UI; the engine's state messages are authoritative.
    if (command === "START_LISTENING" || command === "START_RECORDING") {
      setAsrError(null);
      setAsrStatus("");
      setListening(true);
      setRecording(true);
    } else if (command === "STOP_LISTENING" || command === "STOP_RECORDING") {
      setListening(false);
      setRecording(false);
      setAsrStatus("");
    }
    return true;
  }, []);

  const setAsrKey = useCallback((key: string) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify({ command: "SET_ASR_KEY", apiKey: key }));
    } catch {
      return false;
    }
    return true;
  }, []);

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

  // Re-send the key on every reconnect so the engine can open a Muse stream.
  // An empty string clears the engine's in-memory key.
  useEffect(() => {
    if (status !== "open") return;
    setAsrKey(apiKey);
  }, [apiKey, setAsrKey, status]);

  // Close the current socket and open a new one immediately. The old socket's
  // onclose is ignored because socketRef no longer points at it, so it cannot
  // schedule a second competing reconnect.
  const forceReconnect = useCallback(() => {
    if (reconnectRef.current !== null) {
      window.clearTimeout(reconnectRef.current);
      reconnectRef.current = null;
    }

    const socket = socketRef.current;
    socketRef.current = null;
    setReconnecting(true);

    if (socket && socket.readyState !== WebSocket.CLOSED) {
      try {
        socket.close();
      } catch {
        // Ignore; a new connection is opened below regardless.
      }
    }

    connectRef.current?.();
  }, []);

  const clearTranscript = useCallback(() => {
    setSettled([]);
    setLiveText("");
  }, []);

  const refresh = useCallback(() => {
    setSettled([]);
    setLiveText("");
    setAsrError(null);
    setAsrStatus("");
    setListening(false);
    setRecording(false);
    forceReconnect();
  }, [forceReconnect]);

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
    reconnecting,
    listening,
    recording,
    asrStatus,
    asrError,
    chunks,
    liveText,
    settledCount: settled.length,
    bibleStatus,
    sendCommand,
    setAsrKey,
    sendBibleConfig,
    clearTranscript,
    refresh,
  };
}
