export type SlideMediaType = "image" | "video" | "";

export type Slide = {
  id: number;
  title: string;
  content: string;
  backgroundColor: string;
  mediaPath: string;
  mediaType: SlideMediaType;
  mediaName: string;
  /** JSON slide-deck document (Phase 60). Empty for legacy rows. */
  document?: string;
  /** ISO timestamp of the last edit. */
  updatedAt?: string;
};

export type Song = {
  id: number;
  title: string;
  author: string;
  lyrics: string;
};

export type SlideDraft = Omit<Slide, "id">;
export type SongDraft = Omit<Song, "id">;

export type SlideMedia = {
  path: string;
  mediaType: SlideMediaType;
  name: string;
};

export const DEFAULT_SLIDE_BACKGROUND = "#101014";

export const draftFromSlide = (slide: Slide): SlideDraft => ({
  title: slide.title,
  content: slide.content,
  backgroundColor: slide.backgroundColor || DEFAULT_SLIDE_BACKGROUND,
  mediaPath: slide.mediaPath ?? "",
  mediaType: slide.mediaType ?? "",
  mediaName: slide.mediaName ?? "",
  document: slide.document ?? "",
  updatedAt: slide.updatedAt ?? "",
});

export const draftFromSong = (song: Song): SongDraft => ({
  title: song.title,
  author: song.author,
  lyrics: song.lyrics,
});

export const slideDisplayTitle = (title: string) =>
  title.trim() || "Untitled slide";

export const songDisplayTitle = (title: string) =>
  title.trim() || "Untitled song";

/**
 * Returns a readable foreground colour for a custom slide background.
 * Presentation slides are often light (white, cream, pastel), and forcing
 * white text on those makes the announcement unreadable.
 */
export const readableTextColor = (hex: string) => {
  const value = hex.replace("#", "").trim();
  if (value.length !== 3 && value.length !== 6) return "#ffffff";

  const expanded =
    value.length === 3
      ? value
          .split("")
          .map((character) => character + character)
          .join("")
      : value;

  const red = parseInt(expanded.slice(0, 2), 16);
  const green = parseInt(expanded.slice(2, 4), 16);
  const blue = parseInt(expanded.slice(4, 6), 16);

  if ([red, green, blue].some((channel) => Number.isNaN(channel))) {
    return "#ffffff";
  }

  // Perceived luminance (sRGB approximation).
  const luminance = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
  return luminance > 0.62 ? "#111114" : "#ffffff";
};
