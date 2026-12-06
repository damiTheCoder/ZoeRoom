import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Database,
  HardDrive,
  Loader2,
  Search,
  Tags,
  Zap,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Panel } from "@/components/studio-panel";
import {
  formatReference,
  type Translation,
  type Verse,
} from "@/data/bible";
import { emitVerseDragOver } from "@/lib/verseDrag";

const DRAG_PREVIEW_MAX_CHARS = 120;
const DRAG_THRESHOLD = 6;

function buildDragPreview(verse: Verse, translation: Translation) {
  const preview = document.createElement("div");
  preview.style.cssText = [
    "position: fixed",
    "top: 0",
    "left: 0",
    "z-index: 9999",
    "width: 320px",
    "box-sizing: border-box",
    "padding: 12px 14px",
    "border-radius: 12px",
    "border: 0",
    "background: #1b1b1f",
    "box-shadow: 0 0 0 3px #000, 0 0 0 4px rgba(59, 130, 246, 0.55), 0 20px 50px rgba(0, 0, 0, 0.72)",
    "color: #e4e4e7",
    "font-family: inherit",
    "opacity: 1",
    "pointer-events: none",
    "will-change: transform",
  ].join(";");

  const reference = document.createElement("div");
  reference.textContent = formatReference(verse, translation);
  reference.style.cssText =
    "font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: #60a5fa;";
  preview.appendChild(reference);

  const text = document.createElement("div");
  const excerpt =
    verse.text.length > DRAG_PREVIEW_MAX_CHARS
      ? `${verse.text.slice(0, DRAG_PREVIEW_MAX_CHARS).trimEnd()}…`
      : verse.text;
  text.textContent = excerpt;
  text.style.cssText =
    "margin-top: 6px; font-size: 12px; line-height: 1.5; color: #d4d4d8;";
  preview.appendChild(text);

  return preview;
}

type ScriptureBrowserPanelProps = {
  verses: Verse[];
  selectedVerse: Verse;
  translation: Translation;
  translationId: string;
  installedTranslations: {
    id: string;
    shortName: string;
    name: string;
  }[];
  onTranslationChange: (translationId: string) => void;
  listTitle: string;
  search: string;
  onSearchChange: (value: string) => void;
  onSearchSubmit: () => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  searchStatus: string | null;
  searchMatchKind: "direct" | "semantic" | null;
  searchError: boolean;
  searching: boolean;
  source: "sqlite" | "local";
  keywordSearch: boolean;
  autoPresent: boolean;
  onToggleKeyword: () => void;
  onToggleAutoPresent: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onSelectVerse: (verse: Verse) => void;
  onPresentVerse: (verse: Verse) => void;
  onAddToQueue: (verse: Verse) => void;
  className?: string;
};

