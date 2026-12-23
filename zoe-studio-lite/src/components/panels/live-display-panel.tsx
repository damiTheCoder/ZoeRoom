import {
  History,
  Layers,
  MonitorOff,
  MonitorPlay,
  Music2,
  Radio,
  Timer,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Panel, PanelHeader, StatusDot } from "@/components/studio-panel";
import { SlideMedia } from "@/components/slide-media";
import { SlideCanvas } from "@/components/slide-canvas";
import { GradientBackground } from "@/components/gradient-background";
import { useTimerRemaining } from "@/hooks/useTimerRemaining";
import {
  formatReference,
  type Translation,
  type Verse,
} from "@/data/bible";
import { readableTextColor } from "@/data/media";
import { formatClock } from "@/lib/timer";
import type {
  ProjectorBackground,
  ProjectorPayload,
} from "@/lib/projector";

type LiveDisplayPanelProps = {
  payload: ProjectorPayload | null;
  history: Verse[];
  translation: Translation;
  live: boolean;
  blackout: boolean;
  background: ProjectorBackground;
  onSelectHistory: (verse: Verse) => void;
  className?: string;
};

function payloadTypeLabel(payload: ProjectorPayload | null) {
  if (!payload) return null;
  if (payload.type === "VERSE") return "VERSE";
  if (payload.type === "SLIDE") return "SLIDE";
  if (payload.type === "TIMER") return "TIMER";
  return "SONG";
}

function TimerLiveDisplay({
  payload,
}: {
  payload: Extract<ProjectorPayload, { type: "TIMER" }>;
}) {
  const remaining = useTimerRemaining(payload);

  return (
    <div className="relative flex h-full min-h-0 flex-col px-4 py-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-400">
          <Timer className="size-3" />
          Service timer
        </div>
        <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.14em] text-emerald-400">
          <StatusDot className="text-emerald-400" />
          On screen
        </div>
      </div>

      <div className="flex flex-1 flex-col items-center justify-center">
        <div
          className={cn(
            "font-mono text-[clamp(2.8rem,7vw,4.5rem)] font-bold leading-none tracking-[-0.05em] tabular-nums",
            remaining === 0 ? "text-red-400" : "text-white",
          )}
        >
          {formatClock(remaining)}
        </div>
        <div className="mt-3 text-[10px] font-semibold uppercase tracking-[0.2em] text-zinc-400">
          {remaining === 0
            ? "Time is up"
            : payload.running
              ? "Counting down"
              : "Paused"}
        </div>
      </div>
    </div>
  );
}

