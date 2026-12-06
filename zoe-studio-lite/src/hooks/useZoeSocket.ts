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

export type ZoeRecordingStartedMessage = {
  type: "RECORDING_STARTED";
  path?: string;
};

export type ZoeAudioSavedMessage = {
  type: "AUDIO_SAVED";
  path?: string;
  duration?: number;
  frames?: number;
};

export type ZoeRecordingErrorMessage = {
  type: "RECORDING_ERROR";
  message?: string;
};

export type ZoeTranscriptionStartedMessage = {
  type: "TRANSCRIPTION_STARTED";
  path?: string;
};

export type ZoeTranscriptionDoneMessage = {
  type: "TRANSCRIPTION_DONE";
  text?: string;
};

export type ZoeTranscriptionErrorMessage = {
  type: "TRANSCRIPTION_ERROR";
  message?: string;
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
  translation?: string;
};

type ZoeSocketMessage =
  | { type: "TRANSCRIPT_LIVE"; text?: string }
  | { type: "TRANSCRIPT_SETTLED"; text?: string }
  | ZoeDetectionMessage
  | ZoeDetectionCorrectionMessage
  | ZoeSessionSummaryMessage
  | ZoeRecordingStartedMessage
  | ZoeAudioSavedMessage
  | ZoeRecordingErrorMessage
  | ZoeTranscriptionStartedMessage
  | ZoeTranscriptionDoneMessage
  | ZoeTranscriptionErrorMessage
  | BibleConfigMessage
  | { type: "AI_STATE"; listening?: boolean };

type ZoeCommand =
  | "START_LISTENING"
  | "STOP_LISTENING"
  | "START_RECORDING"
  | "STOP_RECORDING"
  | "TRANSCRIBE_AUDIO";

type UseZoeSocketOptions = {
  url?: string;
  onDetection?: (message: ZoeDetectionMessage) => void;
  onDetectionCorrection?: (message: ZoeDetectionCorrectionMessage) => void;
  onSessionSummary?: (message: ZoeSessionSummaryMessage) => void;
  translationId?: string;
};

type UseZoeSocketResult = {
  status: ZoeSocketStatus;
  connected: boolean;
  listening: boolean;
  recording: boolean;
  recordingStarting: boolean;
  hasRecording: boolean;
  isTranscribing: boolean;
  audioPath: string | null;
  recordingDuration: number | null;
  transcriptionError: string | null;
  chunks: TranscriptChunk[];
  liveText: string;
  settledCount: number;
  bibleStatus: BibleConfigMessage | null;
  sendCommand: (command: ZoeCommand) => boolean;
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
  onDetectionCorrection,
  onSessionSummary,
  translationId = "",
}: UseZoeSocketOptions = {}): UseZoeSocketResult {
  const [status, setStatus] = useState<ZoeSocketStatus>("connecting");
  const [listening, setListening] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordingStarting, setRecordingStarting] = useState(false);
  const [hasRecording, setHasRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [audioPath, setAudioPath] = useState<string | null>(null);
  const [recordingDuration, setRecordingDuration] = useState<number | null>(
    null,
  );
  const [transcriptionError, setTranscriptionError] = useState<string | null>(
    null,
  );
  const [settled, setSettled] = useState<TranscriptChunk[]>([]);
  const [liveText, setLiveText] = useState("");
  const [liveTime, setLiveTime] = useState(clockTime);
  const [bibleStatus, setBibleStatus] = useState<BibleConfigMessage | null>(
    null,
  );

  const socketRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<number | null>(null);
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
      case "DETECTION_CORRECTION": {
        onDetectionCorrectionRef.current?.(message);
        return;
      }
      case "SESSION_SUMMARY": {
        onSessionSummaryRef.current?.(message);
        return;
      }
      case "RECORDING_STARTED": {
        setRecordingStarting(false);
        setRecording(true);
        setTranscriptionError(null);
        if (typeof message.path === "string" && message.path) {
          setAudioPath(message.path);
        }
        return;
      }
      case "AUDIO_SAVED": {
        const duration =
          typeof message.duration === "number" ? message.duration : 0;
        setRecordingStarting(false);
        setRecording(false);
        setRecordingDuration(duration);
        setHasRecording(duration > 0);
        if (typeof message.path === "string" && message.path) {
          setAudioPath(message.path);
        }
        setTranscriptionError(null);
        return;
      }
      case "RECORDING_ERROR": {
        setRecordingStarting(false);
        setRecording(false);
        setTranscriptionError(
          typeof message.message === "string"
            ? message.message
            : "Could not start recording.",
        );
        return;
      }
      case "TRANSCRIPTION_STARTED": {
        setIsTranscribing(true);
        setTranscriptionError(null);
        return;
      }
      case "TRANSCRIPTION_DONE": {
        setIsTranscribing(false);
        return;
      }
      case "TRANSCRIPTION_ERROR": {
        setIsTranscribing(false);
        setTranscriptionError(
          typeof message.message === "string"
            ? message.message
            : "Transcription failed.",
        );
        return;
      }
      case "AI_STATE": {
        const active = Boolean(message.listening);
        setListening(active);
        if (!active) {
          setRecording(false);
          setRecordingStarting(false);
        }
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
        setRecording(false);
        setRecordingStarting(false);
        setIsTranscribing(false);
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
    (command: ZoeCommand) => {
      const socket = socketRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN) return false;

      try {
        socket.send(JSON.stringify({ command }));
      } catch {
        return false;
      }

      // Optimistic UI; the engine's state messages are authoritative.
      if (command === "START_LISTENING") {
        setListening(true);
      } else if (command === "STOP_LISTENING") {
        setListening(false);
        setRecording(false);
        setRecordingStarting(false);
      } else if (command === "START_RECORDING") {
        setRecordingStarting(true);
        setRecording(false);
        setTranscriptionError(null);
      } else if (command === "STOP_RECORDING") {
        setRecording(false);
        setRecordingStarting(false);
        setListening(false);
      } else if (command === "TRANSCRIBE_AUDIO") {
        setIsTranscribing(true);
        setTranscriptionError(null);
      }
      return true;
    },
    [],
  );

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
    recording,
    recordingStarting,
    hasRecording,
    isTranscribing,
    audioPath,
    recordingDuration,
    transcriptionError,
    chunks,
    liveText,
    settledCount: settled.length,
    bibleStatus,
    sendCommand,
    sendBibleConfig,
    clearTranscript,
  };
}
