import type { Slide, SlideMediaType } from "@/data/media";

/**
 * Slide decks (Phase 60)
 *
 * A row in the `slides` table is a *show*: a titled deck made of one or more
 * slides. The legacy columns (title/content/background/media) are kept for
 * older databases and for the Live Display list, while the full deck is stored
 * as JSON in the new `document` column. Decks are plain data with no lyrics or
 * song semantics; `[Section]` labels are generic slide groups.
 */

export type SlideAnimatedStyle = "liquid" | "space-warp" | "glass";

export type SlideBackgroundType =
  | "solid"
  | "gradient"
  | "image"
  | "animated";

export type SlideBackground = {
  type: SlideBackgroundType;
  color: string;
  gradientFrom: string;
  gradientTo: string;
  gradientAngle: number;
  mediaPath: string;
  mediaType: SlideMediaType;
  mediaName: string;
  animatedStyle: SlideAnimatedStyle;
  animatedColors: [string, string];
  animated: boolean;
};

export type SlideTextAlign = "left" | "center" | "right";
export type SlideFontWeight = "normal" | "semibold" | "bold";
export type SlideTextFit = "fixed" | "shrink" | "grow";
export type SlideReveal = "none" | "line";

type SlideItemBox = {
  id: string;
  /** Percentages of the 16:9 canvas. */
  x: number;
  y: number;
  width: number;
  height: number;
};

export type SlideTextItem = SlideItemBox & {
  kind: "text";
  text: string;
  fontSize: number;
  color: string;
  align: SlideTextAlign;
  weight: SlideFontWeight;
  fit: SlideTextFit;
  reveal: SlideReveal;
};

export type SlideVariableItem = SlideItemBox & {
  kind: "variable";
  variable: string;
  fontSize: number;
  color: string;
  align: SlideTextAlign;
  weight: SlideFontWeight;
  fit: SlideTextFit;
  reveal: SlideReveal;
};

export type SlideMediaItem = SlideItemBox & {
  kind: "media";
  mediaPath: string;
  mediaType: SlideMediaType;
  mediaName: string;
  fit: "contain" | "cover";
};

export type SlideItem = SlideTextItem | SlideVariableItem | SlideMediaItem;

export type DeckSlide = {
  id: string;
  section: string;
  background: SlideBackground;
  items: SlideItem[];
};

export type SlideDocument = {
  version: 1;
  slides: DeckSlide[];
};

export type VariableContext = {
  title?: string;
  slideNumber?: number;
  totalSlides?: number;
  date?: Date;
};

export const DEFAULT_BACKGROUND_COLOR = "#101014";

export const SLIDE_VARIABLES = [
  { token: "{date}", label: "Today's date" },
  { token: "{time}", label: "Current time" },
  { token: "{sermon_title}", label: "Slide title" },
  { token: "{slide_number}", label: "Slide number" },
  { token: "{total_slides}", label: "Slide count" },
] as const;

let idCounter = 0;

export const createSlideId = (prefix = "slide") =>
  `${prefix}-${Date.now().toString(36)}-${(idCounter++).toString(36)}`;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

const asNumber = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

const asString = (value: unknown, fallback = "") =>
  typeof value === "string" ? value : fallback;

const asMediaType = (value: unknown): SlideMediaType =>
  value === "image" || value === "video" ? value : "";

const asColor = (value: unknown, fallback: string) =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value.trim())
    ? value.trim()
    : fallback;

export const defaultBackground = (
  color = DEFAULT_BACKGROUND_COLOR,
): SlideBackground => ({
  type: "solid",
  color,
  gradientFrom: "#101014",
  gradientTo: "#1d2b4a",
  gradientAngle: 160,
  mediaPath: "",
  mediaType: "",
  mediaName: "",
  animatedStyle: "liquid",
  animatedColors: ["#1d4ed8", "#0f766e"],
  animated: true,
});

