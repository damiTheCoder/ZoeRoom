import {
  ListPlus,
  Loader2,
  Play,
  Radio,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Panel, PanelHeader, StatusDot } from "@/components/studio-panel";
import museIcon from "@/assets/muse-icon.svg";
import type { Detection, Verse } from "@/data/bible";

type RecentDetectionsPanelProps = {
  detections: Detection[];
  onClear: () => void;
  onAddToQueue: (verse: Verse) => void;
  onPresent: (verse: Verse) => void;
  className?: string;
};

export function RecentDetectionsPanel({
  detections,
  onClear,
  onAddToQueue,
  onPresent,
  className,
}: RecentDetectionsPanelProps) {
  return (
    <Panel className={cn("flex flex-col", className)}>
      <PanelHeader
        title="Recent Detections"
        icon={Radio}
        badge={
          <span className="ml-0.5 rounded-full border border-[#303035] bg-[#1b1b1f] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-500">
            {detections.length}
          </span>
        }
        actions={
          <button
            type="button"
            onClick={onClear}
            disabled={detections.length === 0}
            className="flex items-center gap-1.5 rounded px-1.5 py-1 text-[11px] font-medium uppercase tracking-[0.12em] text-zinc-600 transition-colors hover:bg-white/[0.04] hover:text-zinc-300 disabled:opacity-40"
          >
            <Trash2 className="size-3" />
            Clear
          </button>
        }
      />

      <div className="relative min-h-0 flex-1">
        {detections.length > 0 ? (
          <ScrollArea className="h-full">
            <div className="space-y-2 p-2.5">
              {detections.map((detection) => {
                const notFound = detection.text
                  .toLowerCase()
                  .includes("verse not found");
                const direct = detection.kind === "direct";
                return (
                  <article
                    key={detection.id}
                    className={cn(
                      "rounded-lg border bg-[#101012] p-3 transition-colors",
                      direct
                        ? "border-orange-500/20 hover:border-orange-500/35"
                        : "border-[#27272a] hover:border-zinc-700",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={cn(
                              "truncate text-[12px] font-bold uppercase tracking-[0.08em]",
                              direct ? "text-orange-400" : "text-zinc-300",
                            )}
                          >
                            {detection.reference ||
                              `${detection.book} ${detection.chapter}:${detection.verse}`}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <span
                            className={cn(
                              "rounded-sm px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.1em]",
                              direct
                                ? "bg-orange-500/12 text-orange-300"
                                : "bg-white/[0.05] text-zinc-500",
                            )}
                          >
                            {detection.confidence}%{" "}
                            {direct
                              ? "Direct reference"
                              : detection.kind === "reference"
                                ? "Chapter"
                                : "Detection"}
                          </span>
                          <span className="text-[9px] font-semibold uppercase tracking-[0.12em] text-zinc-600">
                            {detection.source === "paraphrase"
                              ? "Phrase match"
                              : "Muse ASR"}
                          </span>
                        </div>
                      </div>
                      <img
                        src={museIcon}
                        alt="Muse"
                        title="Muse"
                        draggable={false}
                        className={cn(
                          "mt-0.5 size-4 shrink-0 rounded-[4px]",
                          direct ? "" : "opacity-45",
                        )}
                      />
                    </div>

                    <p
                      className={cn(
                        "mt-2 line-clamp-3 whitespace-pre-wrap text-[12px] leading-relaxed",
                        notFound ? "text-amber-300/80" : "text-zinc-400",
                      )}
                    >
                      {detection.loading ? (
                        <span className="inline-flex items-center gap-1.5 text-zinc-500">
                          <Loader2 className="size-3 animate-spin" />
                          Looking up the local verse…
                        </span>
                      ) : (
                        detection.text
                      )}
                    </p>

                    {detection.matchedText ? (
                      <p className="mt-1.5 truncate text-[10.5px] italic text-zinc-600">
                        “{detection.matchedText}”
                      </p>
                    ) : null}

                    <div className="mt-2.5 flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => onAddToQueue(detection)}
                        disabled={detection.loading || notFound}
                        className="h-7 gap-1.5 border-[#2a2a2e] bg-[#141416] px-2.5 text-[11px] text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100 disabled:opacity-40"
                      >
                        <ListPlus className="size-3" />
                        Add to Queue
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => onPresent(detection)}
                        disabled={detection.loading || notFound}
                        className="h-7 gap-1.5 bg-orange-500 px-2.5 text-[11px] font-semibold text-[#1a0d02] hover:bg-orange-400 disabled:opacity-40"
                      >
                        <Play className="size-3 fill-current" />
                        Present
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          </ScrollArea>
        ) : (
          <div className="flex h-full min-h-40 flex-col items-center justify-center px-8 text-center">
            <div className="flex size-10 items-center justify-center rounded-full border border-[#2b2b2f] bg-[#19191c]">
              <Radio className="size-4 text-zinc-600" />
            </div>
            <p className="mt-3 text-[13px] font-medium text-zinc-400">
              Recent detections will appear here
            </p>
            <p className="mt-1 max-w-[230px] text-[12px] leading-relaxed text-zinc-600">
              When the Muse transcript names a scripture reference, the verse
              is pulled from your offline Bible and shown with a confidence
              score.
            </p>
          </div>
        )}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[#141416] to-transparent" />
      </div>

      <div className="flex h-8 shrink-0 items-center justify-between border-t border-[#27272a] px-3.5 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
        <span className="flex items-center gap-1.5">
          <StatusDot
            className={detections.length ? "text-orange-400" : "text-zinc-600"}
            pulse={Boolean(detections.length)}
          />
          {detections.length ? "Manual queue ready" : "Awaiting detection"}
        </span>
        <span>
          {detections.length
            ? `${detections.length} recent`
            : "Muse + local parser"}
        </span>
      </div>
    </Panel>
  );
}
