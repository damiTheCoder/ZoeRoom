import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Public, browser-safe Supabase credentials for the congregation live bridge.
 * Set them at build time (Vite only exposes `VITE_*` variables):
 *
 *   VITE_SUPABASE_URL=https://<project-ref>.supabase.co
 *   VITE_SUPABASE_ANON_KEY=<publishable anon key>
 *
 * When either value is missing the bridge disables itself, so the desktop app
 * keeps working without a Supabase project.
 */
const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL ?? "").trim();
const SUPABASE_ANON_KEY = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? "").trim();

export const LIVE_CHANNEL = "service-live";

export const isLiveBridgeConfigured =
  SUPABASE_URL.length > 0 && SUPABASE_ANON_KEY.length > 0;

let client: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient | null {
  if (!isLiveBridgeConfigured) return null;
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
      realtime: { params: { eventsPerSecond: 20 } },
    });
  }
  return client;
}