export function ScriptureBrowserPanel({
  verses,
  selectedVerse,
  translation,
  translationId,
  installedTranslations,
  onTranslationChange,
  listTitle,
  search,
  onSearchChange,
  onSearchSubmit,
  searchInputRef,
  searchStatus,
  searchMatchKind,
  searchError,
  searching,
  source,
  keywordSearch,
  autoPresent,
  onToggleKeyword,
  onToggleAutoPresent,
  onPrevious,
  onNext,
  onSelectVerse,
  onPresentVerse,
  onAddToQueue,
  className,
}: ScriptureBrowserPanelProps) {
  const activeRowRef = useRef<HTMLButtonElement>(null);
  const [translationOpen, setTranslationOpen] = useState(false);
  const suppressClickRef = useRef(false);
  const cancelDragRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cancelDragRef.current?.();
    };
  }, []);

  const beginPointerDrag = (
    event: ReactPointerEvent<HTMLButtonElement>,
    verse: Verse,
  ) => {
    if (event.button !== 0 || event.pointerType === "touch" || verse.loading) {
      return;
    }

    const startX = event.clientX;
    const startY = event.clientY;
    let active = false;
    let overQueue = false;
    let preview: HTMLDivElement | null = null;

    const setOverQueue = (next: boolean) => {
      if (next === overQueue) return;
      overQueue = next;
      emitVerseDragOver(next);
    };

    const findDropTarget = (x: number, y: number) => {
      const hit = document
        .elementFromPoint(x, y)
        ?.closest<HTMLElement>("[data-verse-drop-target]");
      if (hit) return hit;

      // elementFromPoint can miss when the pointer is over a native scrollbar
      // or a transient overlay; fall back to the drop target's bounds.
      return (
        [...document.querySelectorAll<HTMLElement>("[data-verse-drop-target]")]
          .find((element) => {
            const rect = element.getBoundingClientRect();
            return (
              x >= rect.left &&
              x <= rect.right &&
              y >= rect.top &&
              y <= rect.bottom
            );
          }) ?? null
      );
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleCancel);
      window.removeEventListener("blur", cleanup);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      preview?.remove();
      preview = null;
      setOverQueue(false);
      cancelDragRef.current = null;
    };

    const handleMove = (moveEvent: PointerEvent) => {
      if (!active) {
        const distance = Math.hypot(
          moveEvent.clientX - startX,
          moveEvent.clientY - startY,
        );
        if (distance < DRAG_THRESHOLD) return;

        active = true;
        preview = buildDragPreview(verse, translation);
        document.body.appendChild(preview);
        document.body.style.userSelect = "none";
        document.body.style.cursor = "grabbing";
      }

      moveEvent.preventDefault();

      if (preview) {
        const x = Math.min(
          Math.max(8, moveEvent.clientX + 16),
          window.innerWidth - 336,
        );
        const y = Math.min(
          Math.max(8, moveEvent.clientY + 16),
          window.innerHeight - 140,
        );
        preview.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      }

      setOverQueue(Boolean(findDropTarget(moveEvent.clientX, moveEvent.clientY)));
    };

    const handleUp = (upEvent: PointerEvent) => {
      if (active) {
        const target = findDropTarget(upEvent.clientX, upEvent.clientY);
        if (target) {
          onAddToQueue(verse);
          suppressClickRef.current = true;
          window.setTimeout(() => {
            suppressClickRef.current = false;
          }, 350);
        }
      }

      cleanup();
    };

    const handleCancel = () => cleanup();

    cancelDragRef.current = cleanup;
    window.addEventListener("pointermove", handleMove, { passive: false });
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleCancel);
    window.addEventListener("blur", cleanup);
  };

  const handleVerseClick = (verse: Verse) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    onSelectVerse(verse);
  };

  const handleVerseDoubleClick = (verse: Verse) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    onPresentVerse(verse);
  };

  useEffect(() => {
    const row = activeRowRef.current;
    const viewport = row?.closest(
      '[data-slot="scroll-area-viewport"]',
    ) as HTMLElement | null;

    if (!row || !viewport) return;

    const rowRect = row.getBoundingClientRect();
    const viewportRect = viewport.getBoundingClientRect();
    const outside =
      rowRect.top < viewportRect.top || rowRect.bottom > viewportRect.bottom;

    if (outside) {
      viewport.scrollTo({
        top:
          viewport.scrollTop +
          rowRect.top -
          viewportRect.top -
          (viewportRect.height - rowRect.height) / 2,
        behavior: "auto",
      });
    }
  }, [selectedVerse.id]);

  return (
    <Panel className={cn("flex flex-col", className)}>
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-[#27272a] bg-[#101012] px-2.5">
        <Popover open={translationOpen} onOpenChange={setTranslationOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              role="combobox"
              aria-expanded={translationOpen}
              aria-label="Choose Bible translation"
              className="flex h-8 w-[112px] shrink-0 items-center justify-between gap-1 rounded-md border border-[#2e2e33] bg-[#18181b] px-2.5 text-[12px] font-bold uppercase tracking-[0.1em] text-zinc-300 transition-colors hover:bg-[#1d1d21]"
            >
              <span className="truncate">{translation}</span>
              <ChevronsUpDown className="size-3 shrink-0 text-zinc-600" />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-[300px] border-[#27272a] p-0">
            <Command>
              <CommandInput placeholder="Search translations…" autoFocus />
              <CommandList>
                <CommandEmpty>No translation found.</CommandEmpty>
                <CommandGroup heading="Installed translations">
                  {installedTranslations.map((option) => {
                    const selected = option.id === translationId;
                    return (
                      <CommandItem
                        key={option.id}
                        value={`${option.shortName} ${option.name} ${option.id}`}
                        onSelect={() => {
                          onTranslationChange(option.id);
                          setTranslationOpen(false);
                        }}
                        className={cn(
                          "gap-2 px-2 py-2 text-[12px]",
                          selected && "text-orange-200",
                        )}
                      >
                        <Check
                          className={cn(
                            "size-3 shrink-0",
                            selected ? "opacity-100" : "opacity-0",
                          )}
                        />
                        <span className="w-14 shrink-0 font-bold uppercase tracking-[0.08em]">
                          {option.shortName}
                        </span>
                        <span className="truncate text-zinc-500">
                          {option.name}
                        </span>
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>

        <div className="flex shrink-0 items-center rounded-md border border-[#2e2e33] bg-[#18181b] p-0.5">
          <button
            type="button"
            onClick={onToggleKeyword}
            className={cn(
              "flex h-7 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors",
              keywordSearch
                ? "bg-zinc-700/70 text-zinc-100 shadow-[0_1px_0_rgba(255,255,255,0.08)_inset]"
                : "text-zinc-500 hover:text-zinc-300",
            )}
          >
            <Tags className="size-3" />
            Keyword
          </button>
        </div>

        <button
          type="button"
          aria-pressed={autoPresent}
          aria-label="Auto-Present"
          title="Type a reference and push it live automatically after 200 ms"
          onClick={onToggleAutoPresent}
          className={cn(
            "flex h-8 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] font-semibold transition-colors",
            autoPresent
              ? "border-blue-500/50 bg-blue-500/15 text-blue-300 shadow-[0_0_12px_rgba(59,130,246,0.22)]"
              : "border-[#2e2e33] bg-[#18181b] text-zinc-500 hover:text-zinc-300",
          )}
        >
          <Zap
            className={cn("size-3", autoPresent && "fill-current")}
            strokeWidth={2.2}
          />
          Auto-Present
        </button>

        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-zinc-600" />
          <Input
            ref={searchInputRef}
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onSearchSubmit();
                return;
              }
              if (event.key === "ArrowDown" && verses.length > 0) {
                event.preventDefault();
                activeRowRef.current?.focus();
              }
            }}
            placeholder="REV22 10 or JN3 16"
            title={searchError ? "Verse not found" : undefined}
            className={cn(
              "h-8 border-[#2e2e33] bg-[#18181b] pl-7 pr-12 text-[12px] text-zinc-200 placeholder:text-zinc-600 focus-visible:border-blue-500/40 focus-visible:ring-blue-500/15",
              autoPresent &&
                "border-blue-500/70 shadow-[0_0_14px_rgba(59,130,246,0.3)] focus-visible:border-blue-400 focus-visible:ring-blue-500/30",
              searchError &&
                "border-red-500/80 bg-red-500/[0.06] text-red-200 shadow-[0_0_14px_rgba(239,68,68,0.25)] focus-visible:border-red-400 focus-visible:ring-red-500/30",
            )}
          />
          {searching ? (
            <Loader2 className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 animate-spin text-orange-400" />
          ) : (
            <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 rounded border border-[#333338] bg-[#141416] px-1 py-0.5 font-mono text-[10px] text-zinc-600">
              ⌘K
            </span>
          )}
          {searchError ? (
            <span className="pointer-events-none absolute left-0 top-9 z-30 whitespace-nowrap rounded-md border border-red-500/30 bg-[#1a0d0f] px-2 py-1 text-[11px] font-medium text-red-300 shadow-lg">
              Verse not found
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center rounded-md border border-[#2e2e33] bg-[#18181b]">
          <button
            type="button"
            onClick={onPrevious}
            title="Previous verse"
            aria-label="Previous verse"
            className="flex size-8 items-center justify-center rounded-l-md text-zinc-500 transition-colors hover:bg-white/[0.05] hover:text-zinc-200"
          >
            <ChevronLeft className="size-4" />
          </button>
          <span className="h-4 w-px bg-transparent" />
          <button
            type="button"
            onClick={onNext}
            title="Next verse"
            aria-label="Next verse"
            className="flex size-8 items-center justify-center rounded-r-md text-zinc-500 transition-colors hover:bg-white/[0.05] hover:text-zinc-200"
          >
            <ChevronRight className="size-4" />
          </button>
        </div>
      </div>

      <div className="flex h-6 shrink-0 items-center border-b border-[#27272a] bg-[#0d0d0f] px-4 text-[10px] font-medium tracking-[0.02em] text-zinc-600">
        Type Book+Chapter, Space, Verse. Example: REV22 10
      </div>

      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-[#27272a] px-4">
        <BookOpen className="size-3 shrink-0 text-orange-400" strokeWidth={1.9} />
        <h3 className="truncate text-[13px] font-semibold text-zinc-200">
          {listTitle}
        </h3>
        <span className="shrink-0 rounded border border-[#2e2e33] bg-[#1a1a1d] px-1 py-0.5 text-[10px] font-medium uppercase tracking-[0.1em] text-zinc-600">
          {verses.length} verses
        </span>
        {searchMatchKind ? (
          <span
            className={cn(
              "shrink-0 rounded border px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.1em]",
              searchMatchKind === "direct"
                ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-300"
                : "border-yellow-500/20 bg-yellow-500/10 text-yellow-300",
            )}
          >
            {searchMatchKind === "direct" ? "Direct Match" : "Semantic Match"}
          </span>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-2 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
          <span
            className={cn(
              "flex items-center gap-1",
              source === "sqlite" ? "text-emerald-400" : "text-amber-400/80",
            )}
            title={
              source === "sqlite"
                ? "Reading from the bundled SQLite Bible"
                : "SQLite unavailable — using the bundled local dataset"
            }
          >
            {source === "sqlite" ? (
              <Database className="size-2.5" />
            ) : (
              <HardDrive className="size-2.5" />
            )}
            {source === "sqlite" ? "SQLite" : "Local"}
          </span>
          <span className="size-0.5 rounded-full bg-zinc-700" />
          <span>{translation}</span>
          <span className="size-0.5 rounded-full bg-zinc-700" />
          <span>Chapter view</span>
        </div>
      </div>

      {searchStatus ? (
        <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-[#27272a] bg-[#0f0f11] px-4 text-[11px] text-zinc-500">
          <Search className="size-2.5 shrink-0 text-orange-400" />
          <span className="truncate">{searchStatus}</span>
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1">
        <ScrollArea className="h-full">
          <div className="space-y-0.5 p-1.5">
            {verses.length === 0 ? (
              <div className="flex min-h-40 flex-col items-center justify-center px-6 text-center">
                <div className="flex size-9 items-center justify-center rounded-full border border-[#2b2b2f] bg-[#19191c]">
                  <Search className="size-4 text-zinc-600" />
                </div>
                <p className="mt-3 text-[13px] font-medium text-zinc-400">
                  No verses found
                </p>
                <p className="mt-1 text-[12px] leading-relaxed text-zinc-600">
                  Try a reference like “Genesis 1:9” or a phrase from the
                  passage.
                </p>
              </div>
            ) : (
              verses.map((verse) => {
                const active = selectedVerse.id === verse.id;
                return (
                  <button
                    key={verse.id}
                    ref={active ? activeRowRef : undefined}
                    type="button"
                    draggable={false}
                    onPointerDown={(event) => beginPointerDrag(event, verse)}
                    onDragStart={(event) => event.preventDefault()}
                    onClick={() => handleVerseClick(verse)}
                    onDoubleClick={() => handleVerseDoubleClick(verse)}
                    title={`Preview ${formatReference(verse, translation)} · drag to queue · double-click to present`}
                    className={cn(
                      "group flex w-full cursor-grab select-none items-start gap-3 rounded-md border px-3 py-2.5 text-left transition-colors active:cursor-grabbing",
                      active
                        ? "border-orange-500/35 bg-orange-500/[0.09]"
                        : "border-transparent hover:border-[#2a2a2f] hover:bg-white/[0.025]",
                    )}
                  >
                    <span
                      className={cn(
                        "mt-0.5 w-4 shrink-0 text-right font-mono text-[11px] font-semibold",
                        active ? "text-orange-400" : "text-zinc-600",
                      )}
                    >
                      {verse.verse}
                    </span>
                    <span
                      className={cn(
                        "text-[13px] leading-[1.65]",
                        active
                          ? "text-zinc-100"
                          : "text-zinc-500 group-hover:text-zinc-300",
                      )}
                    >
                      {verse.text}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </ScrollArea>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[#141416] to-transparent" />
      </div>
    </Panel>
  );
}