export const defaultTextItem = (
  text: string,
  overrides: Partial<Omit<SlideTextItem, "kind">> = {},
): SlideTextItem => ({
  id: createSlideId("text"),
  kind: "text",
  text,
  x: 8,
  y: 26,
  width: 84,
  height: 48,
  fontSize: 48,
  color: "#ffffff",
  align: "center",
  weight: "normal",
  fit: "shrink",
  reveal: "none",
  ...overrides,
});

export const defaultVariableItem = (
  variable = "{date}",
  overrides: Partial<Omit<SlideVariableItem, "kind">> = {},
): SlideVariableItem => ({
  id: createSlideId("variable"),
  kind: "variable",
  variable,
  x: 30,
  y: 42,
  width: 40,
  height: 16,
  fontSize: 32,
  color: "#ffffff",
  align: "center",
  weight: "semibold",
  fit: "shrink",
  reveal: "none",
  ...overrides,
});

export const defaultMediaItem = (
  mediaPath = "",
  mediaType: SlideMediaType = "",
  mediaName = "",
  overrides: Partial<Omit<SlideMediaItem, "kind">> = {},
): SlideMediaItem => ({
  id: createSlideId("media"),
  kind: "media",
  mediaPath,
  mediaType,
  mediaName,
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  fit: "contain",
  ...overrides,
});

export const emptyDeckSlide = (): DeckSlide => ({
  id: createSlideId(),
  section: "",
  background: defaultBackground(),
  items: [defaultTextItem("")],
});

export const emptyDeck = (): SlideDocument => ({
  version: 1,
  slides: [emptyDeckSlide()],
});

/** True when the item contributes visible text to the canvas. */
export const isTextualItem = (
  item: SlideItem,
): item is SlideTextItem | SlideVariableItem =>
  item.kind === "text" || item.kind === "variable";

export const itemText = (item: SlideItem) =>
  item.kind === "text" ? item.text : item.kind === "variable" ? item.variable : "";

const coerceBackground = (value: unknown): SlideBackground => {
  const source = (value ?? {}) as Partial<SlideBackground>;
  const type: SlideBackgroundType =
    source.type === "gradient" ||
    source.type === "image" ||
    source.type === "animated"
      ? source.type
      : "solid";
  const colors = Array.isArray(source.animatedColors)
    ? source.animatedColors
    : [];
  return {
    type,
    color: asColor(source.color, DEFAULT_BACKGROUND_COLOR),
    gradientFrom: asColor(source.gradientFrom, "#101014"),
    gradientTo: asColor(source.gradientTo, "#1d2b4a"),
    gradientAngle: clamp(asNumber(source.gradientAngle, 160), 0, 360),
    mediaPath: asString(source.mediaPath),
    mediaType: asMediaType(source.mediaType),
    mediaName: asString(source.mediaName),
    animatedStyle:
      source.animatedStyle === "space-warp" || source.animatedStyle === "glass"
        ? source.animatedStyle
        : "liquid",
    animatedColors: [
      asColor(colors[0], "#1d4ed8"),
      asColor(colors[1], "#0f766e"),
    ],
    animated: source.animated !== false,
  };
};

