import { Loader2, Plus, Play, ScanSearch, Sparkles, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Panel, PanelHeader, StatusDot } from "@/components/studio-panel";
import {
  formatReference,
  type Detection,
  type Verse,
} from "@/data/bible";

type RecentDetectionsPanelProps = {
  detections: Detection[];
  onAddToQueue: (verse: Verse) => void;
  onPresent: (verse: Verse) => void;
  onClearAll: () => void;
  className?: string;
};

export function RecentDetectionsPanel({
  detections,
  onAddToQueue,
  onPresent,
  onClearAll,
  className,
}: RecentDetectionsPanelProps) {
  return (
    <Panel className={cn("flex flex-col", className)}>
      <PanelHeader
        title="Recent detections"
        icon={ScanSearch}
        badge={
          <Badge
            variant="outline"
            className="ml-0.5 hidden h-4 rounded-md border-[#303035] bg-[#1b1b1f] px-1.5 text-[10px] font-semibold text-zinc-500 min-[1700px]:inline-flex"
          >
            {detections.length}
          </Badge>
        }
        actions={
          <button
            type="button"
            onClick={onClearAll}
            disabled={detections.length === 0}
            className="flex items-center gap-1.5 rounded px-1.5 py-1 text-[11px] font-medium uppercase tracking-[0.12em] text-zinc-600 transition-colors hover:bg-white/[0.04] hover:text-zinc-300 disabled:opacity-40"
          >
            <X className="size-3" />
            Clear all
          </button>
        }
      />

      <div className="relative min-h-0 flex-1">
        <ScrollArea className="h-full">
          <div className="space-y-2 p-2.5">
            {detections.length === 0 ? (
              <div className="flex h-full min-h-40 flex-col items-center justify-center px-6 text-center">
                <div className="flex size-9 items-center justify-center rounded-full border border-[#2b2b2f] bg-[#19191c]">
                  <ScanSearch className="size-4 text-zinc-600" />
                </div>
                <p className="mt-3 text-[13px] font-medium text-zinc-400">
                  No detections yet
                </p>
                <p className="mt-1 text-[12px] leading-relaxed text-zinc-600">
                  Scripture references will appear here as they are spoken.
                </p>
              </div>
            ) : (
              <>
                {detections
                  .filter((detection) => detection.pending)
                  .map((detection) => (
                    <article
                      key={detection.id}
                      className="rounded-lg border border-orange-500/20 bg-orange-500/[0.04] p-3"
                    >
                      <div className="flex items-center gap-1.5">
                        <Loader2 className="size-3 animate-spin text-orange-400" />
                        <span className="rounded border border-orange-500/25 bg-orange-500/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.1em] text-orange-300">
                          Checking…
                        </span>
                        <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-zinc-500">
                          AI fallback
                        </span>
                        <span className="ml-auto font-mono text-[10px] text-zinc-700">
                          now
                        </span>
                      </div>
                      <p className="mt-1.5 line-clamp-2 text-[13px] leading-[1.55] text-zinc-500">
                        {detection.raw}
                      </p>
                    </article>
                  ))}
                {detections
                  .filter((detection) => !detection.pending)
                  .map((detection) => (
                <article
                  key={detection.id}
                  className="group rounded-lg border border-[#27272a] bg-[#101012] p-3 transition-colors hover:border-[#34343a] hover:bg-[#161619]"
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        detection.kind === "paraphrase"
                          ? "bg-yellow-500"
                          : detection.kind === "direct"
                            ? "bg-emerald-500"
                            : "bg-zinc-500",
                      )}
                    />
                    <span
                      className={cn(
                        "rounded border px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.1em]",
                        detection.kind === "paraphrase"
                          ? "border-yellow-500/20 bg-yellow-500/10 text-yellow-300"
                          : detection.kind === "direct"
                            ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-300"
                            : "border-zinc-700 bg-zinc-800/40 text-zinc-400",
                      )}
                    >
                      {detection.kind === "paraphrase"
                        ? "PARAPHRASE MATCH"
                        : detection.kind === "direct"
                          ? "DIRECT REFERENCE"
                          : "REFERENCE"}
                    </span>
                    <span className="text-[11px] font-bold tracking-[0.1em] text-zinc-300">
                      {detection.confidence}%
                    </span>
                    <span className="text-[11px] font-semibold tracking-[0.11em] text-zinc-400">
                      {formatReference(detection)}
                    </span>
                    {detection.source === "deepseek" ? (
                      <span
                        title="Reference recovered by DeepSeek AI correction"
                        className="flex items-center gap-1 rounded bg-orange-500/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.1em] text-orange-300"
                      >
                        <Sparkles className="size-2.5" />
                        DeepSeek
                      </span>
                    ) : null}
                    <span className="ml-auto font-mono text-[10px] text-zinc-700">
                      {detection.detectedAt}
                    </span>
                  </div>

                  {detection.loading ? (
                    <p className="mt-1.5 flex items-center gap-1.5 text-[13px] leading-[1.55] text-zinc-500">
                      <Loader2 className="size-3 animate-spin text-orange-400" />
                      Loading verse…
                    </p>
                  ) : (
                    <p className="mt-1.5 line-clamp-2 text-[13px] leading-[1.55] text-zinc-500 transition-colors group-hover:text-zinc-400">
                      {detection.text}
                    </p>
                  )}

                  <div className="mt-2 flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={detection.loading}
                      onClick={() => onAddToQueue(detection)}
                      className="h-7 gap-1.5 border-[#2e2e33] bg-[#17171a] px-2.5 text-[11px] font-medium text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100"
                    >
                      <Plus className="size-3" />
                      Add to queue
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      disabled={detection.loading}
                      onClick={() => onPresent(detection)}
                      className={cn(
                        "h-7 gap-1.5 px-2.5 text-[11px] font-semibold",
                        "brand-gradient text-white hover:brightness-110",
                      )}
                    >
                      <Play className="size-3 fill-current" />
                      Present
                    </Button>
                    <span className="ml-auto font-mono text-[10px] text-zinc-700">
                      v{detection.verse}
                    </span>
                  </div>
                </article>
                  ))}
              </>
            )}
          </div>
        </ScrollArea>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[#141416] to-transparent" />
      </div>

      <div className="flex h-8 shrink-0 items-center justify-between border-t border-[#27272a] px-3.5 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
        <span className="flex items-center gap-1.5">
          <StatusDot className="text-orange-500" pulse />
          Auto-detect on
        </span>
        <span>Scripture engine</span>
      </div>
    </Panel>
  );
}
