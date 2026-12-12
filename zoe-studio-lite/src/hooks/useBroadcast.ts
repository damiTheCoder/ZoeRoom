import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";

import {
  getSupabaseClient,
  isLiveBridgeConfigured,
  LIVE_CHANNEL,
} from "@/lib/supabase";

export type LiveBroadcastMessage =
  | { type: "VERSE"; reference: string; text: string; translation?: string }
  | { type: "TRANSCRIPT"; text: string }
  | { type: "CLEAR" };

/**
 * Publishes ephemeral live-service updates on the public `service-live`
 * Broadcast channel. Phones join the same channel with the anon key.
 */
export function useBroadcast() {
  const channelRef = useRef<RealtimeChannel | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const client = getSupabaseClient();
    if (!client) return;

    const channel = client.channel(LIVE_CHANNEL, {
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
  }, []);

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
    (verse: { book: string; chapter: number; verse: number; text: string }, translation?: string) => {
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