const coerceItem = (value: unknown): SlideItem | null => {
  if (!value || typeof value !== "object") return null;
  const source = value as Partial<SlideItem> & {
    kind?: string;
    id?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
  };
  if (typeof source.id !== "string" || !source.id) return null;

  const box = {
    id: source.id,
    x: clamp(asNumber(source.x, 0), -50, 150),
    y: clamp(asNumber(source.y, 0), -50, 150),
    width: clamp(asNumber(source.width, 100), 1, 200),
    height: clamp(asNumber(source.height, 100), 1, 200),
  };

  if (source.kind === "media") {
    return {
      ...box,
      kind: "media",
      mediaPath: asString((source as Partial<SlideMediaItem>).mediaPath),
      mediaType: asMediaType((source as Partial<SlideMediaItem>).mediaType),
      mediaName: asString((source as Partial<SlideMediaItem>).mediaName),
      fit: (source as Partial<SlideMediaItem>).fit === "cover" ? "cover" : "contain",
    };
  }

  if (source.kind === "variable") {
    const variable = asString((source as Partial<SlideVariableItem>).variable);
    return {
      ...box,
      kind: "variable",
      variable: variable.startsWith("{") ? variable : `{${variable || "date"}}`,
      fontSize: clamp(asNumber((source as Partial<SlideVariableItem>).fontSize, 32), 8, 200),
      color: asColor((source as Partial<SlideVariableItem>).color, "#ffffff"),
      align:
        (source as Partial<SlideVariableItem>).align === "left" ||
        (source as Partial<SlideVariableItem>).align === "right"
          ? ((source as Partial<SlideVariableItem>).align as SlideTextAlign)
          : "center",
      weight:
        (source as Partial<SlideVariableItem>).weight === "bold" ||
        (source as Partial<SlideVariableItem>).weight === "semibold"
          ? ((source as Partial<SlideVariableItem>).weight as SlideFontWeight)
          : "normal",
      fit:
        (source as Partial<SlideVariableItem>).fit === "grow" ||
        (source as Partial<SlideVariableItem>).fit === "fixed"
          ? ((source as Partial<SlideVariableItem>).fit as SlideTextFit)
          : "shrink",
      reveal: (source as Partial<SlideVariableItem>).reveal === "line" ? "line" : "none",
    };
  }

  if (source.kind === "text") {
    return {
      ...box,
      kind: "text",
      text: asString((source as Partial<SlideTextItem>).text),
      fontSize: clamp(asNumber((source as Partial<SlideTextItem>).fontSize, 48), 8, 200),
      color: asColor((source as Partial<SlideTextItem>).color, "#ffffff"),
      align:
        (source as Partial<SlideTextItem>).align === "left" ||
        (source as Partial<SlideTextItem>).align === "right"
          ? ((source as Partial<SlideTextItem>).align as SlideTextAlign)
          : "center",
      weight:
        (source as Partial<SlideTextItem>).weight === "bold" ||
        (source as Partial<SlideTextItem>).weight === "semibold"
          ? ((source as Partial<SlideTextItem>).weight as SlideFontWeight)
          : "normal",
      fit:
        (source as Partial<SlideTextItem>).fit === "grow" ||
        (source as Partial<SlideTextItem>).fit === "fixed"
          ? ((source as Partial<SlideTextItem>).fit as SlideTextFit)
          : "shrink",
      reveal: (source as Partial<SlideTextItem>).reveal === "line" ? "line" : "none",
    };
  }

  return null;
};

const coerceSlide = (value: unknown): DeckSlide | null => {
  if (!value || typeof value !== "object") return null;
  const source = value as Partial<DeckSlide>;
  const items = Array.isArray(source.items)
    ? source.items
        .map(coerceItem)
        .filter((item): item is SlideItem => item !== null)
    : [];
  return {
    id: typeof source.id === "string" && source.id ? source.id : createSlideId(),
    section: asString(source.section),
    background: coerceBackground(source.background),
    items,
  };
};

/** Parse the stored JSON document; returns null when it is empty or invalid. */
export const parseSlideDocument = (raw?: string | null): SlideDocument | null => {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const slides = Array.isArray((parsed as SlideDocument).slides)
      ? (parsed as SlideDocument).slides
          .map(coerceSlide)
          .filter((slide): slide is DeckSlide => slide !== null)
      : [];
    return slides.length > 0 ? { version: 1, slides } : null;
  } catch {
    return null;
  }
};

export const serializeSlideDocument = (document: SlideDocument) =>
  JSON.stringify(document);

type LegacySlideShape = Pick<
  Slide,
  "title" | "content" | "backgroundColor" | "mediaPath" | "mediaType" | "mediaName"
