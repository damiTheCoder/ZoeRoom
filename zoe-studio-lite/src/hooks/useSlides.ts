import { useCallback, useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Slide, SlideDraft } from "@/data/media";

const STORAGE_KEY = "zoe:slides";

const errorMessage = (reason: unknown) =>
  reason instanceof Error ? reason.message : String(reason);

const isSlide = (value: unknown): value is Slide => {
  if (!value || typeof value !== "object") return false;
  const slide = value as Partial<Slide>;
  return (
    typeof slide.id === "number" &&
    typeof slide.title === "string" &&
    typeof slide.content === "string" &&
    typeof slide.backgroundColor === "string"
  );
};

const readLocalSlides = (): Slide[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isSlide) : [];
  } catch {
    return [];
  }
};

const writeLocalSlides = (slides: Slide[]) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(slides));
  } catch {
    // localStorage is best-effort in browser preview mode.
  }
};

export function useSlides() {
  const [slides, setSlides] = useState<Slide[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isTauri()) {
      setSlides(readLocalSlides());
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const rows = await invoke<Slide[]>("get_all_slides");
      setSlides(rows);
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

  const createSlide = useCallback(async (draft: SlideDraft): Promise<Slide> => {
    if (!isTauri()) {
      const slide: Slide = { id: Date.now(), ...draft };
      setSlides((current) => {
        const next = [slide, ...current];
        writeLocalSlides(next);
        return next;
      });
      return slide;
    }

    const slide = await invoke<Slide>("create_slide", {
      title: draft.title,
      content: draft.content,
      backgroundColor: draft.backgroundColor,
    }).catch((reason) => {
      setError(errorMessage(reason));
      throw reason;
    });
    setSlides((current) => [slide, ...current]);
    setError(null);
    return slide;
  }, []);

  const updateSlide = useCallback(
    async (id: number, draft: SlideDraft): Promise<void> => {
      if (!isTauri()) {
        setSlides((current) => {
          const next = current.map((slide) =>
            slide.id === id ? { ...slide, ...draft } : slide,
          );
          writeLocalSlides(next);
          return next;
        });
        return;
      }

      await invoke("update_slide", {
        id,
        title: draft.title,
        content: draft.content,
        backgroundColor: draft.backgroundColor,
      }).catch((reason) => {
        setError(errorMessage(reason));
        throw reason;
      });
      setSlides((current) =>
        current.map((slide) =>
          slide.id === id ? { ...slide, ...draft } : slide,
        ),
      );
      setError(null);
    },
    [],
  );

  const deleteSlide = useCallback(async (id: number): Promise<void> => {
    if (!isTauri()) {
      setSlides((current) => {
        const next = current.filter((slide) => slide.id !== id);
        writeLocalSlides(next);
        return next;
      });
      return;
    }

    await invoke("delete_slide", { id }).catch((reason) => {
      setError(errorMessage(reason));
      throw reason;
    });
    setSlides((current) => current.filter((slide) => slide.id !== id));
    setError(null);
  }, []);

  return {
    slides,
    setSlides,
    loading,
    error,
    refresh,
    createSlide,
    updateSlide,
    deleteSlide,
  };
}
