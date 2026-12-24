import { useEffect, useState } from "react";
import type { DragEvent } from "react";
import {
  Check,
  Copy,
  ListMusic,
  Loader2,
  Monitor,
  Play,
  Presentation,
  Radio,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { liveRoomUrl } from "@/hooks/useBroadcast";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Panel,
  PanelHeader,
  StatusDot,
  StudioIconButton,
} from "@/components/studio-panel";
import {
  formatReference,
  VERSE_DRAG_MIME,
  type Translation,
  type Verse,
} from "@/data/bible";
import { readableTextColor } from "@/data/media";
import { GradientBackground } from "@/components/gradient-background";
import { useTimerRemaining } from "@/hooks/useTimerRemaining";
import { formatClock } from "@/lib/timer";
import type {
  ProjectorBackground,
  ProjectorPayload,
} from "@/lib/projector";
import { SlideMedia } from "@/components/slide-media";
import { SlideCanvas } from "@/components/slide-canvas";
import { subscribeVerseDragOver } from "@/lib/verseDrag";

type MainOutputPanelProps = {
  payload: ProjectorPayload | null;
  queue: Verse[];
  translation: Translation;
  live: boolean;
  blackout: boolean;
  background: ProjectorBackground;
  onPresentQueue: (verse: Verse) => void;
  onRemoveQueue: (verse: Verse) => void;
  onClearQueue: () => void;
  onAddQueue: (verse: Verse) => void;
  /** Congregation room code shown while this service is broadcasting. */
  roomCode?: string | null;
  className?: string;
};

function TimerOutput({
  payload,
}: {
  payload: Extract<ProjectorPayload, { type: "TIMER" }>;
}) {
  const remaining = useTimerRemaining(payload);

  return (
    <div className="relative flex h-full flex-col items-center justify-center px-4 text-center">
      <div className="text-[9px] font-bold uppercase tracking-[0.28em] text-white/60">
        Service timer
      </div>
      <div
        className={cn(
          "mt-1 font-mono text-[clamp(1.8rem,5.6vw,3rem)] font-bold leading-none tracking-[-0.05em] tabular-nums",
          remaining === 0 ? "text-red-400" : "text-white",
        )}
      >
        {formatClock(remaining)}
      </div>
      <div className="mt-2 text-[9px] font-semibold uppercase tracking-[0.2em] text-white/55">
        {remaining === 0
          ? "Time is up"
          : payload.running
            ? "Counting down"
            : "Paused"}
      </div>
    </div>
  );
}