>;

/**
 * Convert a pre-Phase-60 slide row into a one-slide deck. Title and content
 * become separate text boxes so existing slides keep their look.
 */
export const legacyDeckFromSlide = (slide: LegacySlideShape): SlideDocument => {
  const background = defaultBackground(
    slide.backgroundColor || DEFAULT_BACKGROUND_COLOR,
  );
  const items: SlideItem[] = [];

  if (slide.mediaPath && slide.mediaType) {
    items.push(
      defaultMediaItem(slide.mediaPath, slide.mediaType, slide.mediaName, {
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        fit: "contain",
      }),
    );
  }

  if (slide.title.trim()) {
    items.push(
      defaultTextItem(slide.title, {
        y: slide.content.trim() ? 16 : 34,
        height: slide.content.trim() ? 24 : 32,
        fontSize: 64,
        weight: "bold",
        fit: "shrink",
      }),
    );
  }

  if (slide.content.trim()) {
    items.push(
      defaultTextItem(slide.content, {
        y: slide.title.trim() ? 44 : 24,
        height: slide.title.trim() ? 44 : 54,
        fontSize: 34,
      }),
    );
  }

  return {
    version: 1,
    slides: [
      {
        id: createSlideId(),
        section: "",
        background,
        items,
      },
    ],
  };
};

export const deckFromSlide = (slide: LegacySlideShape & { document?: string }) =>
  parseSlideDocument(slide.document) ?? legacyDeckFromSlide(slide);

/** Flatten a deck into the plain text representation used by Text Edit. */
export const deckToText = (document: SlideDocument, title = "") => {
  const lines: string[] = [];
  if (title.trim()) lines.push(`Title=${title.trim()}`, "");

  let lastSection = "";
  document.slides.forEach((slide) => {
    const section = slide.section.trim();
    if (section && section !== lastSection) {
      lines.push(`[${section}]`);
      lastSection = section;
    }
    const body = slide.items
      .filter(isTextualItem)
      .map((item) =>
        item.kind === "variable" ? item.variable : item.text,
      )
      .join("\n")
      .trim();
    if (body) lines.push(body);
    lines.push("");
  });

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
};

export type QuickSlideOptions = {
  maxLines?: number;
};

type ParsedParagraph = {
  section: string;
  lines: string[];
};

const isMetadataLine = (line: string) =>
  /^[A-Za-z][A-Za-z0-9 _-]{0,32}\s*=/.test(line.trim());

/**
 * Parse pasted text into a deck.
 *
 * - Blank lines separate slides.
 * - `[Section]` labels start a group and apply to following slides.
 * - `Title=...` and other `Key=Value` metadata lines are consumed (use
 *   `deckTitleFromText` to read the title).
 * - `MaxLines=N` overrides the split length for the rest of the paste.
 * - Long paragraphs are split every `maxLines` lines.
 *
 * This intentionally has no Verse/Chorus/Bridge semantics.
 */
