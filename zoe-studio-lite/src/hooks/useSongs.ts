import { useCallback, useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Song, SongDraft } from "@/data/media";

const STORAGE_KEY = "zoe:songs";

const errorMessage = (reason: unknown) =>
  reason instanceof Error ? reason.message : String(reason);

const isSong = (value: unknown): value is Song => {
  if (!value || typeof value !== "object") return false;
  const song = value as Partial<Song>;
  return (
    typeof song.id === "number" &&
    typeof song.title === "string" &&
    typeof song.author === "string" &&
    typeof song.lyrics === "string"
  );
};

const readLocalSongs = (): Song[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isSong) : [];
  } catch {
    return [];
  }
};

const writeLocalSongs = (songs: Song[]) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(songs));
  } catch {
    // localStorage is best-effort in browser preview mode.
  }
};

export function useSongs() {
  const [songs, setSongs] = useState<Song[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isTauri()) {
      setSongs(readLocalSongs());
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const rows = await invoke<Song[]>("get_all_songs");
      setSongs(rows);
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const createSong = useCallback(async (draft: SongDraft): Promise<Song> => {
    if (!isTauri()) {
      const song: Song = { id: Date.now(), ...draft };
      setSongs((current) => {
        const next = [...current, song].sort((a, b) =>
          a.title.localeCompare(b.title),
        );
        writeLocalSongs(next);
        return next;
      });
      return song;
    }

    const song = await invoke<Song>("create_song", {
      title: draft.title,
      author: draft.author,
      lyrics: draft.lyrics,
    }).catch((reason) => {
      setError(errorMessage(reason));
      throw reason;
    });
    setSongs((current) =>
      [...current, song].sort((a, b) => a.title.localeCompare(b.title)),
    );
    setError(null);
    return song;
  }, []);

  const updateSong = useCallback(
    async (id: number, draft: SongDraft): Promise<void> => {
      if (!isTauri()) {
        setSongs((current) => {
          const next = current
            .map((song) => (song.id === id ? { ...song, ...draft } : song))
            .sort((a, b) => a.title.localeCompare(b.title));
          writeLocalSongs(next);
          return next;
        });
        return;
      }

      await invoke("update_song", {
        id,
        title: draft.title,
        author: draft.author,
        lyrics: draft.lyrics,
      }).catch((reason) => {
        setError(errorMessage(reason));
        throw reason;
      });
      setSongs((current) =>
        current
          .map((song) => (song.id === id ? { ...song, ...draft } : song))
          .sort((a, b) => a.title.localeCompare(b.title)),
      );
      setError(null);
    },
    [],
  );

  const deleteSong = useCallback(async (id: number): Promise<void> => {
    if (!isTauri()) {
      setSongs((current) => {
        const next = current.filter((song) => song.id !== id);
        writeLocalSongs(next);
        return next;
      });
      return;
    }

    await invoke("delete_song", { id }).catch((reason) => {
      setError(errorMessage(reason));
      throw reason;
    });
    setSongs((current) => current.filter((song) => song.id !== id));
    setError(null);
  }, []);

  return {
    songs,
    setSongs,
    loading,
    error,
    refresh,
    createSong,
    updateSong,
    deleteSong,
  };
}
