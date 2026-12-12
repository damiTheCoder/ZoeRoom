import { useCallback, useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

export type WalletState = {
  purchasedMinutes: number;
  usedMinutes: number;
  remainingMinutes: number;
};

/** Prepaid AI credit, persisted in SQLite and deducted while recording. */
export function useWallet() {
  const [wallet, setWallet] = useState<WalletState | null>(null);

  const refresh = useCallback(async () => {
    if (!isTauri()) return;
    try {
      setWallet(await invoke<WalletState>("get_wallet_state"));
    } catch {
      // Leave the last known balance in place if the database is busy.
    }
  }, []);

  const consumeMinute = useCallback(async () => {
    if (!isTauri()) return null;
    try {
      const next = await invoke<WalletState>("consume_wallet_minute");
      setWallet(next);
      return next;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { wallet, refresh, consumeMinute };
}