export const deckFromText = (
  text: string,
  options: QuickSlideOptions = {},
  previous?: SlideDocument | null,
): SlideDocument => {
  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  let maxLines = Math.max(0, options.maxLines ?? 0);
  let section = "";
  const paragraphs: ParsedParagraph[] = [];
  let buffer: string[] = [];

  const flush = () => {
    if (buffer.length === 0) return;
    paragraphs.push({ section, lines: buffer });
    buffer = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();

    if (!trimmed) {
      flush();
      continue;
    }

    const sectionMatch = /^\[(.+)\]$/.exec(trimmed);
    if (sectionMatch) {
      flush();
      section = sectionMatch[1].trim();
      continue;
    }

    const titleMatch = /^Title\s*=\s*(.*)$/i.exec(trimmed);
    if (titleMatch) {
      flush();
      continue;
    }

    const maxMatch = /^MaxLines\s*=\s*(\d+)$/i.exec(trimmed);
    if (maxMatch) {
      flush();
      maxLines = Math.max(0, Number.parseInt(maxMatch[1], 10) || 0);
      continue;
    }

    // Ignore other metadata keys so pasted notes do not become slide text.
    if (isMetadataLine(trimmed)) continue;

    buffer.push(line);
  }
  flush();

  const slides: DeckSlide[] = [];
  for (const paragraph of paragraphs) {
    const chunkSize =
      maxLines > 0 ? maxLines : Math.max(1, paragraph.lines.length);
    for (let index = 0; index < paragraph.lines.length; index += chunkSize) {
      const chunk = paragraph.lines.slice(index, index + chunkSize);
      if (chunk.every((line) => !line.trim())) continue;
      const previousSlide = previous?.slides[slides.length];
      const template = previousSlide?.items.find(isTextualItem);
      const background =
        previousSlide?.background ?? defaultBackground();
      const items: SlideItem[] = [
        defaultTextItem(chunk.join("\n").trim(), {
          y: 22,
          height: 56,
          fontSize: 40,
          align: template?.align ?? "center",
          weight: template?.weight ?? "normal",
          fit: template?.fit ?? "shrink",
          color: template?.color ?? "#ffffff",
        }),
      ];
      slides.push({
        id: createSlideId(),
        section: paragraph.section,
        background,
        items,
      });
    }
  }

  if (slides.length === 0) {
    return {
      version: 1,
      slides: [
        {
          id: createSlideId(),
          section,
          background: previous?.slides[0]?.background ?? defaultBackground(),
          items: [defaultTextItem("")],
        },
      ],
    };
  }

  return { version: 1, slides };
};

export const deckTitleFromText = (text: string) => {
  const match = /^\s*Title\s*=\s*(.*)$/im.exec(text);
  return match ? match[1].trim() : "";
};

/** Approximate slide count for list rows without parsing JSON twice. */
export const slideDocumentCount = (slide: {
  document?: string;
  content?: string;
}) => {
  const parsed = parseSlideDocument(slide.document);
  if (parsed) return parsed.slides.length;
  const content = slide.content ?? "";
  const paragraphs = content
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);
  return Math.max(1, paragraphs.length);
};

export const deckPlainText = (document: SlideDocument) =>
  document.slides
    .map((slide) =>
      slide.items
        .filter(isTextualItem)
        .map((item) => (item.kind === "variable" ? item.variable : item.text))
        .join("\n"),
    )
    .filter((text) => text.trim())
    .join("\n\n");

export const cloneSlideDocument = (document: SlideDocument): SlideDocument => ({
  version: 1,
  slides: document.slides.map((slide) => ({
    ...slide,
    id: createSlideId(),
    background: { ...slide.background, animatedColors: [...slide.background.animatedColors] as [string, string] },
    items: slide.items.map((item) => ({
      ...item,
      id: createSlideId(item.kind),
    })),
  })),
});

export const deckTypeLabel = (document: SlideDocument) => {
  const items = document.slides.flatMap((slide) => slide.items);
  const hasMedia =
    items.some((item) => item.kind === "media" && item.mediaPath) ||
    document.slides.some(
      (slide) =>
        slide.background.type === "image" && Boolean(slide.background.mediaPath),
    );
  const hasVariables = items.some((item) => item.kind === "variable");
  const hasAnimated = document.slides.some(
    (slide) => slide.background.type === "animated",
  );
  const labels = [
    hasMedia ? "Media" : "Text",
    hasVariables ? "Variables" : "",
    hasAnimated ? "Animated" : "",
  ].filter(Boolean);
  return labels.join(" · ");
};

