import { useEffect, useRef } from "react";
import { AudioLines, Mic, Square, Waves } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader, StatusDot } from "@/components/studio-panel";

type AudioCapturePanelProps = {
  transcribing: boolean;
  connected?: boolean;
  onToggleTranscribing: () => void;
  className?: string;
};

function AudioVisualizer({ active }: { active: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    let frame = 0;
    let width = 0;
    let height = 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    const drawWave = (
      time: number,
      phase: number,
      amplitude: number,
      color: string,
      lineWidth: number,
    ) => {
      context.beginPath();
      for (let x = 0; x <= width; x += 2) {
        const normalized = x / width;
        const envelope = Math.sin(Math.PI * normalized) ** 1.4;
        const y =
          height / 2 +
          Math.sin(normalized * Math.PI * (active ? 6.5 : 1.2) + phase + time) *
            amplitude *
            envelope +
          Math.sin(normalized * Math.PI * (active ? 13 : 3) - phase * 0.7) *
            amplitude *
            envelope *
            0.35;
        if (x === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      }
      context.strokeStyle = color;
      context.lineWidth = lineWidth;
      context.shadowBlur = active ? 18 : 6;
      context.shadowColor = color;
      context.stroke();
      context.shadowBlur = 0;
    };

    const render = (now: number) => {
      const time = now / 1000;
      context.clearRect(0, 0, width, height);

      const glow = context.createRadialGradient(
        width / 2,
        height / 2,
        0,
        width / 2,
        height / 2,
        Math.max(width, height) * 0.7,
      );
      glow.addColorStop(
        0,
        active ? "rgba(16,185,129,0.12)" : "rgba(16,185,129,0.035)",
      );
      glow.addColorStop(1, "rgba(16,185,129,0)");
      context.fillStyle = glow;
      context.fillRect(0, 0, width, height);

      context.save();
      context.globalCompositeOperation = "lighter";
      const base = height * (active ? 0.16 : 0.035);
      drawWave(
        time,
        0,
        base,
        active ? "rgba(52,211,153,0.9)" : "rgba(52,211,153,0.32)",
        active ? 2 : 1.2,
      );
      drawWave(
        time * 1.25,
        1.4,
        base * 0.62,
        active ? "rgba(16,185,129,0.62)" : "rgba(16,185,129,0.18)",
        1.4,
      );
      drawWave(
        time * 0.8,
        2.6,
        base * 0.36,
        active ? "rgba(110,231,183,0.48)" : "rgba(110,231,183,0.12)",
        1,
      );
      context.restore();

      frame = requestAnimationFrame(render);
    };

    frame = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [active]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="absolute inset-0 size-full"
    />
  );
}

export function AudioCapturePanel({
  transcribing,
  connected = true,
  onToggleTranscribing,
  className,
}: AudioCapturePanelProps) {
  return (
    <Panel className={cn("flex flex-col", className)}>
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
            <StatusDot className={transcribing ? "text-emerald-400" : "text-zinc-600"} pulse={transcribing} />
            {transcribing ? "Listening" : "Standby"}
          </span>
        }
      />

      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_170px]">
        <div className="relative min-h-0 overflow-hidden border-b border-[#27272a] bg-[#0f0f11]">
          <AudioVisualizer active={transcribing} />
          <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between px-4 pt-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-600">
            <span className="flex items-center gap-1.5">
              <Waves className="size-3 text-emerald-500/70" />
              Live signal
            </span>
            <span>{transcribing ? "Input active" : "Input idle"}</span>
          </div>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#0f0f11] to-transparent" />
        </div>

        <div className="flex flex-col items-center justify-center gap-3 px-5">
          <Button
            type="button"
            onClick={onToggleTranscribing}
            className={cn(
              "h-12 w-full max-w-[270px] gap-2 rounded-full text-[14px] font-semibold transition-all",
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
            {transcribing ? "Stop transcribing" : "Start transcribing"}
          </Button>

          <div className="flex w-full max-w-[320px] items-center justify-between px-1 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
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
