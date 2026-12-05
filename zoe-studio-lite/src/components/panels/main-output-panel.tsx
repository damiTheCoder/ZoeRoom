import {
  ListMusic,
  Loader2,
  Monitor,
  Play,
  Presentation,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Panel,
  PanelHeader,
  StatusDot,
  StudioIconButton,
} from "@/components/studio-panel";
import type { AutoQueueCountdown } from "@/hooks/useAutoQueue";
import {
  formatReference,
  type Translation,
  type Verse,
} from "@/data/bible";

type MainOutputPanelProps = {
  activeVerse: Verse | null;
  queue: Verse[];
  translation: Translation;
  live: boolean;
  blackout: boolean;
  autoQueue: AutoQueueCountdown | null;
  onPresentQueue: (verse: Verse) => void;
  onRemoveQueue: (verse: Verse) => void;
  onClearQueue: () => void;
  className?: string;
};

export function MainOutputPanel({
  activeVerse,
  queue,
  translation,
  live,
  blackout,
  autoQueue,
  onPresentQueue,
  onRemoveQueue,
  onClearQueue,
  className,
}: MainOutputPanelProps) {
  const outputHidden = blackout || !live || !activeVerse;
  const onAir = live && !!activeVerse && !blackout;
  const autoSeconds = autoQueue
    ? Math.max(1, Math.ceil(autoQueue.remainingMs / 1000))
    : 0;

  return (
    <Panel className={cn("flex flex-col", className)}>
      <PanelHeader
        title="Main Output"
        icon={Presentation}
        badge={
          <Badge
            className={cn(
              "ml-0.5 h-4 gap-1 rounded-md px-1.5 text-[10px] font-bold tracking-[0.12em]",
              onAir
                ? "border border-orange-500/25 bg-orange-500/10 text-orange-400"
                : "border border-[#303035] bg-[#1b1b1f] text-zinc-500",
            )}
          >
            <StatusDot className={onAir ? "text-orange-400" : "text-zinc-600"} pulse={onAir} />
            {onAir ? "ON AIR" : "OFF AIR"}
          </Badge>
        }
        actions={
          <StudioIconButton label="Output settings">
            <SlidersHorizontal />
          </StudioIconButton>
        }
      />

      <div className="px-3 pt-3">
        <div
          className={cn(
            "relative aspect-video overflow-hidden rounded-lg border transition-colors",
            outputHidden
              ? "border-[#2a2a2f] bg-[#050506]"
              : "brand-gradient shadow-[0_18px_50px_-24px_rgba(77,153,255,0.65)]",
          )}
        >
          {outputHidden ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <div className="flex size-8 items-center justify-center rounded-full border border-white/10 bg-white/[0.03]">
                <Monitor className="size-3.5 text-zinc-700" />
              </div>
              <div className="mt-2 text-[10px] font-semibold uppercase tracking-[0.2em] text-zinc-600">
                {blackout ? "Output black" : !live ? "Output paused" : "No signal"}
              </div>
              <div className="mt-1 text-[11px] uppercase tracking-[0.16em] text-zinc-700">
                Projector 2 · 1920 × 1080
              </div>
            </div>
          ) : (
            <>
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/25 via-black/10 to-black/35" />
              <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_85%_10%,rgba(255,255,255,0.22),transparent_38%)]" />
              <div className="pointer-events-none absolute -right-12 -top-16 size-48 rounded-full bg-white/20 blur-3xl" />
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black/25 via-transparent to-transparent" />

              <div className="relative flex h-full flex-col justify-center px-4 py-3">
                <div className="text-[10px] font-bold uppercase tracking-[0.22em] text-white/75">
                  {formatReference(activeVerse, translation)}
                </div>
                <p className="mt-2 max-h-[76px] overflow-hidden text-[15px] font-medium leading-[1.55] tracking-[-0.01em] text-white drop-shadow-sm">
                  {activeVerse.text}
                </p>
              </div>

              <div className="absolute right-2.5 top-2.5 flex items-center gap-1 rounded-full border border-white/15 bg-black/15 px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.16em] text-white/80 backdrop-blur-sm">
                <span className="size-1 rounded-full bg-white/90 shadow-[0_0_6px_rgba(255,255,255,0.8)]" />
                Live
              </div>
              <div className="absolute bottom-2 left-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-white/50">
                Zoe Room
              </div>
              <div className="absolute bottom-2 right-3 flex items-center gap-1 text-[11px] font-medium uppercase tracking-[0.16em] text-white/55">
                <span className="size-1 rounded-full bg-white/60" />
                1080p
              </div>
            </>
          )}
        </div>

        <div className="mt-2 flex items-center justify-between rounded-md border border-[#27272a] bg-[#101012] px-3 py-2 text-[10px] font-medium uppercase tracking-[0.13em] text-zinc-500">
          <span className="flex items-center gap-1.5">
            <Monitor className="size-3 text-zinc-600" />
            Projector 2
          </span>
          <span className="font-mono text-[10px] normal-case tracking-normal text-zinc-600">
            1920 × 1080 · 60 fps
          </span>
        </div>
      </div>

      <div className="mt-3 flex min-h-0 flex-1 flex-col border-t border-[#27272a]">
        <div className="flex h-11 shrink-0 items-center gap-2 px-4">
          <div className="flex items-center gap-2">
            <ListMusic className="size-3.5 text-zinc-500" />
            <h3 className="text-[14px] font-semibold tracking-[-0.01em] text-zinc-100">
              Queue
            </h3>
            <Badge
              variant="outline"
              className="h-4 rounded-md border-[#303035] bg-[#1b1b1f] px-1.5 text-[10px] font-semibold text-zinc-500"
            >
              {queue.length}
            </Badge>
          </div>
          <button
            type="button"
            onClick={onClearQueue}
            disabled={queue.length === 0}
            className="ml-auto flex items-center gap-1.5 rounded px-1.5 py-1 text-[11px] font-medium uppercase tracking-[0.12em] text-zinc-600 transition-colors hover:bg-white/[0.04] hover:text-zinc-300 disabled:opacity-40"
          >
            <X className="size-3" />
            Clear all
          </button>
        </div>

        <div className="relative min-h-0 flex-1">
          <ScrollArea className="h-full">
            <div className="pb-2">
              {queue.length === 0 ? (
                <div className="flex h-full min-h-40 flex-col items-center justify-center px-6 text-center">
                  <div className="flex size-9 items-center justify-center rounded-full border border-[#2b2b2f] bg-[#19191c]">
                    <ListMusic className="size-4 text-zinc-600" />
                  </div>
                  <p className="mt-3 text-[13px] font-medium text-zinc-400">
                    Queue is empty
                  </p>
                  <p className="mt-1 text-[12px] leading-relaxed text-zinc-600">
                    Add a verse from recent detections to prepare the next
                    slide.
                  </p>
                </div>
              ) : (
                queue.map((verse, index) => {
                  const isAuto = autoQueue?.verseId === verse.id;
                  const progress =
                    isAuto && autoQueue
                      ? Math.max(
                          0,
                          Math.min(
                            1,
                            autoQueue.remainingMs / autoQueue.totalMs,
                          ),
                        )
                      : 0;

                  return (
                    <div
                      key={verse.id}
                      className={cn(
                        "group flex items-center gap-2.5 border-t border-white/[0.035] px-3.5 py-2.5 transition-colors hover:bg-white/[0.025]",
                        isAuto &&
                          "bg-orange-500/[0.06] hover:bg-orange-500/[0.08]",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => onPresentQueue(verse)}
                        disabled={verse.loading}
                        title={`Present ${formatReference(verse, translation)} (Space)`}
                        className="flex size-7 shrink-0 items-center justify-center rounded-md border border-[#2e2e33] bg-[#18181b] text-zinc-500 transition-colors hover:border-orange-500/40 hover:bg-orange-500/10 hover:text-orange-400 disabled:opacity-40"
                      >
                        <Play className="size-3 fill-current" />
                      </button>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] font-bold uppercase tracking-[0.1em] text-zinc-400">
                            {formatReference(verse)}
                          </span>
                          {index === 0 ? (
                            <>
                              <span className="rounded-sm bg-orange-500/10 px-1 py-0.5 text-[10px] font-bold uppercase tracking-[0.12em] text-orange-400">
                                Next
                              </span>
                              <kbd className="rounded-sm bg-white/[0.06] px-1 py-0.5 font-mono text-[10px] font-semibold leading-none text-zinc-500">
                                Space
                              </kbd>
                            </>
                          ) : null}
                          {isAuto ? (
                            <span className="rounded-sm bg-orange-500/15 px-1 py-0.5 text-[10px] font-bold uppercase tracking-[0.12em] text-orange-300">
                              Auto
                            </span>
                          ) : null}
                        </div>
                        {verse.loading ? (
                          <p className="mt-0.5 flex items-center gap-1 text-[12px] leading-relaxed text-zinc-600">
                            <Loader2 className="size-3 animate-spin text-orange-400" />
                            Loading verse…
                          </p>
                        ) : (
                          <p className="mt-0.5 truncate text-[12px] leading-relaxed text-zinc-600">
                            {verse.text}
                          </p>
                        )}

                        {isAuto ? (
                          <div className="mt-1.5">
                            <span className="block text-[10px] font-medium leading-snug text-orange-300">
                              Auto-presenting in {autoSeconds}s… (Press Esc to
                              cancel)
                            </span>
                            <div className="mt-1 h-0.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                              <div
                                className="h-full rounded-full bg-orange-400 transition-[width] duration-100 ease-linear"
                                style={{ width: `${progress * 100}%` }}
                              />
                            </div>
                          </div>
                        ) : null}
                      </div>

                      <button
                        type="button"
                        onClick={() => onRemoveQueue(verse)}
                        title="Remove from queue"
                        className="flex size-6 shrink-0 items-center justify-center rounded text-zinc-700 opacity-0 transition-all hover:bg-white/[0.06] hover:text-zinc-300 group-hover:opacity-100"
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </ScrollArea>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[#141416] to-transparent" />
        </div>

        <div className="flex h-8 shrink-0 items-center justify-between border-t border-[#27272a] px-3.5 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
          <span className="flex items-center gap-1.5">
            <StatusDot
              className={autoQueue ? "text-orange-400" : "text-emerald-500"}
              pulse={Boolean(autoQueue)}
            />
            {autoQueue ? `Auto in ${autoSeconds}s` : "Auto-advance on"}
          </span>
          <span>
            {autoQueue
              ? "Esc cancels · Space fires now"
              : queue.length > 0
                ? "Space presents next"
                : "0 prepared"}
          </span>
        </div>
      </div>
    </Panel>
  );
}