export function MainOutputPanel({
  payload,
  queue,
  translation,
  live,
  blackout,
  background,
  onPresentQueue,
  onRemoveQueue,
  onClearQueue,
  onAddQueue,
  roomCode,
  className,
}: MainOutputPanelProps) {
  const [dropActive, setDropActive] = useState(false);
  const [roomLinkCopied, setRoomLinkCopied] = useState(false);
  const outputHidden = blackout || !live || !payload;
  const onAir = live && !!payload && !blackout;
  const slideHasMedia =
    payload?.type === "SLIDE" && Boolean(payload.mediaPath && payload.mediaType);
  const slideHasText =
    payload?.type === "SLIDE" &&
    Boolean(payload.title.trim() || payload.content.trim());
  const slideForeground =
    payload?.type === "SLIDE"
      ? slideHasMedia && slideHasText
        ? "#ffffff"
        : readableTextColor(payload.backgroundColor)
      : "#ffffff";

  useEffect(() => subscribeVerseDragOver(setDropActive), []);

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(VERSE_DRAG_MIME)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!dropActive) setDropActive(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setDropActive(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDropActive(false);
    const raw = event.dataTransfer.getData(VERSE_DRAG_MIME);
    if (!raw) return;
    try {
      const verse = JSON.parse(raw) as Verse;
      if (verse && typeof verse.id === "string" && typeof verse.book === "string") {
        onAddQueue(verse);
      }
    } catch {
      // Ignore malformed drag data from outside the app.
    }
  };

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
          <>
            {roomCode ? (
              <span className="flex h-5 items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-1.5 text-[10px] font-bold tracking-[0.14em] text-emerald-300">
                <Radio className="size-3" />
                {roomCode}
              </span>
            ) : null}
            <StudioIconButton label="Output settings">
              <SlidersHorizontal />
            </StudioIconButton>
          </>
        }
      />

      {roomCode ? (
        <div className="mx-3 mt-3 flex items-center justify-between gap-3 rounded-md border border-emerald-500/20 bg-emerald-500/[0.06] px-2.5 py-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-emerald-300/80">
            Room notes code
          </span>
          <span className="flex items-center gap-2">
            <span className="font-mono text-[15px] font-bold leading-none tracking-[0.28em] text-emerald-200">
              {roomCode}
            </span>
            <button
              type="button"
              title="Copy live room link"
              onClick={() => {
                void navigator.clipboard
                  .writeText(liveRoomUrl(roomCode))
                  .then(() => {
                    setRoomLinkCopied(true);
                    window.setTimeout(() => setRoomLinkCopied(false), 1600);
                  })
                  .catch(() => {});
              }}
              className="inline-flex h-5 items-center gap-1 rounded border border-emerald-500/20 px-1.5 text-[9px] font-semibold uppercase tracking-[0.1em] text-emerald-300/80 transition-colors hover:bg-emerald-500/10 hover:text-emerald-200"
            >
              {roomLinkCopied ? (
                <Check className="size-3" />
              ) : (
                <Copy className="size-3" />
              )}
              {roomLinkCopied ? "Copied" : "Link"}
            </button>
          </span>
        </div>
      ) : null}

      <div className="px-3 pt-3">
        <div
          className={cn(
            "relative aspect-video overflow-hidden rounded-lg border transition-colors",
            outputHidden
              ? "border-[#2a2a2f] bg-[#050506]"
              : payload?.type === "SLIDE"
                ? "shadow-[0_18px_50px_-24px_rgba(0,0,0,0.8)]"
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
          ) : payload?.type === "SLIDE" ? (
            <>
              {payload.background && payload.items ? (
                <div className="absolute inset-0">
                  <SlideCanvas
                    slide={{
                      id: "main-output",
                      section: payload.section ?? "",
                      background: payload.background,
                      items: payload.items,
                    }}
                    context={{ title: payload.title }}
                    className="h-full w-full"
                  />
                </div>
              ) : (
                <>
                  <div
                    className="absolute inset-0"
                    style={{ backgroundColor: payload.backgroundColor }}
                  />
                  {slideHasMedia ? (
                    <SlideMedia
                      path={payload.mediaPath ?? ""}
                      type={payload.mediaType ?? ""}
                      className="absolute inset-0 h-full w-full object-contain"
                    />
                  ) : null}
                  {slideHasMedia && slideHasText ? (
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-black/45" />
                  ) : null}
                  {!slideHasMedia ? (
                    <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_120%,rgba(255,255,255,0.16),transparent_58%)]" />
                  ) : null}

                  {slideHasMedia && !slideHasText ? null : (
                    <div className="relative flex h-full flex-col justify-center px-4 py-3 text-center">
                      <div
                        className="text-[9px] font-bold uppercase tracking-[0.24em] opacity-60"
                        style={{ color: slideForeground }}
                      >
                        Custom slide
                      </div>
                      <p
                        className="mt-1 line-clamp-2 text-[15px] font-bold leading-[1.15] tracking-[-0.02em]"
                        style={{ color: slideForeground }}
                      >
                        {payload.title || "Untitled slide"}
                      </p>
                      <p
                        className="mt-1 line-clamp-3 whitespace-pre-wrap text-[10px] font-medium leading-[1.4] opacity-90"
                        style={{ color: slideForeground }}
                      >
                        {payload.content}
                      </p>
                    </div>
                  )}
                </>
              )}

              <div className="absolute right-2.5 top-2.5 flex items-center gap-1 rounded-full border border-white/15 bg-black/15 px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.16em] text-white/80 backdrop-blur-sm">
                <span className="size-1 rounded-full bg-white/90 shadow-[0_0_6px_rgba(255,255,255,0.8)]" />
                Live
              </div>
              <div className="absolute bottom-2 left-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-white/50">
                Lite Room
              </div>
              <div className="absolute bottom-2 right-3 flex items-center gap-1 text-[11px] font-medium uppercase tracking-[0.16em] text-white/55">
                <span className="size-1 rounded-full bg-white/60" />
                1080p
              </div>
            </>
          ) : payload?.type === "SONG" ? (
            <>
              <GradientBackground background={background} />
              <div className="absolute inset-0 bg-black/25" />
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/25 via-black/10 to-black/35" />
              <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_85%_10%,rgba(255,255,255,0.2),transparent_38%)]" />

              <div className="relative flex h-full flex-col justify-center px-4 py-3">
                <div className="text-[9px] font-bold uppercase tracking-[0.24em] text-white/60">
                  Song · {payload.author || "Unknown author"}
                </div>
                <p className="mt-1 line-clamp-1 text-[15px] font-bold leading-[1.2] tracking-[-0.01em] text-white">
                  {payload.title || "Untitled song"}
                </p>
                <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-[10px] font-medium leading-[1.45] text-white/85">
                  {payload.lyrics}
                </p>
              </div>

              <div className="absolute right-2.5 top-2.5 flex items-center gap-1 rounded-full border border-white/15 bg-black/15 px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.16em] text-white/80 backdrop-blur-sm">
                <span className="size-1 rounded-full bg-white/90 shadow-[0_0_6px_rgba(255,255,255,0.8)]" />
                Live
              </div>
              <div className="absolute bottom-2 left-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-white/50">
                Lite Room
              </div>
              <div className="absolute bottom-2 right-3 flex items-center gap-1 text-[11px] font-medium uppercase tracking-[0.16em] text-white/55">
                <span className="size-1 rounded-full bg-white/60" />
                1080p
              </div>
            </>
          ) : payload?.type === "TIMER" ? (
            <>
              <GradientBackground background={background} />
              <div className="absolute inset-0 bg-black/20" />
              <TimerOutput payload={payload} />

              <div className="absolute right-2.5 top-2.5 flex items-center gap-1 rounded-full border border-white/15 bg-black/15 px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.16em] text-white/80 backdrop-blur-sm">
                <span className="size-1 rounded-full bg-white/90 shadow-[0_0_6px_rgba(255,255,255,0.8)]" />
                Live
              </div>
              <div className="absolute bottom-2 left-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-white/50">
                Lite Room
              </div>
              <div className="absolute bottom-2 right-3 flex items-center gap-1 text-[11px] font-medium uppercase tracking-[0.16em] text-white/55">
                <span className="size-1 rounded-full bg-white/60" />
                1080p
              </div>
            </>
          ) : payload?.type === "VERSE" ? (
            <>
              <GradientBackground background={background} />
              <div className="absolute inset-0 bg-black/25" />
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/25 via-black/10 to-black/35" />
              <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_85%_10%,rgba(255,255,255,0.22),transparent_38%)]" />
              <div className="pointer-events-none absolute -right-12 -top-16 size-48 rounded-full bg-white/20 blur-3xl" />
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black/25 via-transparent to-transparent" />

              <div className="relative flex h-full flex-col justify-center px-4 py-3">
                <div className="text-[10px] font-bold uppercase tracking-[0.22em] text-white/75">
                  {payload.reference}
                  {payload.translation ? ` (${payload.translation})` : ""}
                </div>
                <p className="mt-2 max-h-[76px] overflow-hidden text-[15px] font-medium leading-[1.55] tracking-[-0.01em] text-white drop-shadow-sm">
                  {payload.text}
                </p>
              </div>

              <div className="absolute right-2.5 top-2.5 flex items-center gap-1 rounded-full border border-white/15 bg-black/15 px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.16em] text-white/80 backdrop-blur-sm">
                <span className="size-1 rounded-full bg-white/90 shadow-[0_0_6px_rgba(255,255,255,0.8)]" />
                Live
              </div>
              <div className="absolute bottom-2 left-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-white/50">
                Lite Room
              </div>
              <div className="absolute bottom-2 right-3 flex items-center gap-1 text-[11px] font-medium uppercase tracking-[0.16em] text-white/55">
                <span className="size-1 rounded-full bg-white/60" />
                1080p
              </div>
            </>
          ) : null}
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

      <div
        className={cn(
          "relative mt-3 flex min-h-0 flex-1 flex-col border-t transition-colors",
          dropActive
            ? "border-blue-500/60 bg-blue-500/[0.04]"
            : "border-[#27272a]",
        )}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        data-verse-drop-target=""
      >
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
                    Drag a verse here from the Bible browser to prepare the
                    next slide.
                  </p>
                </div>
              ) : (
                queue.map((verse, index) => {
                  return (
                    <div
                      key={verse.id}
                      className="group flex items-center gap-2.5 border-t border-white/[0.035] px-3.5 py-2.5 transition-colors hover:bg-white/[0.025]"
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
          {dropActive ? (
            <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 rounded-md bg-[#0d1220]/95 text-center shadow-[inset_0_0_0_2px_rgba(59,130,246,0.75)]">
              <div className="flex size-9 items-center justify-center rounded-full border border-blue-500/40 bg-blue-500/10">
                <ListMusic className="size-4 text-blue-300" />
              </div>
              <p className="text-[12px] font-semibold text-blue-200">
                Drop to add to queue
              </p>
            </div>
          ) : null}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[#141416] to-transparent" />
        </div>

        <div className="flex h-8 shrink-0 items-center justify-between border-t border-[#27272a] px-3.5 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
          <span className="flex items-center gap-1.5">
            <StatusDot className="text-emerald-500" />
            Manual queue
          </span>
          <span>
            {queue.length > 0 ? "Space presents next" : "0 prepared"}
          </span>
        </div>
      </div>
    </Panel>
  );
}
