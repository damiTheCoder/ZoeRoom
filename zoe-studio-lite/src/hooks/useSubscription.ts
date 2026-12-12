import { useCallback, useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

import { IS_CHURCH_EDITION } from "@/lib/edition";

export type SubscriptionStatus = "active" | "trial" | "expired";

export type SubscriptionState = {
  status: SubscriptionStatus;
  trialStartDate: string;
  isSubscribed: boolean;
  renewsOn: string | null;
  daysRemaining: number;
  email: string | null;
  expiresAt: string | null;
  subscriptionDaysRemaining: number;
};

export type ActivationResult =
  | { ok: true; expiresAt: string }
  | { ok: false; reason: "email_mismatch" | "token_expired" | "token_invalid" };

// Church Edition installs never trial, expire, or lock. This state is reported
// regardless of the local database so the app always stays unlocked.
const CHURCH_STATE: SubscriptionState = {
  status: "active",
  trialStartDate: "",
  isSubscribed: true,
  renewsOn: null,
  daysRemaining: 0,
  email: null,
  expiresAt: null,
  subscriptionDaysRemaining: 0,
};

const TRIAL_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const TRIAL_KEY = "literoom:trial-start";
const EMAIL_KEY = "literoom:email";
const EXPIRES_KEY = "literoom:expires-at";

function readBrowserState(): SubscriptionState {
  const now = Date.now();
  let start = "";
  let email: string | null = null;
  let expiresAtMs: number | null = null;

  try {
    start = localStorage.getItem(TRIAL_KEY) ?? "";
    if (!start || Number.isNaN(new Date(start).getTime())) {
      start = new Date(now).toISOString();
      localStorage.setItem(TRIAL_KEY, start);
    }
    email = localStorage.getItem(EMAIL_KEY);
    const stored = localStorage.getItem(EXPIRES_KEY);
    expiresAtMs = stored ? Number(stored) : null;
    if (expiresAtMs !== null && Number.isNaN(expiresAtMs)) expiresAtMs = null;
  } catch {
    // Storage can be unavailable; the session still gets a fresh trial.
    start = new Date(now).toISOString();
  }

  const isSubscribed = expiresAtMs !== null && expiresAtMs > now;
  const daysUsed = Math.max(
    0,
    Math.floor((now - new Date(start).getTime()) / DAY_MS),
  );
  const daysRemaining = Math.max(0, TRIAL_DAYS - daysUsed);
  const status: SubscriptionStatus = isSubscribed
    ? "active"
    : daysRemaining > 0
      ? "trial"
      : "expired";

  const expiresAt =
    expiresAtMs !== null ? new Date(expiresAtMs).toISOString() : null;

  return {
    status,
    trialStartDate: start,
    isSubscribed,
    renewsOn: isSubscribed ? expiresAt : null,
    daysRemaining,
    email: email && email.length > 0 ? email : null,
    expiresAt,
    subscriptionDaysRemaining: isSubscribed
      ? Math.max(0, Math.ceil((expiresAtMs! - now) / DAY_MS))
      : 0,
  };
}

function decodeTokenPayload(token: string) {
  const cleaned = token.replace(/\s+/g, "");
  let base64 = cleaned.replace(/-/g, "+").replace(/_/g, "/");
  while (base64.length % 4 !== 0) base64 += "=";
  const binary = atob(base64);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as {
    email?: string;
    expires_at?: number;
    sig?: string;
  };
}

/**
 * Browser-preview activation. The desktop build verifies the HMAC in Rust;
 * this path only keeps the UI testable without a Tauri shell.
 */
function activateInBrowser(token: string, email: string): ActivationResult {
  let payload: ReturnType<typeof decodeTokenPayload>;
  try {
    payload = decodeTokenPayload(token);
  } catch {
    return { ok: false, reason: "token_invalid" };
  }

  if (
    typeof payload.expires_at !== "number" ||
    payload.expires_at <= Date.now()
  ) {
    return { ok: false, reason: "token_expired" };
  }
  if (
    !payload.email ||
    payload.email.trim().toLowerCase() !== email.trim().toLowerCase()
  ) {
    return { ok: false, reason: "email_mismatch" };
  }

  const expiresAtMs = payload.expires_at;
  try {
    localStorage.setItem(EMAIL_KEY, email.trim().toLowerCase());
    localStorage.setItem(EXPIRES_KEY, String(expiresAtMs));
  } catch {
    // The in-memory state still unlocks this session.
  }
  return { ok: true, expiresAt: new Date(expiresAtMs).toISOString() };
}

export function useSubscription() {
  const [state, setState] = useState<SubscriptionState | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    if (IS_CHURCH_EDITION) {
      setState(CHURCH_STATE);
      setLoading(false);
      return;
    }
    if (isTauri()) {
      try {
        const value = await invoke<SubscriptionState>(
          "get_subscription_state",
        );
        setState(value);
        setLoading(false);
        return;
      } catch {
        // Fall back to localStorage below (for example in a browser preview).
      }
    }

    setState(readBrowserState());
    setLoading(false);
  }, []);

  const saveEmail = useCallback(async (email: string) => {
    if (IS_CHURCH_EDITION) return;
    const normalized = email.trim().toLowerCase();
    try {
      localStorage.setItem(EMAIL_KEY, normalized);
    } catch {
      // Ignore storage failures; the field still holds the value.
    }
    if (isTauri()) {
      try {
        await invoke("set_subscription_email", { email: normalized });
      } catch {
        // A stale email is recoverable; keep typing.
      }
    }
  }, []);

  const activate = useCallback(
    async (token: string, email: string): Promise<ActivationResult> => {
      if (IS_CHURCH_EDITION) {
        return { ok: true, expiresAt: new Date().toISOString() };
      }
      const normalized = email.trim().toLowerCase();

      if (isTauri()) {
        try {
          const value = await invoke<SubscriptionState>(
            "activate_subscription",
            { token, email: normalized },
          );
          setState(value);
          return {
            ok: true,
            expiresAt: value.expiresAt ?? new Date().toISOString(),
          };
        } catch (error) {
          const reason = String(error);
          if (
            reason === "email_mismatch" ||
            reason === "token_expired" ||
            reason === "token_invalid"
          ) {
            return { ok: false, reason };
          }
          return { ok: false, reason: "token_invalid" };
        }
      }

      const result = activateInBrowser(token, normalized);
      if (result.ok) {
        setState(readBrowserState());
      }
      return result;
    },
    [],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { state, loading, refresh, saveEmail, activate };
}
