import { useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import {
  Copy,
  ImagePlus,
  Layers,
  Loader2,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  Video,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Panel } from "@/components/studio-panel";
import { slideDisplayTitle, type Slide } from "@/data/media";
import {
  deckFromSlide,
  deckTypeLabel,
  formatEditedAt,
  slideDocumentCount,
} from "@/lib/slide-deck";
import { mediaUrl } from "@/lib/projector";

type SlidesListPanelProps = {
  slides: Slide[];
  selectedId: number | null;
  loading: boolean;
  error: string | null;
  search: string;
  onSearchChange: (value: string) => void;
  onSelect: (slide: Slide) => void;
  onCreate: () => void;
  onDelete: (id: number) => void;
  onRename: (id: number, title: string) => void;
  onDuplicate: (id: number) => void;
  onImportMedia: () => void;
  onMediaFile: (file: File) => void;
  onPresentMedia: (slide: Slide) => void;
  className?: string;
};

export function SlidesListPanel({
  slides,
  selectedId,
  loading,
  error,
  search,
  onSearchChange,
  onSelect,
  onCreate,
  onDelete,
  onRename,
  onDuplicate,
  onImportMedia,
  onMediaFile,
  onPresentMedia,
  className,
}: SlidesListPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [renameTarget, setRenameTarget] = useState<Slide | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const filteredSlides = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return slides;
    return slides.filter((slide) =>
      slideDisplayTitle(slide.title).toLowerCase().includes(query),
    );
  }, [slides, search]);

  const mediaSlides = useMemo(
    () => slides.filter((slide) => slide.mediaPath && slide.mediaType),
    [slides],
  );

  const chooseMedia = () => {
    if (isTauri()) onImportMedia();
    else fileInputRef.current?.click();
  };

  const openRename = (slide: Slide) => {
    setRenameTarget(slide);
    setRenameValue(slide.title);
  };

  const submitRename = () => {
    if (!renameTarget) return;
    onRename(renameTarget.id, renameValue.trim());
    setRenameTarget(null);
  };

  return (
    <Panel className={cn("flex flex-col", className)}>
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-[#27272a] px-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Layers className="size-4 shrink-0 text-zinc-500" strokeWidth={1.9} />
          <h2 className="truncate text-[14px] font-semibold tracking-[-0.01em] text-zinc-100">
            Slides
          </h2>
          <Badge
            variant="outline"
            className="h-4 rounded-md border-[#303035] bg-[#1b1b1f] px-1.5 text-[10px] font-semibold text-zinc-500"
          >
            {slides.length}
          </Badge>
        </div>
        <Button
          type="button"
          size="xs"
          onClick={onCreate}
          title="Create a new slide or quick slide (⌘/Ctrl + Alt + I pastes clipboard text)"
          className="shrink-0 gap-1 rounded-md bg-sky-500/15 px-2 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25"
        >
          <Plus className="size-3" />
          New Slide
        </Button>
      </div>

      <div className="shrink-0 space-y-2 border-b border-[#27272a] px-3 py-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-zinc-600" />
          <Input
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="Search slides by title…"
            className="h-8 bg-[#0f0f11] pl-8 pr-8 text-[12px] text-zinc-200 shadow-[inset_0_0_0_1px_#27272a] placeholder:text-zinc-600 focus-visible:shadow-[inset_0_0_0_1px_rgba(59,130,246,0.55)]"
          />
          {search ? (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              title="Clear search"
              className="absolute right-2 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-zinc-600 hover:bg-white/[0.06] hover:text-zinc-300"
            >
              <X className="size-3" />
            </button>
          ) : null}
        </div>

        <Button
          type="button"
          onClick={chooseMedia}
          className="h-8 w-full gap-2 rounded-lg bg-white/[0.06] text-[12px] font-medium text-zinc-200 hover:bg-white/[0.1]"
        >
          <ImagePlus className="size-3.5" />
          Add image or video
        </Button>
        <p className="text-[9px] font-medium uppercase tracking-[0.12em] text-zinc-600">
          PNG, JPG, WEBP, GIF, BMP, MP4, MOV, M4V, WEBM
        </p>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,video/*"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) onMediaFile(file);
            event.target.value = "";
          }}
        />
      </div>

      <div className="relative min-h-0 flex-1">
        <ScrollArea className="h-full">
          {loading ? (
            <div className="flex min-h-40 items-center justify-center gap-2 text-[12px] text-zinc-600">
              <Loader2 className="size-4 animate-spin text-sky-400" />
              Loading slides…
            </div>
          ) : slides.length === 0 ? (
            <div className="flex min-h-44 flex-col items-center justify-center px-6 py-6 text-center">
              <div className="flex size-10 items-center justify-center rounded-full border border-[#2b2b2f] bg-[#19191c]">
                <Layers className="size-4 text-zinc-600" />
              </div>
              <p className="mt-3 text-[13px] font-medium text-zinc-400">
                No slides yet
              </p>
              <p className="mt-1 text-[12px] leading-relaxed text-zinc-600">
                Create a blank slide, paste text, or add an image or video
                above.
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
          ) : filteredSlides.length === 0 ? (
            <div className="px-6 py-10 text-center">
              <p className="text-[12px] font-medium text-zinc-400">
                No slides match “{search.trim()}”
              </p>
              <button
                type="button"
                onClick={() => onSearchChange("")}
                className="mt-2 text-[11px] text-sky-400 hover:text-sky-300"
              >
                Clear search
              </button>
            </div>
          ) : (
            <div className="pb-2">
              {filteredSlides.map((slide) => {
                const active = slide.id === selectedId;
                const deck = deckFromSlide(slide);
                const slideCount = slideDocumentCount(slide);
                const typeLabel = deckTypeLabel(deck);
                const firstSlide = deck.slides[0];
                const firstBackground = firstSlide?.background;
                const previewMedia =
                  slide.mediaPath && slide.mediaType
                    ? { path: slide.mediaPath, type: slide.mediaType }
                    : (() => {
                        const item = firstSlide?.items.find(
                          (entry) =>
                            entry.kind === "media" && entry.mediaPath,
                        );
                        return item && item.kind === "media"
                          ? { path: item.mediaPath, type: item.mediaType }
                          : null;
                      })();
                const backgroundStyle =
                  firstBackground?.type === "gradient"
                    ? {
                        backgroundImage: `linear-gradient(${firstBackground.gradientAngle}deg, ${firstBackground.gradientFrom}, ${firstBackground.gradientTo})`,
                      }
                    : firstBackground?.type === "animated"
                      ? {
                          backgroundImage: `linear-gradient(135deg, ${firstBackground.animatedColors[0]}, ${firstBackground.animatedColors[1]})`,
                        }
                      : {
                          backgroundColor:
                            firstBackground?.color ||
                            slide.backgroundColor ||
                            "#101014",
                        };

                return (
                  <div
                    key={slide.id}
                    className={cn(
                      "group flex items-start gap-2 px-3 py-2.5 transition-colors",
                      active
                        ? "bg-sky-500/[0.08] shadow-[inset_2px_0_0_rgba(77,153,255,0.9)]"
                        : "hover:bg-white/[0.025]",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => onSelect(slide)}
                      className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
                    >
                      <span
                        className="relative mt-0.5 flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]"
                        style={backgroundStyle}
                      >
                        {previewMedia?.type === "image" && previewMedia.path ? (
                          <img
                            src={mediaUrl(previewMedia.path)}
                            alt=""
                            className="h-full w-full object-cover"
                            draggable={false}
                          />
                        ) : previewMedia?.type === "video" ? (
                          <Video className="size-3.5 text-zinc-200" />
                        ) : (
                          <span className="flex size-full items-center justify-center text-[9px] font-semibold text-white/65">
                            {slideCount}
                          </span>
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span
                          className={cn(
                            "block truncate text-[12px] font-semibold",
                            active ? "text-zinc-100" : "text-zinc-300",
                          )}
                        >
                          {slideDisplayTitle(slide.title)}
                        </span>
                        <span className="mt-0.5 block truncate text-[10px] font-medium uppercase tracking-[0.1em] text-zinc-500">
                          {slideCount} {slideCount === 1 ? "slide" : "slides"} ·{" "}
                          {typeLabel}
                        </span>
                        <span className="mt-0.5 block truncate text-[10px] text-zinc-600">
                          {formatEditedAt(slide.updatedAt)}
                        </span>
                      </span>
                    </button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          title="Slide actions"
                          aria-label={`Actions for ${slideDisplayTitle(slide.title)}`}
                          className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded text-zinc-600 opacity-0 transition-all hover:bg-white/[0.08] hover:text-zinc-200 data-[state=open]:bg-white/[0.08] data-[state=open]:text-zinc-200 group-hover:opacity-100"
                        >
                          <MoreHorizontal className="size-3.5" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="end"
                        className="w-40 min-w-[10rem] border border-[#27272a] bg-[#161619] text-zinc-200"
                      >
                        <DropdownMenuItem
                          onClick={() => openRename(slide)}
                          className="gap-2 text-[12px] focus:bg-white/[0.08] focus:text-zinc-100"
                        >
                          <Pencil className="size-3.5" />
                          Rename
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => onDuplicate(slide.id)}
                          className="gap-2 text-[12px] focus:bg-white/[0.08] focus:text-zinc-100"
                        >
                          <Copy className="size-3.5" />
                          Duplicate
                        </DropdownMenuItem>
                        <DropdownMenuSeparator className="bg-[#27272a]" />
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() => onDelete(slide.id)}
                          className="gap-2 text-[12px] text-red-400 focus:bg-red-500/10 focus:text-red-300"
                        >
                          <Trash2 className="size-3.5" />
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                );
              })}
            </div>
          )}

          <div className="border-t border-[#27272a] px-3 pb-4 pt-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                Media library
              </span>
              <span className="text-[10px] font-medium text-zinc-600">
                {mediaSlides.length}
              </span>
            </div>

            {mediaSlides.length === 0 ? (
              <div className="rounded-lg border border-dashed border-[#29292e] px-3 py-4 text-center text-[11px] leading-relaxed text-zinc-600">
                Saved images and videos will appear here. Click one to present
                it.
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {mediaSlides.map((slide) => {
                  const active = slide.id === selectedId;
                  return (
                    <div
                      key={slide.id}
                      className={cn(
                        "group relative overflow-hidden rounded-lg bg-black shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]",
                        active &&
                          "ring-2 ring-sky-500/70 ring-offset-1 ring-offset-[#141416]",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => onPresentMedia(slide)}
                        title={`Present ${slide.mediaName || "media"}`}
                        className="relative block aspect-video w-full overflow-hidden text-left"
                      >
                        {slide.mediaType === "image" ? (
                          <img
                            src={mediaUrl(slide.mediaPath)}
                            alt=""
                            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                            draggable={false}
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center bg-[#0b0b0d]">
                            <Video className="size-6 text-zinc-500" />
                          </div>
                        )}

                        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-black/5 to-transparent" />
                        <div className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-0 transition-opacity duration-200 group-hover:opacity-100">
                          <span className="flex size-8 items-center justify-center rounded-full bg-sky-500/95 text-white shadow-[0_8px_20px_rgba(0,0,0,0.5)]">
                            <Play className="size-4 fill-current" />
                          </span>
                        </div>

                        {slide.mediaType === "video" ? (
                          <span className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-black/60 px-1 py-0.5 text-[8px] font-bold uppercase tracking-[0.12em] text-white/80 backdrop-blur-sm">
                            Video
                          </span>
                        ) : null}

                        <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate px-1.5 pb-1.5 text-[9px] font-medium text-white/90">
                          {slide.mediaName || "Imported media"}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onDelete(slide.id)}
                        title="Delete media"
                        className="absolute right-1.5 top-1.5 z-10 flex size-6 items-center justify-center rounded-md bg-black/55 text-zinc-300 opacity-0 backdrop-blur-sm transition-all hover:bg-red-500/80 hover:text-white group-hover:opacity-100"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </ScrollArea>
      </div>

      <div className="flex h-8 shrink-0 items-center justify-between border-t border-[#27272a] px-3.5 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
        <span>
          {search.trim()
            ? `${filteredSlides.length} of ${slides.length}`
            : slides.length === 1
              ? "1 slide"
              : `${slides.length} slides`}
        </span>
        <span>{error ? "Database error" : "Click media to present"}</span>
      </div>

      {error ? (
        <p className="border-t border-red-500/10 bg-red-500/[0.04] px-3.5 py-2 text-[11px] text-red-400">
          {error}
        </p>
      ) : null}

      <Dialog
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null);
        }}
      >
        <DialogContent className="border border-[#27272a] bg-[#141416] text-zinc-200 shadow-2xl shadow-black/70 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-white">
              Rename slide
            </DialogTitle>
            <DialogDescription className="text-[12px] text-zinc-500">
              Update the title shown in the slide library.
            </DialogDescription>
          </DialogHeader>
          <Input
            value={renameValue}
            onChange={(event) => setRenameValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                submitRename();
              }
            }}
            autoFocus
            placeholder="Slide title"
            className="bg-[#0f0f11] text-[13px] text-zinc-200 shadow-[inset_0_0_0_1px_#2a2a2f] focus-visible:shadow-[inset_0_0_0_1px_rgba(59,130,246,0.55)]"
          />
          <DialogFooter className="mx-0 mb-0 rounded-b-xl border-t border-[#27272a] bg-[#101012] px-4 py-3">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setRenameTarget(null)}
              className="text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200"
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={submitRename}
              className="bg-sky-500 text-white hover:bg-sky-400"
            >
              Save name
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}
