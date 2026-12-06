import { useEffect, useState } from "react";
import {
  AudioLines,
  FileText,
  Loader2,
  Mic,
  Square,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Panel, StatusDot } from "@/components/studio-panel";
import { useAudioLevel } from "@/hooks/useAudioVisualizer";

type AudioCapturePanelProps = {
  recording: boolean;
  recordingStarting: boolean;
  transcribing: boolean;
  hasRecording: boolean;
  connected?: boolean;
  transcriptionError?: string | null;
  onToggleRecording: () => void;
  onTranscribe: () => void;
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
      <div className="relative flex shrink-0 items-center gap-2 px-4 pt-3">
        <AudioLines
          className="size-4 shrink-0 text-zinc-500"
          strokeWidth={1.9}
        />
        <h2 className="truncate text-[14px] font-semibold tracking-[-0.01em] text-zinc-100">
          Audio Capture
        </h2>
        <span
          className={cn(
            "ml-0.5 flex items-center gap-1.5 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em]",
            active
              ? "border-emerald-500/15 bg-emerald-500/[0.07] text-emerald-400"
              : "border-zinc-700/60 bg-zinc-800/30 text-zinc-500",
          )}
        >
          <StatusDot
            className={active ? "text-emerald-400" : "text-zinc-600"}
            pulse={active}
          />
          {active ? "Listening" : "Standby"}
        </span>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center px-6 pb-2 pt-2">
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
  recording,
  recordingStarting,
  transcribing,
  hasRecording,
  connected = true,
  transcriptionError = null,
  onToggleRecording,
  onTranscribe,
  className,
}: AudioCapturePanelProps) {
  const level = useAudioLevel(recording);
  const controlsDisabled = transcribing || recordingStarting;
  const transcribeDisabled =
    !hasRecording || recording || recordingStarting || transcribing;

  const statusText = transcribing
    ? "Transcribing saved audio..."
    : recordingStarting
      ? "Starting microphone..."
      : recording
        ? "Recording · 16 kHz mono WAV"
        : hasRecording
          ? "Recording ready · Transcribe to notes"
          : connected
            ? "SenseVoice · AI engine"
            : "Bridge offline";

  return (
    <Panel
      className={cn(
        "flex flex-col bg-transparent shadow-none ring-0",
        className,
      )}
    >
      {/* No outer card: the visualizer and controls are separate surfaces. */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
        <div className="min-h-0 flex-1">
          <Visualizer active={recording} level={level} />
        </div>

        <div className="flex min-h-[116px] shrink-0 flex-col items-center justify-center gap-2.5 rounded-2xl border border-white/[0.045] bg-[#141416] p-3.5">
          <div className="flex w-full items-center gap-2">
            <Button
              type="button"
              onClick={onToggleRecording}
              disabled={controlsDisabled}
              className={cn(
                "h-12 flex-1 gap-2 rounded-full text-[14px] font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-40",
                recordingStarting
                  ? "bg-amber-500/15 text-amber-200 hover:bg-amber-500/15"
                  : recording
                    ? "bg-red-500/15 text-red-300 hover:bg-red-500/25"
                    : "bg-emerald-500 text-emerald-950 hover:bg-emerald-400",
              )}
            >
              {recordingStarting ? (
                <Loader2 className="size-4 animate-spin" />
              ) : recording ? (
                <Square className="size-4 fill-current" />
              ) : (
                <Mic className="size-4" strokeWidth={2.2} />
              )}
              {recordingStarting ? "Starting..." : recording ? "Stop" : "Record"}
            </Button>

            <Button
              type="button"
              onClick={onTranscribe}
              disabled={transcribeDisabled}
              className={cn(
                "h-12 flex-1 gap-2 rounded-full text-[14px] font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-40",
                "bg-blue-500/15 text-blue-200 hover:bg-blue-500/25",
              )}
            >
              {transcribing ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <FileText className="size-4" strokeWidth={2.2} />
              )}
              {transcribing ? "Processing..." : "Transcribe"}
            </Button>
          </div>

          <div className="flex w-full items-center justify-between gap-2 px-1 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
            <span className="flex min-w-0 items-center gap-1.5">
              <StatusDot
                className={
                  transcribing
                    ? "text-blue-400"
                    : recordingStarting
                      ? "text-amber-400"
                      : recording
                        ? "text-red-400"
                        : connected
                          ? "text-emerald-500"
                          : "text-zinc-600"
                }
                pulse={recording || recordingStarting || transcribing}
              />
              <span className="truncate">{statusText}</span>
            </span>
            <span className="shrink-0">
              {connected ? "English · 16 kHz" : "Reconnect"}
            </span>
          </div>

          {transcriptionError ? (
            <p className="w-full truncate px-1 text-[11px] font-medium text-red-400">
              {transcriptionError}
            </p>
          ) : null}
        </div>
      </div>
    </Panel>
  );
}
