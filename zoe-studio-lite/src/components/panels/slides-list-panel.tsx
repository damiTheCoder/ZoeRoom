import { Layers, Loader2, Plus, Trash2, Video } from "lucide-react";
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
  className,
}: SlidesListPanelProps) {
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

      <div className="relative min-h-0 flex-1">
        <ScrollArea className="h-full">
          {loading ? (
            <div className="flex h-full min-h-40 items-center justify-center gap-2 text-[12px] text-zinc-600">
              <Loader2 className="size-4 animate-spin text-orange-400" />
              Loading slides…
            </div>
          ) : slides.length === 0 ? (
            <div className="flex h-full min-h-48 flex-col items-center justify-center px-6 text-center">
              <div className="flex size-10 items-center justify-center rounded-full border border-[#2b2b2f] bg-[#19191c]">
                <Layers className="size-4 text-zinc-600" />
              </div>
              <p className="mt-3 text-[13px] font-medium text-zinc-400">
                No slides yet
              </p>
              <p className="mt-1 text-[12px] leading-relaxed text-zinc-600">
                Create a welcome screen, announcement, or any custom text slide.
              </p>
              <Button
                type="button"
                size="sm"
                onClick={onCreate}
                className="mt-3 gap-1.5 bg-orange-500/15 text-orange-300 hover:bg-orange-500/25"
              >
                <Plus className="size-3.5" />
                New slide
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
        </ScrollArea>
      </div>

      <div className="flex h-8 shrink-0 items-center justify-between border-t border-[#27272a] px-3.5 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
        <span>{slides.length === 1 ? "1 slide" : `${slides.length} slides`}</span>
        <span>{error ? "Database error" : "Space presents"}</span>
      </div>

      {error ? (
        <p className="border-t border-red-500/10 bg-red-500/[0.04] px-3.5 py-2 text-[11px] text-red-400">
          {error}
        </p>
      ) : null}
    </Panel>
  );
}
