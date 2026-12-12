import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";

import {
  getSupabaseClient,
  isLiveBridgeConfigured,
} from "@/lib/supabase";

export type LiveBroadcastMessage =
  | { type: "VERSE"; reference: string; text: string; translation?: string }
  | { type: "TRANSCRIPT"; text: string }
  | { type: "CLEAR" };

const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** Four-character room code, e.g. `K7QM`. Avoids look-alike characters. */
export function generateRoomCode(): string {
  let code = "";
  for (let index = 0; index < 4; index += 1) {
    code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  }
  return code;
}

export function roomChannelName(roomCode: string) {
  return `service-live-${roomCode.trim().toUpperCase()}`;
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

  return {
    configured: isLiveBridgeConfigured,
    connected,
    send,
    broadcastVerse,
    broadcastTranscript,
    broadcastClear,
  };
}
