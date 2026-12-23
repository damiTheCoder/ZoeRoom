import { useCallback, useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Slide, SlideDraft, SlideMedia, SlideMediaType } from "@/data/media";

const STORAGE_KEY = "zoe:slides";

const errorMessage = (reason: unknown) =>
  reason instanceof Error ? reason.message : String(reason);

const mediaTypeOf = (value: unknown): SlideMediaType =>
  value === "image" || value === "video" ? value : "";

const normalizeSlide = (value: unknown): Slide | null => {
  if (!value || typeof value !== "object") return null;
  const slide = value as Partial<Slide>;
  if (
    typeof slide.id !== "number" ||
    typeof slide.title !== "string" ||
    typeof slide.content !== "string" ||
    typeof slide.backgroundColor !== "string"
  ) {
    return null;
  }

  return {
    id: slide.id,
    title: slide.title,
    content: slide.content,
    backgroundColor: slide.backgroundColor,
    mediaPath: typeof slide.mediaPath === "string" ? slide.mediaPath : "",
    mediaType: mediaTypeOf(slide.mediaType),
    mediaName: typeof slide.mediaName === "string" ? slide.mediaName : "",
    document: typeof slide.document === "string" ? slide.document : "",
    updatedAt: typeof slide.updatedAt === "string" ? slide.updatedAt : "",
  };
};

const readLocalSlides = (): Slide[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed)
      ? parsed
          .map(normalizeSlide)
          .filter((slide): slide is Slide => slide !== null)
      : [];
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
    const updatedAt = draft.updatedAt || new Date().toISOString();
    if (!isTauri()) {
      const slide: Slide = { id: Date.now(), ...draft, updatedAt };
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
      mediaPath: draft.mediaPath,
      mediaType: draft.mediaType,
      mediaName: draft.mediaName,
      document: draft.document ?? "",
      updatedAt,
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
      const updatedAt = draft.updatedAt || new Date().toISOString();
      const nextDraft = { ...draft, updatedAt };
      if (!isTauri()) {
        setSlides((current) => {
          const next = current.map((slide) =>
            slide.id === id ? { ...slide, ...nextDraft } : slide,
          );
          writeLocalSlides(next);
          return next;
        });
        return;
      }

      await invoke("update_slide", {
        id,
        title: nextDraft.title,
        content: nextDraft.content,
        backgroundColor: nextDraft.backgroundColor,
        mediaPath: nextDraft.mediaPath,
        mediaType: nextDraft.mediaType,
        mediaName: nextDraft.mediaName,
        document: nextDraft.document ?? "",
        updatedAt,
      }).catch((reason) => {
        setError(errorMessage(reason));
        throw reason;
      });
      setSlides((current) =>
        current.map((slide) =>
          slide.id === id ? { ...slide, ...nextDraft } : slide,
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

  const importMedia = useCallback(
    async (sourcePath: string): Promise<SlideMedia> => {
      if (!isTauri()) {
        throw new Error("Media import is available in the desktop app.");
      }

      const media = await invoke<SlideMedia>("import_slide_media", {
        sourcePath,
      }).catch((reason) => {
        setError(errorMessage(reason));
        throw reason;
      });
      setError(null);
      return media;
    },
    [],
  );

  const deleteMedia = useCallback(async (path: string): Promise<void> => {
    if (!isTauri() || !path) return;

    await invoke("delete_slide_media", { path }).catch((reason) => {
      setError(errorMessage(reason));
      throw reason;
    });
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
    importMedia,
    deleteMedia,
  };
}
