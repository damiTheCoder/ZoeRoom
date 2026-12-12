import { useCallback, useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

export type SubscriptionStatus = "active" | "trial" | "expired";

export type SubscriptionState = {
  status: SubscriptionStatus;
  trialStartDate: string;
  isSubscribed: boolean;
  renewsOn: string | null;
  daysRemaining: number;
};

const TRIAL_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const TRIAL_KEY = "literoom:trial-start";
const SUBSCRIBED_KEY = "literoom:is-subscribed";
const RENEWS_KEY = "literoom:renews-on";

function isoDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

function readBrowserState(): SubscriptionState {
  const now = Date.now();
  let start = "";
  let subscribed = false;
  let renewsOn: string | null = null;

  try {
    start = localStorage.getItem(TRIAL_KEY) ?? "";
    if (!start || Number.isNaN(new Date(start).getTime())) {
      start = new Date(now).toISOString();
      localStorage.setItem(TRIAL_KEY, start);
    }
    subscribed = localStorage.getItem(SUBSCRIBED_KEY) === "true";
    renewsOn = localStorage.getItem(RENEWS_KEY);
  } catch {
    // Storage can be unavailable; the session still gets a fresh trial.
    start = new Date(now).toISOString();
  }

  const daysUsed = Math.max(
    0,
    Math.floor((now - new Date(start).getTime()) / DAY_MS),
  );
  const daysRemaining = Math.max(0, TRIAL_DAYS - daysUsed);
  const status: SubscriptionStatus = subscribed
    ? "active"
    : daysRemaining > 0
      ? "trial"
      : "expired";

  if (subscribed && !renewsOn) {
    renewsOn = isoDate(new Date(now + 30 * DAY_MS));
    try {
      localStorage.setItem(RENEWS_KEY, renewsOn);
    } catch {
      // Ignore; the date is still shown for this session.
    }
  }

  return {
    status,
    trialStartDate: start,
    isSubscribed: subscribed,
    renewsOn: subscribed ? renewsOn : null,
    daysRemaining,
  };
}

export function useSubscription() {
  const [state, setState] = useState<SubscriptionState | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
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

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { state, loading, refresh };
}
