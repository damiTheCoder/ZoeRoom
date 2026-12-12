import {
  MonitorUp,
  Pause,
  Play,
  RotateCcw,
  Timer,
  Volume2,
  VolumeX,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel, PanelHeader } from "@/components/studio-panel";
import { formatClock } from "@/lib/timer";

type TimerPanelProps = {
  durationSeconds: number;
  remainingSeconds: number;
  running: boolean;
  finished: boolean;
  chimeEnabled: boolean;
  isLive: boolean;
  onDurationChange: (
    hours: number,
    minutes: number,
    seconds: number,
  ) => void;
  onToggle: () => void;
  onReset: () => void;
  onPresent: () => void;
  onToggleChime: () => void;
  className?: string;
};

export function TimerPanel({
  durationSeconds,
  remainingSeconds,
  running,
  finished,
  chimeEnabled,
  isLive,
  onDurationChange,
  onToggle,
  onReset,
  onPresent,
  onToggleChime,
  className,
}: TimerPanelProps) {
  const hours = Math.floor(durationSeconds / 3600);
  const minutes = Math.floor((durationSeconds % 3600) / 60);
  const seconds = durationSeconds % 60;
  const zero = durationSeconds <= 0;

  const updateHours = (value: string) => {
    const next = Math.max(
      0,
      Math.min(99, Number.parseInt(value || "0", 10) || 0),
    );
    onDurationChange(next, minutes, seconds);
  };

  const updateMinutes = (value: string) => {
    const next = Math.max(
      0,
      Math.min(59, Number.parseInt(value || "0", 10) || 0),
    );
    onDurationChange(hours, next, seconds);
  };

  const updateSeconds = (value: string) => {
    const next = Math.max(
      0,
      Math.min(59, Number.parseInt(value || "0", 10) || 0),
    );
    onDurationChange(hours, minutes, next);
  };

  return (
    <Panel className={cn("flex flex-col", className)}>
      <PanelHeader
        title="Service timer"
        icon={Timer}
        badge={
          isLive ? (
            <Badge className="ml-0.5 h-4 rounded-md border border-orange-500/20 bg-orange-500/10 px-1.5 text-[10px] font-bold tracking-[0.12em] text-orange-400">
              On projector
            </Badge>
          ) : null
        }
        actions={
          <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-600">
            {running ? "Running" : finished ? "Time up" : "Ready"}
          </span>
        }
      />

      <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-7 overflow-y-auto px-5 py-8">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_30%,rgba(77,153,255,0.1),transparent_58%)]" />

        <div className="relative flex flex-col items-center">
          <div
            className={cn(
              "font-mono text-[clamp(4rem,13vw,10rem)] font-bold leading-none tracking-[-0.055em] tabular-nums transition-colors",
              finished
                ? "text-red-400 drop-shadow-[0_0_36px_rgba(248,113,113,0.35)]"
                : running
                  ? "text-white"
                  : "text-zinc-300",
            )}
          >
            {formatClock(remainingSeconds)}
          </div>

          <div className="mt-4 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.24em] text-zinc-500">
            <span
              className={cn(
                "size-1.5 rounded-full",
                running
                  ? "animate-pulse bg-emerald-400"
                  : finished
                    ? "bg-red-400"
                    : "bg-zinc-600",
              )}
            />
            {running
              ? "Counting down"
              : finished
                ? "Time is up"
                : "Ready when you are"}
          </div>
        </div>

        <div className="relative flex items-end justify-center gap-2">
          <label className="flex flex-col items-center gap-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-600">
              Hours
            </span>
            <Input
              type="number"
              min={0}
              max={99}
              inputMode="numeric"
              value={hours}
              disabled={running}
              onChange={(event) => updateHours(event.target.value)}
              className="h-11 w-20 border-[#2a2a2e] bg-[#0f0f11] text-center font-mono text-lg text-zinc-100 [appearance:textfield] focus-visible:border-[#4d99ff]/60 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            />
          </label>

          <span className="pb-2.5 font-mono text-xl text-zinc-600">:</span>

          <label className="flex flex-col items-center gap-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-600">
              Minutes
            </span>
            <Input
              type="number"
              min={0}
              max={59}
              inputMode="numeric"
              value={minutes}
              disabled={running}
              onChange={(event) => updateMinutes(event.target.value)}
              className="h-11 w-20 border-[#2a2a2e] bg-[#0f0f11] text-center font-mono text-lg text-zinc-100 [appearance:textfield] focus-visible:border-[#4d99ff]/60 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            />
          </label>

          <span className="pb-2.5 font-mono text-xl text-zinc-600">:</span>

          <label className="flex flex-col items-center gap-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-600">
              Seconds
            </span>
            <Input
              type="number"
              min={0}
              max={59}
              inputMode="numeric"
              value={seconds}
              disabled={running}
              onChange={(event) => updateSeconds(event.target.value)}
              className="h-11 w-20 border-[#2a2a2e] bg-[#0f0f11] text-center font-mono text-lg text-zinc-100 [appearance:textfield] focus-visible:border-[#4d99ff]/60 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            />
          </label>
        </div>

        <div className="relative flex flex-wrap items-center justify-center gap-2">
          <Button
            type="button"
            onClick={onToggle}
            disabled={!running && zero}
            className="brand-gradient h-10 min-w-32 gap-2 px-5 text-[14px] font-semibold text-white hover:brightness-110"
          >
            {running ? (
              <Pause className="size-4" />
            ) : (
              <Play className="size-4 fill-current" />
            )}
            {running ? "Pause" : "Start"}
          </Button>

          <Button
            type="button"
            variant="outline"
            onClick={onReset}
            className="h-10 gap-2 border-[#2a2a2e] bg-[#111113] px-4 text-[13px] text-zinc-300 hover:bg-white/[0.05] hover:text-white"
          >
            <RotateCcw className="size-4" />
            Reset
          </Button>

          <Button
            type="button"
            variant="outline"
            onClick={onPresent}
            className="h-10 gap-2 border-[#2a2a2e] bg-[#111113] px-4 text-[13px] text-zinc-300 hover:bg-white/[0.05] hover:text-white"
          >
            <MonitorUp className="size-4" />
            Push to projector
          </Button>

          <Button
            type="button"
            variant="ghost"
            onClick={onToggleChime}
            className="h-10 gap-2 px-3 text-[13px] text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
          >
            {chimeEnabled ? (
              <Volume2 className="size-4" />
            ) : (
              <VolumeX className="size-4" />
            )}
            {chimeEnabled ? "Chime on" : "Chime off"}
          </Button>
        </div>

        <p className="relative max-w-md text-center text-[12px] leading-relaxed text-zinc-600">
          Push the timer once and it keeps counting down on the projector, even
          while you work in another tab. Set the hours, minutes, and seconds
          while the timer is paused.
        </p>
      </div>
    </Panel>
  );
}
