import { useEffect, useState } from "react";
import { AudioLines, Mic, Square, Waves } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader, StatusDot } from "@/components/studio-panel";
import { useAudioLevel } from "@/hooks/useAudioVisualizer";

type AudioCapturePanelProps = {
  transcribing: boolean;
  connected?: boolean;
  onToggleTranscribing: () => void;
  className?: string;
};

const BAR_COUNT = 44;

function Visualizer({
  active,
  level,
}: {
  active: boolean;
  level: number;
}) {
  const [phase, setPhase] = useState(0);

  useEffect(() => {
    if (!active) {
      setPhase(0);
      return;
    }

    let frame = 0;
    const tick = (time: number) => {
      setPhase(time / 1000);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [active]);

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col overflow-hidden rounded-2xl border border-white/[0.045] bg-[#141416]">
      <div
        className={cn(
          "pointer-events-none absolute left-1/2 top-1/2 h-44 w-[75%] -translate-x-1/2 -translate-y-1/2 rounded-full blur-3xl transition-opacity duration-700",
          active ? "bg-white/[0.055]" : "bg-white/[0.015]",
        )}
      />
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between px-4 pt-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-600">
        <span className="flex items-center gap-1.5">
          <Waves className="size-3 text-zinc-500" />
          Live signal
        </span>
        <span>{active ? "Input active" : "Input idle"}</span>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center px-6 pb-2 pt-8">
        <div className="flex h-full max-h-[118px] min-h-[40px] w-full items-center justify-center gap-[3px]">
          {Array.from({ length: BAR_COUNT }).map((_, index) => {
            const position = (index + 0.5) / BAR_COUNT;
            const envelope = Math.sin(Math.PI * position) ** 0.65;
            const motion =
              Math.abs(Math.sin(phase * 2.7 + index * 0.48)) * 0.62 +
              Math.abs(Math.sin(phase * 1.35 + index * 0.21)) * 0.38;
            const energy = active ? Math.min(1, level * 3.4) : 0;
            const amplitude = active ? 0.36 + energy * 0.64 : 0.035;
            const height = 4 + amplitude * envelope * motion * 104;

            return (
              <span
                key={index}
                className={cn(
                  "block w-[3px] shrink-0 rounded-full transition-[height,opacity] duration-100 ease-out",
                  active
                    ? "bg-gradient-to-t from-white/25 via-white/75 to-white shadow-[0_0_10px_rgba(255,255,255,0.16)]"
                    : "bg-white/15",
                )}
                style={{
                  height: `${Math.max(3, height)}px`,
                  opacity: active ? 0.55 + envelope * 0.45 : 0.32,
                }}
              />
            );
          })}
        </div>
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center pb-2 text-[9px] font-semibold uppercase tracking-[0.2em] text-zinc-700">
        {active ? `${Math.round(Math.min(1, level) * 100)}% input` : "Standby"}
      </div>
    </div>
  );
}

export function AudioCapturePanel({
  transcribing,
  connected = true,
  onToggleTranscribing,
  className,
}: AudioCapturePanelProps) {
  const level = useAudioLevel(transcribing);

  return (
    <Panel
      className={cn(
        "flex flex-col bg-transparent shadow-none ring-0",
        className,
      )}
    >
      <PanelHeader
        title="Audio Capture"
        icon={AudioLines}
        badge={
          <span
            className={cn(
              "ml-0.5 flex items-center gap-1.5 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em]",
              transcribing
                ? "border-emerald-500/15 bg-emerald-500/[0.07] text-emerald-400"
                : "border-zinc-700/60 bg-zinc-800/30 text-zinc-500",
            )}
          >
            <StatusDot
              className={transcribing ? "text-emerald-400" : "text-zinc-600"}
              pulse={transcribing}
            />
            {transcribing ? "Listening" : "Standby"}
          </span>
        }
      />

      {/* No outer card: the visualizer and controls are separate surfaces. */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
        <div className="min-h-0 flex-1">
          <Visualizer active={transcribing} level={level} />
        </div>

        <div className="flex min-h-[116px] shrink-0 flex-col items-center justify-center gap-2.5 rounded-2xl border border-white/[0.045] bg-[#141416] p-3.5">
          <Button
            type="button"
            onClick={onToggleTranscribing}
            className={cn(
              "h-12 w-full gap-2 rounded-full text-[14px] font-semibold transition-all",
              transcribing
                ? "border border-red-500/40 bg-red-500/15 text-red-300 shadow-[0_0_28px_-12px_rgba(239,68,68,0.8)] hover:bg-red-500/25"
                : "bg-emerald-500 text-emerald-950 shadow-[0_0_30px_-8px_rgba(16,185,129,0.85)] hover:bg-emerald-400",
            )}
          >
            {transcribing ? (
              <Square className="size-4 fill-current" />
            ) : (
              <Mic className="size-4" strokeWidth={2.2} />
            )}
            {transcribing ? "Stop Transcribing" : "Start Transcribing"}
          </Button>

          <div className="flex w-full items-center justify-between px-1 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
            <span className="flex items-center gap-1.5">
              <StatusDot
                className={connected ? "text-emerald-500" : "text-zinc-600"}
              />
              {connected ? "SenseVoice · AI engine" : "Bridge offline"}
            </span>
            <span>{connected ? "English · 48 kHz" : "Reconnect"}</span>
          </div>
        </div>
      </div>
    </Panel>
  );
}
