import { useRef } from "react";
import { isTauri } from "@tauri-apps/api/core";
import {
  ImagePlus,
  Layers,
  Loader2,
  Play,
  Plus,
  Trash2,
  Video,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Panel } from "@/components/studio-panel";
import { slideDisplayTitle, type Slide } from "@/data/media";
import { mediaUrl } from "@/lib/projector";

type SlidesListPanelProps = {
  slides: Slide[];
  selectedId: number | null;
  loading: boolean;
  error: string | null;
  onSelect: (slide: Slide) => void;
  onCreate: () => void;
  onDelete: (id: number) => void;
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
  onSelect,
  onCreate,
  onDelete,
  onImportMedia,
  onMediaFile,
  onPresentMedia,
  className,
}: SlidesListPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaSlides = slides.filter(
    (slide) => slide.mediaPath && slide.mediaType,
  );

  const chooseMedia = () => {
    if (isTauri()) onImportMedia();
    else fileInputRef.current?.click();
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
          className="shrink-0 gap-1 rounded-md bg-orange-500/15 px-2 text-[11px] font-semibold text-orange-300 hover:bg-orange-500/25"
        >
          <Plus className="size-3" />
          New
        </Button>
      </div>

      <div className="shrink-0 border-b border-[#27272a] px-3 py-3">
        <Button
          type="button"
          onClick={chooseMedia}
          className="h-9 w-full gap-2 rounded-lg bg-white/[0.06] text-[12px] font-medium text-zinc-200 hover:bg-white/[0.1]"
        >
          <ImagePlus className="size-4" />
          Add image or video
        </Button>
        <p className="mt-1.5 text-[9px] font-medium uppercase tracking-[0.12em] text-zinc-600">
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
              <Loader2 className="size-4 animate-spin text-orange-400" />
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
                Create a text slide, or add an image or video above.
              </p>
              <Button
                type="button"
                size="sm"
                onClick={onCreate}
                className="mt-3 gap-1.5 bg-orange-500/15 text-orange-300 hover:bg-orange-500/25"
              >
                <Plus className="size-3.5" />
                New text slide
              </Button>
            </div>
          ) : (
            <div className="pb-2">
              {slides.map((slide) => {
                const active = slide.id === selectedId;
                return (
                  <div
                    key={slide.id}
                    className={cn(
                      "group flex items-start gap-2 px-3 py-2.5 transition-colors",
                      active
                        ? "bg-orange-500/[0.08] shadow-[inset_2px_0_0_rgba(249,115,22,0.9)]"
                        : "hover:bg-white/[0.025]",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => onSelect(slide)}
                      className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
                    >
                      <span
                        className="relative mt-0.5 flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]"
                        style={{ backgroundColor: slide.backgroundColor }}
                      >
                        {slide.mediaType === "image" && slide.mediaPath ? (
                          <img
                            src={mediaUrl(slide.mediaPath)}
                            alt=""
                            className="h-full w-full object-cover"
                            draggable={false}
                          />
                        ) : slide.mediaType === "video" && slide.mediaPath ? (
                          <Video className="size-3.5 text-zinc-200" />
                        ) : null}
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
                        <span className="mt-0.5 block truncate text-[11px] leading-relaxed text-zinc-600">
                          {slide.content.trim() ||
                            slide.mediaName ||
                            "No body text"}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(slide.id)}
                      title="Delete slide"
                      className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded text-zinc-700 opacity-0 transition-all hover:bg-red-500/10 hover:text-red-400 group-hover:opacity-100"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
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
                          "ring-2 ring-orange-500/70 ring-offset-1 ring-offset-[#141416]",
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
                          <span className="flex size-8 items-center justify-center rounded-full bg-orange-500/95 text-white shadow-[0_8px_20px_rgba(0,0,0,0.5)]">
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
          {slides.length === 1 ? "1 slide" : `${slides.length} slides`}
        </span>
        <span>{error ? "Database error" : "Click media to present"}</span>
      </div>

      {error ? (
        <p className="border-t border-red-500/10 bg-red-500/[0.04] px-3.5 py-2 text-[11px] text-red-400">
          {error}
        </p>
      ) : null}
    </Panel>
  );
}
