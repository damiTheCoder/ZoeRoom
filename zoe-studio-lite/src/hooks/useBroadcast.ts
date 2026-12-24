import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";

import {
  getSupabaseClient,
  isLiveBridgeConfigured,
} from "@/lib/supabase";

export type LiveBroadcastMessage =
  | { type: "VERSE"; reference: string; text: string; translation?: string }
  | { type: "TRANSCRIPT"; text: string }
  | { type: "RECORDING"; active: boolean }
  | { type: "CLEAR" };

const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const SERVICE_ROOM_KEY = "literoom:service-room-code";
const ROOM_PATTERN = /^[A-Z0-9]{4}$/;
export const LIVE_ROOM_ORIGIN = "https://zoe-landing-kappa.vercel.app";

/** Four-character room code, e.g. `K7QM`. Avoids look-alike characters. */
export function generateRoomCode(): string {
  let code = "";
  for (let index = 0; index < 4; index += 1) {
    code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  }
  return code;
}

let fallbackServiceRoomCode: string | null = null;

/**
 * Return the installation's permanent service room code.
 *
 * The code is generated once and persisted locally, so phones and the live
 * notes page keep pointing at the same room across recordings, stops and app
 * restarts. It is only replaced if the stored value is missing or malformed.
 */
export function getOrCreateServiceRoomCode(): string {
  try {
    const saved = (localStorage.getItem(SERVICE_ROOM_KEY) ?? "")
      .trim()
      .toUpperCase();
    if (ROOM_PATTERN.test(saved)) return saved;
  } catch {
    // Fall through to the in-memory/session code.
  }
  if (!fallbackServiceRoomCode || !ROOM_PATTERN.test(fallbackServiceRoomCode)) {
    fallbackServiceRoomCode = generateRoomCode();
  }
  try {
    localStorage.setItem(SERVICE_ROOM_KEY, fallbackServiceRoomCode);
  } catch {
    // The code still stays stable for this app session.
  }
  return fallbackServiceRoomCode;
}

export function roomChannelName(roomCode: string) {
  return `service-live-${roomCode.trim().toUpperCase()}`;
}

export function liveRoomUrl(roomCode: string) {
  return `${LIVE_ROOM_ORIGIN}/live?room=${encodeURIComponent(
    roomCode.trim().toUpperCase(),
  )}`;
}

/**
 * Publishes ephemeral live-service updates on the room's Broadcast channel.
 * Each recording session gets its own room so congregations never overlap.
 */
export function useBroadcast(roomCode: string | null) {
  const channelRef = useRef<RealtimeChannel | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const client = getSupabaseClient();
    const room = roomCode?.trim().toUpperCase() ?? "";
    if (!client || room.length === 0) return;

    setConnected(false);
    const channel = client.channel(roomChannelName(room), {
      config: { broadcast: { self: false, ack: true } },
    });

    channel.subscribe((status) => {
      setConnected(status === "SUBSCRIBED");
    });

    channelRef.current = channel;

    return () => {
      channelRef.current = null;
      setConnected(false);
      void client.removeChannel(channel);
    };
  }, [roomCode]);

  const send = useCallback((message: LiveBroadcastMessage) => {
    const channel = channelRef.current;
    if (!channel) return;
    void channel.send({
      type: "broadcast",
      event: "message",
      payload: message,
    });
  }, []);

  const broadcastVerse = useCallback(
    (
      verse: { book: string; chapter: number; verse: number; text: string },
      translation?: string,
    ) => {
      send({
        type: "VERSE",
        reference: `${verse.book} ${verse.chapter}:${verse.verse}`,
        text: verse.text,
        ...(translation ? { translation } : {}),
      });
    },
    [send],
  );

  const broadcastTranscript = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      send({ type: "TRANSCRIPT", text: trimmed });
    },
    [send],
  );

  const broadcastClear = useCallback(() => send({ type: "CLEAR" }), [send]);

  const broadcastRecording = useCallback(
    (active: boolean) => send({ type: "RECORDING", active }),
    [send],
  );

  return {
    configured: isLiveBridgeConfigured,
    connected,
    send,
    broadcastVerse,
    broadcastTranscript,
    broadcastRecording,
    broadcastClear,
  };
}