export const formatEditedAt = (value?: string | null) => {
  if (!value) return "Not saved yet";
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return "Not saved yet";

  const diff = Date.now() - timestamp;
  if (diff < 60_000) return "Edited just now";
  if (diff < 3_600_000) {
    const minutes = Math.max(1, Math.round(diff / 60_000));
    return `Edited ${minutes} min ago`;
  }
  if (diff < 86_400_000) {
    const hours = Math.max(1, Math.round(diff / 3_600_000));
    return `Edited ${hours} h ago`;
  }
  return `Edited ${new Date(timestamp).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  })}`;
};

export const resolveVariables = (
  text: string,
  context: VariableContext = {},
) => {
  const now = context.date ?? new Date();
  return text.replace(/\{([a-z0-9_]+)\}/gi, (match, rawKey: string) => {
    switch (rawKey.toLowerCase()) {
      case "date":
        return now.toLocaleDateString(undefined, {
          weekday: "long",
          month: "long",
          day: "numeric",
          year: "numeric",
        });
      case "time":
        return now.toLocaleTimeString(undefined, {
          hour: "numeric",
          minute: "2-digit",
        });
      case "sermon_title":
      case "title":
        return context.title?.trim() || match;
      case "slide_number":
        return context.slideNumber ? String(context.slideNumber) : match;
      case "total_slides":
        return context.totalSlides ? String(context.totalSlides) : match;
      default:
        return match;
    }
  });
};

export const slideItemText = (item: SlideItem, context: VariableContext = {}) => {
  if (item.kind === "text") return resolveVariables(item.text, context);
  if (item.kind === "variable") return resolveVariables(item.variable, context);
  return "";
};

export const withSlideItem = (
  document: SlideDocument,
  slideIndex: number,
  itemId: string,
  patch: Partial<SlideItem>,
): SlideDocument => ({
  ...document,
  slides: document.slides.map((slide, index) =>
    index === slideIndex
      ? {
          ...slide,
          items: slide.items.map((item) =>
            item.id === itemId ? ({ ...item, ...patch } as SlideItem) : item,
          ),
        }
      : slide,
  ),
});

export const withSlideItems = (
  document: SlideDocument,
  slideIndex: number,
  items: SlideItem[],
): SlideDocument => ({
  ...document,
  slides: document.slides.map((slide, index) =>
    index === slideIndex ? { ...slide, items } : slide,
  ),
});

export const withDeckSlide = (
  document: SlideDocument,
  slideIndex: number,
  patch: Partial<DeckSlide>,
): SlideDocument => ({
  ...document,
  slides: document.slides.map((slide, index) =>
    index === slideIndex ? { ...slide, ...patch } : slide,
  ),
});

export const withBackground = (
  document: SlideDocument,
  slideIndex: number,
  patch: Partial<SlideBackground>,
): SlideDocument =>
  withDeckSlide(document, slideIndex, {
    background: {
      ...(document.slides[slideIndex]?.background ?? defaultBackground()),
      ...patch,
    },
  });

/**
 * Fit mode is approximated from the text length and box area. This is shared
 * by the editor canvas and the projector so both stay visually consistent.
 */
export const fittedFontSize = (
  item: SlideTextItem | SlideVariableItem,
  text: string,
) => {
  if (item.fit === "fixed" || !text.trim()) return item.fontSize;
  const area = Math.max(1, (item.width / 100) * (item.height / 100));
  const charactersPerLine = Math.max(
    6,
    Math.sqrt(area) * 42,
  );
  const lines = text.split("\n");
  const estimatedLines = lines.reduce(
    (total, line) =>
      total + Math.max(1, Math.ceil(line.length / charactersPerLine)),
    0,
  );
  const heightFactor = 6 / Math.max(3, estimatedLines);
  const lengthFactor = Math.min(
    1.4,
    Math.max(0.42, Math.sqrt((charactersPerLine * 6) / Math.max(8, text.length))),
  );
  const scale =
    item.fit === "grow"
      ? Math.min(1.5, Math.max(1, lengthFactor * 1.15))
      : Math.min(1, heightFactor, lengthFactor);
  return Math.max(8, item.fontSize * scale);
};