export function LiveDisplayPanel({
  payload,
  history,
  translation,
  live,
  blackout,
  background,
  onSelectHistory,
  className,
}: LiveDisplayPanelProps) {
  const hidden = blackout || !live || !payload;
  const statusTitle = blackout
    ? "Output blacked out"
    : !live
      ? "Output paused"
      : "No content on screen";
  const statusCopy = blackout
    ? "The projector is hidden. Toggle BLACK in the top bar to restore the live slide."
    : !live
      ? "Live output is paused. Press LIVE in the top bar to resume the projector."
      : "Present a verse, custom slide, or song to send it to the live display.";

  const typeLabel = payloadTypeLabel(payload);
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

  return (
    <Panel className={cn("flex flex-col", className)}>
      <PanelHeader
        title="Live display"
        icon={MonitorPlay}
        badge={
          live && payload && !blackout ? (
            <Badge className="ml-0.5 h-4 gap-1 rounded-md border border-orange-500/20 bg-orange-500/10 px-1.5 text-[10px] font-bold tracking-[0.12em] text-orange-400">
              <StatusDot className="text-orange-400" pulse />
              On air
            </Badge>
          ) : null
        }
        actions={
          <div className="flex items-center gap-1 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
            <Radio className="size-3 text-zinc-600" />
            {typeLabel ?? translation}
          </div>
        }
      />

      <div className="relative min-h-0 flex-1 overflow-hidden">
        {!hidden ? (
          <>
            <GradientBackground background={background} />
            <div className="pointer-events-none absolute inset-0 bg-[#0f0f11]/60" />
          </>
        ) : null}
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_100%_0%,rgba(77,153,255,0.1),transparent_48%)]" />

        {hidden ? (
          <div className="relative flex h-full flex-col items-center justify-center px-8 text-center">
            <div className="flex size-11 items-center justify-center rounded-full border border-[#2b2b2f] bg-[#18181b]">
              <MonitorOff className="size-4.5 text-zinc-600" />
            </div>
            <p className="mt-3 text-[14px] font-medium text-zinc-400">
              {statusTitle}
            </p>
            <p className="mt-1 max-w-52 text-[12px] leading-relaxed text-zinc-600">
              {statusCopy}
            </p>
          </div>
        ) : payload?.type === "VERSE" ? (
          <div className="relative flex h-full min-h-0 flex-col px-4 py-4">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[11px] font-bold uppercase tracking-[0.2em] text-orange-400">
                {payload.reference}
                {payload.translation ? (
                  <span className="ml-1.5 text-orange-400/60">
                    ({payload.translation})
                  </span>
                ) : null}
              </div>
              <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.14em] text-emerald-400">
                <StatusDot className="text-emerald-400" />
                On screen
              </div>
            </div>

            <p className="mt-3 text-[17px] font-medium leading-[1.72] tracking-[-0.012em] text-zinc-100">
              {payload.text}
            </p>

            <div className="mt-auto min-h-0 pt-5">
              <div className="mb-2 flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-600">
                <span className="flex items-center gap-1.5">
                  <History className="size-2.5" />
                  Previous verses
                </span>
                <span>{history.length}</span>
              </div>

              <div className="space-y-1">
                {history.length === 0 ? (
                  <p className="rounded-md border border-dashed border-[#29292e] px-2 py-2 text-[11px] text-zinc-700">
                    Presented verses will collect here.
                  </p>
                ) : (
                  history.map((verse, index) => (
                    <button
                      key={verse.id}
                      type="button"
                      onClick={() => onSelectHistory(verse)}
                      className="group flex w-full items-center gap-2 rounded-md border border-transparent px-1.5 py-1.5 text-left opacity-60 transition-all hover:border-[#2a2a2f] hover:bg-white/[0.025] hover:opacity-100"
                      title={`Present ${formatReference(verse, translation)}`}
                    >
                      <span className="w-4 shrink-0 font-mono text-[10px] text-zinc-700">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <span className="w-[82px] shrink-0 text-[10px] font-bold uppercase tracking-[0.1em] text-zinc-500 group-hover:text-orange-400">
                        {formatReference(verse)}
                      </span>
                      <span className="truncate text-[11px] text-zinc-600 group-hover:text-zinc-400">
                        {verse.text}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        ) : payload?.type === "SLIDE" ? (
          <div className="relative flex h-full min-h-0 flex-col gap-3 overflow-y-auto px-4 py-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                <Layers className="size-3" />
                Custom slide
              </div>
              <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.14em] text-emerald-400">
                <StatusDot className="text-emerald-400" />
                On screen
              </div>
            </div>

            {payload.background && payload.items ? (
              <div className="shrink-0 overflow-hidden rounded-lg shadow-[0_18px_45px_-24px_rgba(0,0,0,0.9)]">
                <SlideCanvas
                  slide={{
                    id: "live-display",
                    section: payload.section ?? "",
                    background: payload.background,
                    items: payload.items,
                  }}
                  context={{ title: payload.title }}
                />
              </div>
            ) : (
            <div
              className="relative flex aspect-video shrink-0 flex-col items-center justify-center overflow-hidden rounded-lg px-5 text-center shadow-[0_18px_45px_-24px_rgba(0,0,0,0.9)]"
              style={{ backgroundColor: payload.backgroundColor }}
            >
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
                <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_120%,rgba(255,255,255,0.16),transparent_60%)]" />
              ) : null}
              {slideHasMedia && !slideHasText ? null : (
                <>
                  <p
                    className="relative line-clamp-2 text-[clamp(1rem,2.2vw,1.7rem)] font-bold leading-[1.12] tracking-[-0.02em]"
                    style={{ color: slideForeground }}
                  >
                    {payload.title || "Untitled slide"}
                  </p>
                  {payload.content ? (
                    <p
                      className="relative mt-2 line-clamp-4 whitespace-pre-wrap text-[clamp(0.7rem,1.3vw,0.95rem)] font-medium leading-[1.45] opacity-90"
                      style={{ color: slideForeground }}
                    >
                      {payload.content}
                    </p>
                  ) : null}
                </>
              )}
            </div>
            )}

            <div className="rounded-lg border border-[#27272a] bg-[#101012] px-3 py-2.5">
              <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-400">
                {payload.title || "Untitled slide"}
              </div>
              <p className="mt-1 whitespace-pre-wrap text-[12px] leading-relaxed text-zinc-600">
                {payload.content ||
                  (payload.mediaPath
                    ? payload.mediaName || "Imported media"
                    : "No body text")}
              </p>
            </div>
          </div>
        ) : payload?.type === "SONG" ? (
          <div className="relative flex h-full min-h-0 flex-col gap-3 overflow-y-auto px-4 py-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                <Music2 className="size-3" />
                Song lyrics
              </div>
              <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.14em] text-emerald-400">
                <StatusDot className="text-emerald-400" />
                On screen
              </div>
            </div>

            <div className="rounded-lg border border-[#27272a] bg-[#0f0f11] px-4 py-4">
              <div className="text-[15px] font-semibold tracking-[-0.01em] text-zinc-100">
                {payload.title || "Untitled song"}
              </div>
              {payload.author?.trim() ? (
                <div className="mt-0.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                  {payload.author}
                </div>
              ) : null}
              <p className="mt-3 whitespace-pre-wrap text-[13px] leading-[1.7] text-zinc-300">
                {payload.lyrics || "No lyrics yet"}
              </p>
            </div>
          </div>
        ) : payload?.type === "TIMER" ? (
          <TimerLiveDisplay payload={payload} />
        ) : null}

        <div
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-[#141416] to-transparent",
            hidden && "hidden",
          )}
        />
      </div>
    </Panel>
  );
}
