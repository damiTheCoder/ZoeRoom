import { useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type {
  ChangeEvent,
  KeyboardEvent,
  MouseEvent,
  RefObject,
} from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Braces,
  Check,
  Copy,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  PenLine,
  Play,
  Plus,
  Trash2,
  Type,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel, PanelHeader } from "@/components/studio-panel";
import { SlideCanvas } from "@/components/slide-canvas";
import {
  DEFAULT_SLIDE_BACKGROUND,
  readableTextColor,
  type Slide,
  type SlideDraft,
  type SlideMedia,
  type SlideMediaType,
} from "@/data/media";
import {
  SLIDE_VARIABLES,
  createSlideId,
  deckFromSlide,
  deckFromText,
  deckTitleFromText,
  deckToText,
  defaultMediaItem,
  defaultTextItem,
  defaultVariableItem,
  emptyDeckSlide,
  isTextualItem,
  parseSlideDocument,
  serializeSlideDocument,
  withBackground,
  withSlideItem,
  withSlideItems,
  type DeckSlide,
  type SlideBackground,
  type SlideDocument,
  type SlideItem,
  type SlideTextAlign,
  type SlideTextFit,
  type SlideTextItem,
  type SlideVariableItem,
} from "@/lib/slide-deck";

type SlideEditorPanelProps = {
  slide: Slide | null;
  draft: SlideDraft | null;
  isLive: boolean;
  onChange: (patch: Partial<SlideDraft>) => void;
  onPresent: (deckSlide?: DeckSlide) => void;
  onCreate: () => void;
  onImportItemMedia: () => Promise<SlideMedia | null>;
  titleInputRef?: RefObject<HTMLInputElement | null>;
  className?: string;
};

type InspectorTab = "text" | "style" | "items" | "background";
type EditorMode = "visual" | "text";

const fieldClass =
  "bg-[#0f0f11] text-[12px] text-zinc-200 shadow-[inset_0_0_0_1px_#2a2a2f] focus-visible:shadow-[inset_0_0_0_1px_rgba(59,130,246,0.55)]";

const textareaClass = cn(
  "w-full resize-y rounded-lg px-2.5 py-2 text-[12px] leading-relaxed text-zinc-200 outline-none placeholder:text-zinc-600",
  fieldClass,
);

const INSPECTOR_TABS: { id: InspectorTab; label: string }[] = [
  { id: "text", label: "Text" },
  { id: "style", label: "Style" },
  { id: "items", label: "Items" },
  { id: "background", label: "Background" },
];

const deckPlainContent = (deck: SlideDocument) =>
  deck.slides
    .map((slide) =>
      slide.items
        .filter(isTextualItem)
        .map((item) => (item.kind === "variable" ? item.variable : item.text))
        .join("\n"),
    )
    .filter((text) => text.trim())
    .join("\n\n");

const mediaFieldsFromDeck = (
  deck: SlideDocument,
): {
  mediaPath: string;
  mediaType: SlideMediaType;
  mediaName: string;
} => {
  for (const slide of deck.slides) {
    const mediaItem = slide.items.find(
      (item) => item.kind === "media" && item.mediaPath,
    );
    if (mediaItem && mediaItem.kind === "media") {
      return {
        mediaPath: mediaItem.mediaPath,
        mediaType: mediaItem.mediaType,
        mediaName: mediaItem.mediaName,
      };
    }
    if (slide.background.type === "image" && slide.background.mediaPath) {
      return {
        mediaPath: slide.background.mediaPath,
        mediaType: slide.background.mediaType,
        mediaName: slide.background.mediaName,
      };
    }
  }
  return { mediaPath: "", mediaType: "", mediaName: "" };
};

const backgroundPreviewStyle = (background: SlideBackground) => {
  if (background.type === "gradient") {
    return {
      backgroundImage: `linear-gradient(${background.gradientAngle}deg, ${background.gradientFrom}, ${background.gradientTo})`,
    };
  }
  if (background.type === "animated") {
    return {
      backgroundImage: `linear-gradient(135deg, ${background.animatedColors[0]}, ${background.animatedColors[1]})`,
    };
  }
  return { backgroundColor: background.color };
};

const itemLabel = (item: SlideItem) => {
  if (item.kind === "media") return item.mediaName || item.mediaPath || "Media";
  if (item.kind === "variable") return item.variable;
  const firstLine = item.text.split("\n")[0]?.trim();
  return firstLine || "Empty text";
};

const segmentedButton =
  "rounded-md px-2 py-1 text-[11px] font-medium transition-colors";
const activeSegment = "bg-sky-500/20 text-sky-200";
const idleSegment = "text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-300";

