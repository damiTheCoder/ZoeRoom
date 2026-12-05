import { useCallback, useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

export type InstalledTranslation = {
  id: string;
  name: string;
  shortName: string;
  language: string;
  verseCount: number;
  installedAt?: string | null;
};

type UseVersionsResult = {
  installed: InstalledTranslation[];
  loading: boolean;
  error: string | null;
  refreshInstalled: () => Promise<void>;
};

export function useVersions(): UseVersionsResult {
  const [installed, setInstalled] = useState<InstalledTranslation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refreshInstalled = useCallback(async () => {
    if (!isTauri()) {
      setInstalled([]);
      setLoading(false);
      setError("The Bible library is available in the desktop app.");
      return;
    }

    setLoading(true);
    try {
      const rows = await invoke<InstalledTranslation[]>(
        "list_installed_translations",
      );
      setInstalled(rows);
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshInstalled();
  }, [refreshInstalled]);

  return { installed, loading, error, refreshInstalled };
}