export function SlideEditorPanel({
  slide,
  draft,
  isLive,
  onChange,
  onPresent,
  onCreate,
  onImportItemMedia,
  titleInputRef,
  className,
}: SlideEditorPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [mode, setMode] = useState<EditorMode>("visual");
  const [tab, setTab] = useState<InspectorTab>("text");
  const [textValue, setTextValue] = useState("");
  const [textDirty, setTextDirty] = useState(false);
  const [variableMenu, setVariableMenu] = useState<{
    itemId: string;
    x: number;
    y: number;
  } | null>(null);

  const deck = useMemo<SlideDocument | null>(() => {
    if (!draft) return null;
    return (
      parseSlideDocument(draft.document) ??
      (slide ? deckFromSlide(slide) : deckFromSlide({ ...draft }))
    );
  }, [draft, slide]);

  useEffect(() => {
    setSelectedIndex(0);
    setSelectedItemId(null);
    setMode("visual");
    setTab("text");
    setTextDirty(false);
    setVariableMenu(null);
  }, [slide?.id]);

  useEffect(() => {
    if (!deck) return;
    if (selectedIndex > deck.slides.length - 1) {
      setSelectedIndex(Math.max(0, deck.slides.length - 1));
    }
  }, [deck, selectedIndex]);

  const selectedSlide = deck?.slides[selectedIndex] ?? deck?.slides[0] ?? null;
  const selectedItem =
    selectedSlide?.items.find((item) => item.id === selectedItemId) ??
    selectedSlide?.items.find(isTextualItem) ??
    selectedSlide?.items[0] ??
    null;

  useEffect(() => {
    if (!selectedSlide) {
      setSelectedItemId(null);
      return;
    }
    if (
      selectedItemId &&
      selectedSlide.items.some((item) => item.id === selectedItemId)
    ) {
      return;
    }
    const first =
      selectedSlide.items.find(isTextualItem) ??
      selectedSlide.items[0] ??
      null;
    setSelectedItemId(first?.id ?? null);
  }, [selectedSlide, selectedItemId]);

  if (!draft || !deck || !selectedSlide) {
    return (
      <Panel className={cn("flex flex-col", className)}>
        <PanelHeader title="Slide editor" icon={PenLine} />
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-8 text-center">
          <div className="flex size-11 items-center justify-center rounded-full border border-[#2b2b2f] bg-[#18181b]">
            <Layers className="size-5 text-zinc-600" />
          </div>
          <p className="mt-3 text-[14px] font-medium text-zinc-400">
            Select a slide to edit
          </p>
          <p className="mt-1 max-w-56 text-[12px] leading-relaxed text-zinc-600">
            Create a blank slide or paste text to build a multi-slide deck.
          </p>
          <Button
            type="button"
            size="sm"
            onClick={onCreate}
            className="mt-3 gap-1.5 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25"
          >
            <Plus className="size-3.5" />
            New Slide
          </Button>
        </div>
      </Panel>
    );
  }

  const updateDeck = (nextDeck: SlideDocument) => {
    const media = mediaFieldsFromDeck(nextDeck);
    onChange({
      document: serializeSlideDocument(nextDeck),
      content: deckPlainContent(nextDeck),
      backgroundColor:
        nextDeck.slides[0]?.background.color || DEFAULT_SLIDE_BACKGROUND,
      mediaPath: media.mediaPath,
      mediaType: media.mediaType,
      mediaName: media.mediaName,
      updatedAt: new Date().toISOString(),
    });
  };

  const patchItem = (itemId: string, patch: Partial<SlideItem>) => {
    updateDeck(withSlideItem(deck, selectedIndex, itemId, patch));
  };

  const patchBackground = (patch: Partial<SlideBackground>) => {
    updateDeck(withBackground(deck, selectedIndex, patch));
  };

  const applyTextValue = (value: string): SlideDocument => {
    const nextTitle = deckTitleFromText(value) || draft.title;
    const nextDeck = deckFromText(value, { maxLines: 0 }, deck);
    onChange({
      document: serializeSlideDocument(nextDeck),
      content: deckPlainContent(nextDeck),
      title: nextTitle,
      backgroundColor:
        nextDeck.slides[0]?.background.color || DEFAULT_SLIDE_BACKGROUND,
      mediaPath: mediaFieldsFromDeck(nextDeck).mediaPath,
      mediaType: mediaFieldsFromDeck(nextDeck).mediaType,
      mediaName: mediaFieldsFromDeck(nextDeck).mediaName,
      updatedAt: new Date().toISOString(),
    });
    setTextDirty(false);
    setTextValue(deckToText(nextDeck, nextTitle));
    setSelectedIndex(0);
    return nextDeck;
  };

  const switchMode = (next: EditorMode) => {
    if (next === mode) return;
    if (next === "text") {
      setTextValue(deckToText(deck, draft.title));
      setTextDirty(false);
      setMode("text");
      return;
    }
    if (textDirty) applyTextValue(textValue);
    setMode("visual");
  };

  const handlePresent = () => {
    let activeDeck = deck;
    if (mode === "text" && textDirty) {
      activeDeck = applyTextValue(textValue);
    }
    const index = Math.min(selectedIndex, activeDeck.slides.length - 1);
    onPresent(activeDeck.slides[Math.max(0, index)]);
  };

  const addTextItem = () => {
    const item = defaultTextItem("New text", {
      x: 14,
      y: 34,
      width: 72,
      height: 28,
      fontSize: 38,
      color: readableTextColor(selectedSlide.background.color),
    });
    updateDeck(
      withSlideItems(deck, selectedIndex, [...selectedSlide.items, item]),
    );
    setSelectedItemId(item.id);
    setTab("text");
  };

  const addVariableItem = () => {
    const item = defaultVariableItem("{date}", {
      color: readableTextColor(selectedSlide.background.color),
    });
    updateDeck(
      withSlideItems(deck, selectedIndex, [...selectedSlide.items, item]),
    );
    setSelectedItemId(item.id);
    setTab("items");
  };

  const addMediaItem = async () => {
    let media: SlideMedia | null = null;
    try {
      media = await onImportItemMedia();
    } catch {
      media = null;
    }
    if (!media) {
      if (!isTauri()) fileInputRef.current?.click();
      return;
    }
    const item = defaultMediaItem(media.path, media.mediaType, media.name, {
      x: 10,
      y: 10,
      width: 80,
      height: 80,
    });
    updateDeck(
      withSlideItems(deck, selectedIndex, [...selectedSlide.items, item]),
    );
    setSelectedItemId(item.id);
    setTab("items");
  };

  const handleItemMediaFile = (file: File) => {
    const mediaType = file.type.startsWith("video/") ? "video" : "image";
    const item = defaultMediaItem(URL.createObjectURL(file), mediaType, file.name, {
      x: 10,
      y: 10,
      width: 80,
      height: 80,
    });
    updateDeck(
      withSlideItems(deck, selectedIndex, [...selectedSlide.items, item]),
    );
    setSelectedItemId(item.id);
    setTab("items");
  };

  const removeItem = (itemId: string) => {
    updateDeck(
      withSlideItems(
        deck,
        selectedIndex,
        selectedSlide.items.filter((item) => item.id !== itemId),
      ),
    );
  };

  const moveItem = (itemId: string, direction: -1 | 1) => {
    const index = selectedSlide.items.findIndex((item) => item.id === itemId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= selectedSlide.items.length) return;
    const items = [...selectedSlide.items];
    const [moved] = items.splice(index, 1);
    items.splice(target, 0, moved);
    updateDeck(withSlideItems(deck, selectedIndex, items));
  };

  const insertVariable = (itemId: string, token: string) => {
    const item = selectedSlide.items.find((entry) => entry.id === itemId);
    if (!item) return;
    if (item.kind === "text") {
      const needsSpace =
        item.text.length > 0 && !/\s$/.test(item.text) ? " " : "";
      patchItem(itemId, { text: `${item.text}${needsSpace}${token}` });
    } else if (item.kind === "variable") {
      patchItem(itemId, { variable: token });
    }
    setVariableMenu(null);
  };

  const handleCanvasContextMenu = (
    item: SlideItem,
    event: MouseEvent<HTMLDivElement>,
  ) => {
    if (!isTextualItem(item)) return;
    setSelectedItemId(item.id);
    setVariableMenu({
      itemId: item.id,
      x: Math.min(event.clientX, window.innerWidth - 200),
      y: Math.min(event.clientY, window.innerHeight - 220),
    });
  };

  const addDeckSlide = () => {
    const nextSlide: DeckSlide = {
      ...emptyDeckSlide(),
      section: selectedSlide.section,
      background:
        selectedSlide.background.type === "animated"
          ? { ...selectedSlide.background }
          : { ...selectedSlide.background },
    };
    const slides = [...deck.slides];
    slides.splice(selectedIndex + 1, 0, nextSlide);
    updateDeck({ ...deck, slides });
    setSelectedIndex(selectedIndex + 1);
    setSelectedItemId(nextSlide.items[0]?.id ?? null);
    setMode("visual");
    setTab("text");
  };

  const duplicateDeckSlide = () => {
    const copy: DeckSlide = {
      ...selectedSlide,
      id: createSlideId(),
      background: { ...selectedSlide.background },
      items: selectedSlide.items.map((item) => ({
        ...item,
        id: createSlideId(item.kind),
      })),
    };
    const slides = [...deck.slides];
    slides.splice(selectedIndex + 1, 0, copy);
    updateDeck({ ...deck, slides });
    setSelectedIndex(selectedIndex + 1);
    setSelectedItemId(copy.items[0]?.id ?? null);
  };

  const deleteDeckSlide = () => {
    const slides = [...deck.slides];
    if (slides.length <= 1) {
      const replacement = {
        ...emptyDeckSlide(),
        background: { ...selectedSlide.background },
      };
      updateDeck({ ...deck, slides: [replacement] });
      setSelectedIndex(0);
      setSelectedItemId(replacement.items[0]?.id ?? null);
      return;
    }
    slides.splice(selectedIndex, 1);
    const nextIndex = Math.min(selectedIndex, slides.length - 1);
    updateDeck({ ...deck, slides });
    setSelectedIndex(nextIndex);
    setSelectedItemId(slides[nextIndex]?.items[0]?.id ?? null);
  };

  const selectedTextItem =
    selectedItem && isTextualItem(selectedItem) ? selectedItem : null;
  const selectedMediaItem =
    selectedItem?.kind === "media" ? selectedItem : null;

  const handleTextEditKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.altKey && event.key === "Enter") {
      event.preventDefault();
      const el = event.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next =
        textValue.slice(0, start) + "\n\n" + textValue.slice(end);
      setTextValue(next);
      setTextDirty(true);
      requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = start + 2;
      });
    }
  };

  const updateSelectedText = (
    item: SlideTextItem | SlideVariableItem,
    value: string,
  ) => {
    if (item.kind === "text") patchItem(item.id, { text: value });
    else patchItem(item.id, { variable: value });
  };

  return (
    <Panel className={cn("flex flex-col", className)}>
      <PanelHeader
        title="Slide editor"
        icon={PenLine}
        badge={
          <Badge
            className={cn(
              "ml-0.5 h-4 rounded-md px-1.5 text-[10px] font-bold tracking-[0.12em]",
              isLive
                ? "border border-orange-500/25 bg-orange-500/10 text-orange-400"
                : "border border-[#303035] bg-[#1b1b1f] text-zinc-500",
            )}
          >
            {isLive ? "LIVE" : "NOT LIVE"}
          </Badge>
        }
        actions={
          <Button
            type="button"
            size="xs"
            onClick={handlePresent}
            title="Present this slide (or press Space when not typing in the editor)"
            className="gap-1 rounded-md bg-orange-500/15 px-2 text-[11px] font-semibold text-orange-300 hover:bg-orange-500/25"
          >
            <Play className="size-3 fill-current" />
            Present
            <kbd className="ml-0.5 rounded-sm bg-black/25 px-1 py-0.5 font-mono text-[10px] font-semibold leading-none text-orange-200/80">
              Space
            </kbd>
          </Button>
        }
      />

      {/* Deck toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[#27272a] bg-[#101012] px-3 py-2">
        <Input
          ref={titleInputRef}
          value={draft.title}
          onChange={(event) =>
            onChange({
              title: event.target.value,
              updatedAt: new Date().toISOString(),
            })
          }
          placeholder="Untitled slide"
          aria-label="Slide title"
          className={cn(fieldClass, "h-8 min-w-0 flex-1 text-[13px]")}
        />
        <div className="flex items-center gap-1 rounded-lg bg-[#0f0f11] p-0.5 shadow-[inset_0_0_0_1px_#27272a]">
          <button
            type="button"
            onClick={() => switchMode("visual")}
            className={cn(
              segmentedButton,
              mode === "visual" ? activeSegment : idleSegment,
            )}
          >
            Visual Edit
          </button>
          <button
            type="button"
            onClick={() => switchMode("text")}
            className={cn(
              segmentedButton,
              mode === "text" ? activeSegment : idleSegment,
            )}
          >
            Text Edit
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {mode === "visual" ? (
          <div className="flex min-h-0 min-w-0 flex-1">
            {/* Slide list */}
            <div className="flex w-[108px] shrink-0 flex-col border-r border-[#27272a] bg-[#111113]">
              <div className="flex h-8 shrink-0 items-center justify-between border-b border-[#27272a] px-2 text-[9px] font-semibold uppercase tracking-[0.14em] text-zinc-600">
                <span>Slides</span>
                <span>{deck.slides.length}</span>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
                <div className="space-y-1.5">
                  {deck.slides.map((deckSlide, index) => {
                    const active = index === selectedIndex;
                    const previewText =
                      deckSlide.items
                        .filter(isTextualItem)
                        .map((item) =>
                          item.kind === "text" ? item.text : item.variable,
                        )
                        .join(" · ")
                        .trim() || "Empty slide";
                    return (
                      <button
                        key={deckSlide.id}
                        type="button"
                        onClick={() => {
                          setSelectedIndex(index);
                          setSelectedItemId(null);
                        }}
                        className={cn(
                          "group block w-full rounded-md border p-1 text-left transition-colors",
                          active
                            ? "border-sky-400/60 bg-sky-500/10"
                            : "border-transparent hover:border-[#2c2c31] hover:bg-white/[0.03]",
                        )}
                      >
                        {deckSlide.section ? (
                          <span className="mb-1 block truncate px-0.5 text-[8px] font-semibold uppercase tracking-[0.12em] text-sky-400/80">
                            {deckSlide.section}
                          </span>
                        ) : null}
                        <span
                          className="flex aspect-video w-full items-center justify-center overflow-hidden rounded-[4px] px-1.5 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]"
                          style={backgroundPreviewStyle(deckSlide.background)}
                        >
                          <span className="line-clamp-2 text-center text-[7px] font-medium leading-tight text-white/85">
                            {previewText}
                          </span>
                        </span>
                        <span className="mt-1 flex items-center justify-between px-0.5 text-[9px] text-zinc-500">
                          <span>Slide {index + 1}</span>
                          {deckSlide.background.type !== "solid" ? (
                            <span className="text-sky-400/70">
                              {deckSlide.background.type === "animated"
                                ? "Anim"
                                : deckSlide.background.type === "image"
                                  ? "Img"
                                  : "Grad"}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="mt-1.5 flex gap-1">
                  <button
                    type="button"
                    onClick={addDeckSlide}
                    title="Add slide"
                    className="flex h-6 flex-1 items-center justify-center rounded-md bg-white/[0.05] text-zinc-500 transition-colors hover:bg-white/[0.1] hover:text-zinc-200"
                  >
                    <Plus className="size-3" />
                  </button>
                  <button
                    type="button"
                    onClick={duplicateDeckSlide}
                    title="Duplicate slide"
                    className="flex h-6 flex-1 items-center justify-center rounded-md bg-white/[0.05] text-zinc-500 transition-colors hover:bg-white/[0.1] hover:text-zinc-200"
                  >
                    <Copy className="size-3" />
                  </button>
                  <button
                    type="button"
                    onClick={deleteDeckSlide}
                    title="Delete slide"
                    className="flex h-6 flex-1 items-center justify-center rounded-md bg-white/[0.05] text-zinc-500 transition-colors hover:bg-red-500/15 hover:text-red-300"
                  >
                    <Trash2 className="size-3" />
                  </button>
                </div>
              </div>
            </div>

            {/* Canvas */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto p-3">
              <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-600">
                <span>
                  Slide {selectedIndex + 1} of {deck.slides.length}
                  {selectedSlide.section
                    ? ` · ${selectedSlide.section}`
                    : ""}
                </span>
                <span>16:9 · Safe area</span>
              </div>
              <div className="overflow-hidden rounded-lg shadow-[0_18px_45px_-26px_rgba(0,0,0,0.9)]">
                <SlideCanvas
                  slide={selectedSlide}
                  context={{
                    title: draft.title,
                    slideNumber: selectedIndex + 1,
                    totalSlides: deck.slides.length,
                  }}
                  selectedItemId={selectedItemId}
                  onSelectItem={(itemId) => setSelectedItemId(itemId)}
                  onItemContextMenu={handleCanvasContextMenu}
                  interactive
                  showSafeArea
                />
              </div>
              <p className="mt-2 text-[10px] leading-relaxed text-zinc-600">
                Click an item to select it. Right-click a text box to insert a
                variable. Drag handles are intentionally omitted; position is
                controlled from the Items tab.
              </p>
            </div>

            {/* Inspector */}
            <div className="flex w-[214px] shrink-0 flex-col border-l border-[#27272a] bg-[#111113]">
              <div className="flex shrink-0 items-center gap-0.5 border-b border-[#27272a] p-1">
                {INSPECTOR_TABS.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => setTab(entry.id)}
                    className={cn(
                      "flex-1 rounded-md px-1 py-1.5 text-[10px] font-semibold transition-colors",
                      tab === entry.id
                        ? "bg-sky-500/15 text-sky-200"
                        : "text-zinc-500 hover:bg-white/[0.04] hover:text-zinc-300",
                    )}
                  >
                    {entry.label}
                  </button>
                ))}
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
                {tab === "text" ? (
                  <div className="grid gap-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                        Text boxes
                      </span>
                      <button
                        type="button"
                        onClick={addTextItem}
                        className="flex size-6 items-center justify-center rounded-md bg-white/[0.05] text-zinc-400 hover:bg-white/[0.1] hover:text-zinc-100"
                        title="Add text box"
                      >
                        <Plus className="size-3" />
                      </button>
                    </div>
                    {selectedSlide.items.filter(isTextualItem).length === 0 ? (
                      <p className="rounded-lg border border-dashed border-[#2a2a2f] px-2.5 py-3 text-[11px] leading-relaxed text-zinc-600">
                        No text boxes yet. Add one above.
                      </p>
                    ) : (
                      selectedSlide.items
                        .filter(isTextualItem)
                        .map((item) => {
                          const active = item.id === selectedItemId;
                          return (
                            <div
                              key={item.id}
                              onFocus={() => setSelectedItemId(item.id)}
                              className={cn(
                                "rounded-lg border p-2",
                                active
                                  ? "border-sky-400/40 bg-sky-500/[0.05]"
                                  : "border-[#27272a] bg-[#0f0f11]",
                              )}
                            >
                              <div className="mb-1.5 flex items-center justify-between">
                                <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-500">
                                  {item.kind === "variable" ? (
                                    <Braces className="size-3" />
                                  ) : (
                                    <Type className="size-3" />
                                  )}
                                  {item.kind === "variable"
                                    ? "Variable"
                                    : "Text"}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => removeItem(item.id)}
                                  title="Remove item"
                                  className="flex size-5 items-center justify-center rounded text-zinc-600 hover:bg-red-500/10 hover:text-red-400"
                                >
                                  <Trash2 className="size-3" />
                                </button>
                              </div>
                              {item.kind === "variable" ? (
                                <select
                                  value={item.variable}
                                  onChange={(event) =>
                                    updateSelectedText(item, event.target.value)
                                  }
                                  className={cn(fieldClass, "h-8 w-full rounded-lg px-2 outline-none")}
                                >
                                  {SLIDE_VARIABLES.map((entry) => (
                                    <option
                                      key={entry.token}
                                      value={entry.token}
                                      className="bg-[#141416]"
                                    >
                                      {entry.token} — {entry.label}
                                    </option>
                                  ))}
                                  {!SLIDE_VARIABLES.some(
                                    (entry) =>
                                      entry.token === item.variable,
                                  ) ? (
                                    <option value={item.variable}>
                                      {item.variable}
                                    </option>
                                  ) : null}
                                </select>
                              ) : (
                                <textarea
                                  value={item.text}
                                  onChange={(event) =>
                                    updateSelectedText(item, event.target.value)
                                  }
                                  rows={3}
                                  placeholder="Type text…"
                                  className={textareaClass}
                                />
                              )}
                            </div>
                          );
                        })
                    )}
                  </div>
                ) : null}

                {tab === "style" ? (
                  selectedTextItem ? (
                    <div className="grid gap-3">
                      <div>
                        <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                          Typography
                        </div>
                        <label className="mb-2 grid gap-1">
                          <span className="flex items-center justify-between text-[10px] text-zinc-500">
                            <span>Size</span>
                            <span className="font-mono text-zinc-400">
                              {selectedTextItem.fontSize}
                            </span>
                          </span>
                          <input
                            type="range"
                            min={10}
                            max={120}
                            value={selectedTextItem.fontSize}
                            onChange={(event) =>
                              patchItem(selectedTextItem.id, {
                                fontSize: Number(event.target.value),
                              })
                            }
                            className="w-full accent-sky-400"
                          />
                        </label>
                        <div className="mb-2 flex items-center gap-1.5">
                          <input
                            type="color"
                            value={selectedTextItem.color}
                            onChange={(event) =>
                              patchItem(selectedTextItem.id, {
                                color: event.target.value,
                              })
                            }
                            className="h-7 w-8 cursor-pointer overflow-hidden rounded border-0 bg-transparent p-0"
                            title="Text colour"
                          />
                          <Input
                            value={selectedTextItem.color}
                            onChange={(event) =>
                              patchItem(selectedTextItem.id, {
                                color: event.target.value,
                              })
                            }
                            className={cn(fieldClass, "h-7 flex-1 font-mono text-[11px]")}
                          />
                        </div>
                        <div className="mb-2 flex items-center gap-1">
                          {(
                            [
                              ["left", AlignLeft],
                              ["center", AlignCenter],
                              ["right", AlignRight],
                            ] as const
                          ).map(([align, Icon]) => (
                            <button
                              key={align}
                              type="button"
                              title={`Align ${align}`}
                              onClick={() =>
                                patchItem(selectedTextItem.id, {
                                  align: align as SlideTextAlign,
                                })
                              }
                              className={cn(
                                "flex h-7 flex-1 items-center justify-center rounded-md",
                                selectedTextItem.align === align
                                  ? "bg-sky-500/20 text-sky-200"
                                  : "bg-white/[0.05] text-zinc-500 hover:text-zinc-200",
                              )}
                            >
                              <Icon className="size-3.5" />
                            </button>
                          ))}
                        </div>
                        <div className="flex items-center gap-1">
                          {(["normal", "semibold", "bold"] as const).map(
                            (weight) => (
                              <button
                                key={weight}
                                type="button"
                                onClick={() =>
                                  patchItem(selectedTextItem.id, { weight })
                                }
                                className={cn(
                                  "flex h-7 flex-1 items-center justify-center rounded-md text-[10px] font-semibold capitalize",
                                  selectedTextItem.weight === weight
                                    ? "bg-sky-500/20 text-sky-200"
                                    : "bg-white/[0.05] text-zinc-500 hover:text-zinc-200",
                                )}
                              >
                                {weight === "semibold"
                                  ? "Semi"
                                  : weight}
                              </button>
                            ),
                          )}
                        </div>
                      </div>

                      <div>
                        <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                          Fit
                        </div>
                        <select
                          value={selectedTextItem.fit}
                          onChange={(event) =>
                            patchItem(selectedTextItem.id, {
                              fit: event.target.value as SlideTextFit,
                            })
                          }
                          className={cn(fieldClass, "h-8 w-full rounded-lg px-2 outline-none")}
                        >
                          <option value="fixed">Fixed size</option>
                          <option value="shrink">Shrink to fit</option>
                          <option value="grow">Grow to fit</option>
                        </select>
                      </div>

                      <label className="flex items-center justify-between gap-2 rounded-lg border border-[#27272a] bg-[#0f0f11] px-2.5 py-2">
                        <span className="text-[11px] text-zinc-300">
                          Line-by-line reveal
                        </span>
                        <input
                          type="checkbox"
                          checked={selectedTextItem.reveal === "line"}
                          onChange={(event) =>
                            patchItem(selectedTextItem.id, {
                              reveal: event.target.checked ? "line" : "none",
                            })
                          }
                          className="size-3.5 accent-sky-500"
                        />
                      </label>
                    </div>
                  ) : (
                    <p className="rounded-lg border border-dashed border-[#2a2a2f] px-2.5 py-3 text-[11px] leading-relaxed text-zinc-600">
                      Select a text box on the canvas or in the Text tab to
                      style it.
                    </p>
                  )
                ) : null}

                {tab === "items" ? (
                  <div className="grid gap-2.5">
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        onClick={addTextItem}
                        className="flex flex-col items-center gap-1 rounded-lg border border-[#27272a] bg-[#0f0f11] px-1 py-2 text-[10px] text-zinc-400 transition-colors hover:border-sky-400/40 hover:text-sky-200"
                      >
                        <Type className="size-3.5" />
                        Text
                      </button>
                      <button
                        type="button"
                        onClick={() => void addMediaItem()}
                        className="flex flex-col items-center gap-1 rounded-lg border border-[#27272a] bg-[#0f0f11] px-1 py-2 text-[10px] text-zinc-400 transition-colors hover:border-sky-400/40 hover:text-sky-200"
                      >
                        <ImagePlus className="size-3.5" />
                        Media
                      </button>
                      <button
                        type="button"
                        onClick={addVariableItem}
                        className="flex flex-col items-center gap-1 rounded-lg border border-[#27272a] bg-[#0f0f11] px-1 py-2 text-[10px] text-zinc-400 transition-colors hover:border-sky-400/40 hover:text-sky-200"
                      >
                        <Braces className="size-3.5" />
                        Variable
                      </button>
                    </div>

                    {selectedSlide.items.length === 0 ? (
                      <p className="rounded-lg border border-dashed border-[#2a2a2f] px-2.5 py-3 text-[11px] leading-relaxed text-zinc-600">
                        This slide has no items. Add text, media or a variable.
                      </p>
                    ) : (
                      <div className="grid gap-1.5">
                        {selectedSlide.items.map((item, index) => {
                          const active = item.id === selectedItemId;
                          return (
                            <div
                              key={item.id}
                              className={cn(
                                "rounded-lg border p-1.5",
                                active
                                  ? "border-sky-400/40 bg-sky-500/[0.05]"
                                  : "border-[#27272a] bg-[#0f0f11]",
                              )}
                            >
                              <button
                                type="button"
                                onClick={() => setSelectedItemId(item.id)}
                                className="flex w-full items-center gap-1.5 text-left"
                              >
                                <span
                                  className={cn(
                                    "flex size-5 shrink-0 items-center justify-center rounded",
                                    active
                                      ? "bg-sky-500/20 text-sky-200"
                                      : "bg-white/[0.05] text-zinc-500",
                                  )}
                                >
                                  {item.kind === "media" ? (
                                    <ImageIcon className="size-3" />
                                  ) : item.kind === "variable" ? (
                                    <Braces className="size-3" />
                                  ) : (
                                    <Type className="size-3" />
                                  )}
                                </span>
                                <span className="min-w-0 flex-1 truncate text-[11px] text-zinc-300">
                                  {itemLabel(item)}
                                </span>
                                <span className="text-[9px] uppercase tracking-[0.1em] text-zinc-600">
                                  {item.kind}
                                </span>
                              </button>
                              <div className="mt-1 flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => moveItem(item.id, -1)}
                                  disabled={index === 0}
                                  className="flex h-5 flex-1 items-center justify-center rounded bg-white/[0.04] text-[9px] text-zinc-500 hover:text-zinc-200 disabled:opacity-30"
                                >
                                  Up
                                </button>
                                <button
                                  type="button"
                                  onClick={() => moveItem(item.id, 1)}
                                  disabled={
                                    index === selectedSlide.items.length - 1
                                  }
                                  className="flex h-5 flex-1 items-center justify-center rounded bg-white/[0.04] text-[9px] text-zinc-500 hover:text-zinc-200 disabled:opacity-30"
                                >
                                  Down
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeItem(item.id)}
                                  className="flex h-5 flex-1 items-center justify-center rounded bg-white/[0.04] text-zinc-500 hover:bg-red-500/15 hover:text-red-300"
                                >
                                  Remove
                                </button>
                              </div>
                              {active ? (
                                <div className="mt-2 grid grid-cols-4 gap-1">
                                  {(
                                    ["x", "y", "width", "height"] as const
                                  ).map((field) => {
                                    const isPosition =
                                      field === "x" || field === "y";
                                    return (
                                      <label
                                        key={field}
                                        className="grid gap-0.5 text-[8px] font-semibold uppercase tracking-[0.1em] text-zinc-600"
                                      >
                                        {field === "width"
                                          ? "W"
                                          : field === "height"
                                            ? "H"
                                            : field.toUpperCase()}
                                        <input
                                          type="number"
                                          min={isPosition ? -50 : 1}
                                          max={isPosition ? 150 : 200}
                                          value={Math.round(item[field])}
                                          onChange={(event) => {
                                            const raw = Number(
                                              event.target.value,
                                            );
                                            if (!Number.isFinite(raw)) return;
                                            const clamped = Math.min(
                                              isPosition ? 150 : 200,
                                              Math.max(
                                                isPosition ? -50 : 1,
                                                raw,
                                              ),
                                            );
                                            patchItem(item.id, {
                                              [field]: clamped,
                                            } as Partial<SlideItem>);
                                          }}
                                          className="h-6 w-full rounded bg-[#0f0f11] px-1 text-[10px] text-zinc-300 shadow-[inset_0_0_0_1px_#27272a] outline-none focus:shadow-[inset_0_0_0_1px_rgba(59,130,246,0.55)]"
                                        />
                                      </label>
                                    );
                                  })}
                                </div>
                              ) : null}
                              {active && selectedMediaItem ? (
                                <div className="mt-2 flex items-center gap-1">
                                  {(["contain", "cover"] as const).map((fit) => (
                                    <button
                                      key={fit}
                                      type="button"
                                      onClick={() =>
                                        patchItem(item.id, { fit })
                                      }
                                      className={cn(
                                        "flex h-6 flex-1 items-center justify-center rounded-md text-[10px] capitalize",
                                        selectedMediaItem.fit === fit
                                          ? "bg-sky-500/20 text-sky-200"
                                          : "bg-white/[0.05] text-zinc-500 hover:text-zinc-200",
                                      )}
                                    >
                                      {fit}
                                    </button>
                                  ))}
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {selectedMediaItem ? (
                      <p className="text-[10px] leading-relaxed text-zinc-600">
                        {selectedMediaItem.mediaName || "Media item"} ·{" "}
                        {selectedMediaItem.mediaType || "file"}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {tab === "background" ? (
                  <div className="grid gap-2.5">
                    <div className="grid grid-cols-4 gap-1 rounded-lg bg-[#0f0f11] p-0.5 shadow-[inset_0_0_0_1px_#27272a]">
                      {(
                        ["solid", "gradient", "image", "animated"] as const
                      ).map((type) => (
                        <button
                          key={type}
                          type="button"
                          onClick={() => patchBackground({ type })}
                          className={cn(
                            "rounded-md py-1 text-[9px] font-semibold capitalize",
                            selectedSlide.background.type === type
                              ? activeSegment
                              : idleSegment,
                          )}
                        >
                          {type}
                        </button>
                      ))}
                    </div>

                    {selectedSlide.background.type === "solid" ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          type="color"
                          value={selectedSlide.background.color}
                          onChange={(event) =>
                            patchBackground({ color: event.target.value })
                          }
                          className="h-8 w-9 cursor-pointer overflow-hidden rounded border-0 bg-transparent p-0"
                        />
                        <Input
                          value={selectedSlide.background.color}
                          onChange={(event) =>
                            patchBackground({ color: event.target.value })
                          }
                          className={cn(fieldClass, "h-8 flex-1 font-mono uppercase")}
                        />
                      </div>
                    ) : null}

                    {selectedSlide.background.type === "gradient" ? (
                      <div className="grid gap-2">
                        <div className="grid grid-cols-2 gap-1.5">
                          <label className="grid gap-1 text-[10px] text-zinc-500">
                            From
                            <input
                              type="color"
                              value={selectedSlide.background.gradientFrom}
                              onChange={(event) =>
                                patchBackground({
                                  gradientFrom: event.target.value,
                                })
                              }
                              className="h-8 w-full cursor-pointer rounded border-0 bg-transparent p-0"
                            />
                          </label>
                          <label className="grid gap-1 text-[10px] text-zinc-500">
                            To
                            <input
                              type="color"
                              value={selectedSlide.background.gradientTo}
                              onChange={(event) =>
                                patchBackground({
                                  gradientTo: event.target.value,
                                })
                              }
                              className="h-8 w-full cursor-pointer rounded border-0 bg-transparent p-0"
                            />
                          </label>
                        </div>
                        <label className="grid gap-1 text-[10px] text-zinc-500">
                          <span className="flex justify-between">
                            <span>Angle</span>
                            <span className="font-mono text-zinc-400">
                              {selectedSlide.background.gradientAngle}°
                            </span>
                          </span>
                          <input
                            type="range"
                            min={0}
                            max={360}
                            value={selectedSlide.background.gradientAngle}
                            onChange={(event) =>
                              patchBackground({
                                gradientAngle: Number(event.target.value),
                              })
                            }
                            className="w-full accent-sky-400"
                          />
                        </label>
                      </div>
                    ) : null}

                    {selectedSlide.background.type === "image" ? (
                      <div className="grid gap-2">
                        {selectedSlide.background.mediaPath ? (
                          <div className="flex items-center gap-2 rounded-lg border border-[#27272a] bg-[#0f0f11] p-2">
                            <ImageIcon className="size-3.5 shrink-0 text-zinc-500" />
                            <span className="min-w-0 flex-1 truncate text-[11px] text-zinc-300">
                              {selectedSlide.background.mediaName ||
                                "Background image"}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                patchBackground({
                                  mediaPath: "",
                                  mediaType: "",
                                  mediaName: "",
                                })
                              }
                              className="flex size-5 items-center justify-center rounded text-zinc-600 hover:bg-red-500/10 hover:text-red-400"
                            >
                              <Trash2 className="size-3" />
                            </button>
                          </div>
                        ) : (
                          <p className="text-[10px] leading-relaxed text-zinc-600">
                            No background image selected.
                          </p>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            void (async () => {
                              const media = await onImportItemMedia().catch(
                                () => null,
                              );
                              if (media) {
                                patchBackground({
                                  mediaPath: media.path,
                                  mediaType: media.mediaType,
                                  mediaName: media.name,
                                });
                              } else if (!isTauri()) {
                                fileInputRef.current?.click();
                              }
                            })();
                          }}
                          className="gap-1.5 border-[#2b2b2f] bg-transparent text-[11px] text-zinc-300 hover:bg-white/[0.05] hover:text-white"
                        >
                          <ImagePlus className="size-3.5" />
                          Choose image
                        </Button>
                      </div>
                    ) : null}

                    {selectedSlide.background.type === "animated" ? (
                      <div className="grid gap-2">
                        <select
                          value={selectedSlide.background.animatedStyle}
                          onChange={(event) =>
                            patchBackground({
                              animatedStyle: event.target
                                .value as SlideBackground["animatedStyle"],
                            })
                          }
                          className={cn(fieldClass, "h-8 w-full rounded-lg px-2 outline-none")}
                        >
                          <option value="liquid">Liquid</option>
                          <option value="space-warp">Space warp</option>
                          <option value="glass">Glass</option>
                        </select>
                        <div className="grid grid-cols-2 gap-1.5">
                          <label className="grid gap-1 text-[10px] text-zinc-500">
                            Color A
                            <input
                              type="color"
                              value={
                                selectedSlide.background.animatedColors[0]
                              }
                              onChange={(event) =>
                                patchBackground({
                                  animatedColors: [
                                    event.target.value,
                                    selectedSlide.background.animatedColors[1],
                                  ],
                                })
                              }
                              className="h-8 w-full cursor-pointer rounded border-0 bg-transparent p-0"
                            />
                          </label>
                          <label className="grid gap-1 text-[10px] text-zinc-500">
                            Color B
                            <input
                              type="color"
                              value={
                                selectedSlide.background.animatedColors[1]
                              }
                              onChange={(event) =>
                                patchBackground({
                                  animatedColors: [
                                    selectedSlide.background.animatedColors[0],
                                    event.target.value,
                                  ],
                                })
                              }
                              className="h-8 w-full cursor-pointer rounded border-0 bg-transparent p-0"
                            />
                          </label>
                        </div>
                        <label className="flex items-center justify-between gap-2 rounded-lg border border-[#27272a] bg-[#0f0f11] px-2.5 py-2">
                          <span className="text-[11px] text-zinc-300">
                            Animate background
                          </span>
                          <input
                            type="checkbox"
                            checked={selectedSlide.background.animated}
                            onChange={(event) =>
                              patchBackground({
                                animated: event.target.checked,
                              })
                            }
                            className="size-3.5 accent-sky-500"
                          />
                        </label>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        ) : (
          /* Text edit mode */
          <div className="flex min-h-0 min-w-0 flex-1">
            <div className="flex min-h-0 min-w-0 flex-1 flex-col p-3">
              <div className="mb-2 flex items-center justify-between">
                <div>
                  <div className="text-[11px] font-semibold text-zinc-300">
                    Text Edit
                  </div>
                  <p className="text-[10px] leading-relaxed text-zinc-600">
                    Blank lines separate slides · [Section] creates groups ·
                    Title= names the deck · Alt + Enter splits at the cursor.
                  </p>
                </div>
                <Button
                  type="button"
                  size="xs"
                  onClick={() => applyTextValue(textValue)}
                  className="gap-1 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25"
                >
                  <Check className="size-3" />
                  Apply
                </Button>
              </div>
              <textarea
                ref={textareaRef}
                value={textValue}
                onChange={(event) => {
                  setTextValue(event.target.value);
                  setTextDirty(true);
                }}
                onBlur={() => {
                  if (textDirty) applyTextValue(textValue);
                }}
                onKeyDown={handleTextEditKeyDown}
                spellCheck={false}
                placeholder={
                  "Title=Sunday service\n\nWelcome to church\n\n[Announcements]\nYouth night Friday at 7 PM\n\nBaptism service next week"
                }
                className="min-h-0 flex-1 resize-none rounded-lg bg-[#0f0f11] px-3 py-2.5 font-mono text-[12px] leading-relaxed text-zinc-200 outline-none placeholder:text-zinc-600 shadow-[inset_0_0_0_1px_#2a2a2f] focus:shadow-[inset_0_0_0_1px_rgba(59,130,246,0.55)]"
              />
              <div className="mt-2 flex items-center justify-between text-[10px] text-zinc-600">
                <span>
                  {deck.slides.length}{" "}
                  {deck.slides.length === 1 ? "slide" : "slides"} in current
                  deck
                </span>
                <span>{textDirty ? "Unsaved changes — blur or Apply" : "Synced"}</span>
              </div>
            </div>

            {/* Preview + background shortcut */}
            <div className="flex w-[214px] shrink-0 flex-col border-l border-[#27272a] bg-[#111113] p-2.5">
              <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                Preview · slide {selectedIndex + 1}
              </div>
              <div className="overflow-hidden rounded-lg shadow-[0_18px_45px_-26px_rgba(0,0,0,0.9)]">
                <SlideCanvas
                  slide={selectedSlide}
                  context={{
                    title: draft.title,
                    slideNumber: selectedIndex + 1,
                    totalSlides: deck.slides.length,
                  }}
                />
              </div>
              <p className="mt-2 text-[10px] leading-relaxed text-zinc-600">
                Switch to Visual Edit to style individual boxes, add media and
                change backgrounds.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Hidden input used outside Tauri or when no native picker is available */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,video/*"
        className="hidden"
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          const file = event.target.files?.[0];
          if (file) {
            if (tab === "background" && mode === "visual") {
              const mediaType = file.type.startsWith("video/")
                ? "video"
                : "image";
              patchBackground({
                mediaPath: URL.createObjectURL(file),
                mediaType,
                mediaName: file.name,
              });
            } else {
              handleItemMediaFile(file);
            }
          }
          event.target.value = "";
        }}
      />

      {variableMenu ? (
        <>
          <button
            type="button"
            aria-label="Close variable menu"
            className="fixed inset-0 z-[90] cursor-default"
            onClick={() => setVariableMenu(null)}
            onContextMenu={(event) => {
              event.preventDefault();
              setVariableMenu(null);
            }}
          />
          <div
            className="fixed z-[100] w-48 overflow-hidden rounded-lg border border-[#2a2a2f] bg-[#161619] p-1 shadow-2xl shadow-black/70"
            style={{ left: variableMenu.x, top: variableMenu.y }}
          >
            <div className="px-2 py-1.5 text-[9px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
              Insert variable
            </div>
            {SLIDE_VARIABLES.map((entry) => (
              <button
                key={entry.token}
                type="button"
                onClick={() =>
                  insertVariable(variableMenu.itemId, entry.token)
                }
                className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[11px] text-zinc-300 hover:bg-white/[0.07] hover:text-white"
              >
                <span className="font-mono text-sky-300">{entry.token}</span>
                <span className="text-[10px] text-zinc-500">
                  {entry.label}
                </span>
              </button>
            ))}
          </div>
        </>
      ) : null}

      <div className="flex h-8 shrink-0 items-center justify-center gap-2 border-t border-[#27272a] text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
        <span>Space present</span>
        <span className="text-zinc-800">·</span>
        <span>Alt+Enter new slide</span>
        <span className="text-zinc-800">·</span>
        <span>Esc clear</span>
      </div>
    </Panel>
  );
}
