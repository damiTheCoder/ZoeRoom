import { useEffect, useMemo, useRef } from "react";
import { AudioLines, KeyRound, Loader2, Mic, Square, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader, StatusDot } from "@/components/studio-panel";
import { useAudioLevel } from "@/hooks/useAudioVisualizer";
import type { Detection, TranscriptChunk } from "@/data/bible";

const BAR_COUNT = 36;

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function RecordingBars({ level }: { level: number }) {
  const energy = Math.min(1, level * 2.4);
  return (
    <div
      className="flex h-6 items-center justify-center gap-[3px]"
      aria-hidden="true"
    >
      {Array.from({ length: BAR_COUNT }).map((_, index) => {
        const position = (index + 0.5) / BAR_COUNT;
        const envelope = Math.sin(Math.PI * position) ** 0.7;
        return (
          <span
            key={index}
            className="block w-[2.5px] shrink-0 rounded-full bg-gradient-to-t from-emerald-500/30 via-emerald-400/85 to-emerald-200 shadow-[0_0_6px_rgba(52,211,153,0.22)]"
            style={{
              height: `${4 + envelope * (7 + energy * 13)}px`,
              opacity: 0.5 + envelope * 0.5,
              animation: `zoe-rec-bar ${0.82 + (index % 5) * 0.11}s ease-in-out ${
                (index % 7) * 0.08
              }s infinite`,
            }}
          />
        );
      })}
    </div>
  );
}

type LiveTranscriptPanelProps = {
  chunks: TranscriptChunk[];
  detections: Detection[];
  recording: boolean;
  connected: boolean;
  hasApiKey: boolean;
  trialExpired?: boolean;
  walletRemainingMinutes?: number;
  walletPurchasedMinutes?: number;
  error: string | null;
  status?: string;
  onToggleRecording: () => void;
  onClear: () => void;
  className?: string;
};

export function LiveTranscriptPanel({
  chunks,
  detections,
  recording,
  connected,
  hasApiKey,
  trialExpired = false,
  walletRemainingMinutes = 0,
  walletPurchasedMinutes = 0,
  error,
  status,
  onToggleRecording,
  onClear,
  className,
}: LiveTranscriptPanelProps) {
  const level = useAudioLevel(recording);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [chunks]);

  const highlightPattern = useMemo(() => {
    const terms = Array.from(
      new Set(
        detections
          .filter((detection) => detection.kind === "direct")
          .map((detection) => (detection.matchedText || "").trim())
          .filter((term) => term.length > 2),
      ),
    ).sort((a, b) => b.length - a.length);
    if (terms.length === 0) return null;
    return new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "gi");
  }, [detections]);

  const renderText = (text: string) => {
    if (!highlightPattern) return text;
    const parts = text.split(highlightPattern);
    return parts.map((part, index) =>
      index % 2 === 1 ? (
        <mark key={`${part}-${index}`} className="zoe-highlight-direct">
          {part}
        </mark>
      ) : (
        part
      ),
    );
  };

  const blocked = !connected;
  const needsKey = !hasApiKey && !recording;
  const reconnecting = Boolean(status) && !error;

  const badge = recording && reconnecting
    ? {
        label: "Reconnecting",
        className: "border-amber-500/25 bg-amber-500/[0.08] text-amber-300",
        dot: "text-amber-300",
        pulse: true,
      }
    : recording
    ? {
        label: "Live",
        className:
          "border-emerald-500/25 bg-emerald-500/[0.08] text-emerald-400",
        dot: "text-emerald-400",
        pulse: true,
      }
    : {
        label: "Standby",
        className: "border-zinc-700/60 bg-zinc-800/30 text-zinc-500",
        dot: "text-zinc-600",
        pulse: false,
      };

  return (
    <Panel className={cn("flex flex-col", className)}>
      <PanelHeader
        title="Live Transcript"
        icon={AudioLines}
        badge={
          <span
            className={cn(
              "ml-0.5 flex items-center gap-1.5 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em]",
              badge.className,
            )}
          >
            <StatusDot className={badge.dot} pulse={badge.pulse} />
            {badge.label}
          </span>
        }
        actions={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onClear}
            disabled={chunks.length === 0}
            title="Clear transcript"
            aria-label="Clear transcript"
            className="rounded-md text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-100 disabled:text-zinc-700"
          >
            <Trash2 className="size-3.5" />
          </Button>
        }
      />

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {chunks.length > 0 ? (
            <div className="whitespace-pre-wrap text-[13.5px] leading-7 tracking-[-0.005em]">
              {chunks.map((chunk, index) => (
                <span
                  key={chunk.id}
                  className={cn(
                    "transition-colors",
                    chunk.settled ? "text-zinc-100" : "text-zinc-500",
                  )}
                >
                  {renderText(chunk.text)}
                  {index < chunks.length - 1 ? " " : ""}
                </span>
              ))}
            </div>
          ) : (
            <div className="flex h-full min-h-36 flex-col items-center justify-center px-6 text-center">
              <div className="flex size-10 items-center justify-center rounded-full border border-[#2b2b2f] bg-[#19191c]">
                <AudioLines className="size-4 text-zinc-600" />
              </div>
              <p className="mt-3 text-[13px] font-medium text-zinc-400">
                Ready for the sermon
              </p>
              <p className="mt-1 max-w-[250px] text-[12px] leading-relaxed text-zinc-600">
                Press Record and speak. Muse transcribes live; verse text stays
                on your machine.
              </p>
            </div>
          )}
        </div>

        <div className="shrink-0 border-t border-[#27272a] p-3">
          {recording ? (
            <div className="mb-1">
              <RecordingBars level={level} />
            </div>
          ) : null}

          <Button
            type="button"
            onClick={onToggleRecording}
            disabled={
              blocked || (trialExpired && !recording) || (needsKey && !recording)
            }
            title={
              blocked
                ? "The local engine is offline."
                : trialExpired
                  ? "Your trial has ended. Please subscribe to continue using Lite Room AI."
                  : needsKey
                    ? "Muse requires an API key. Please add it in Settings."
                    : undefined
            }
            className={cn(
              "h-11 w-full gap-2 rounded-full text-[14px] font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-45",
              recording
                ? "bg-red-500/15 text-red-300 hover:bg-red-500/25"
                : "bg-emerald-500 text-emerald-950 hover:bg-emerald-400",
            )}
          >
            {recording ? (
              <>
                <Square className="size-4 fill-current" />
                Stop
              </>
            ) : (
              <>
                <Mic className="size-4" strokeWidth={2.2} />
                Record
              </>
            )}
          </Button>

          {walletPurchasedMinutes > 0 ? (
            <div className="mt-3 rounded-lg border border-[#27272a] bg-[#0f0f11] px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                  Wallet
                </span>
                <span className="font-mono text-[11px] font-medium text-zinc-200">
                  {Math.floor(walletRemainingMinutes / 60)}h{" "}
                  {walletRemainingMinutes % 60}m left
                </span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-zinc-800">
                <div
                  className="h-full rounded-full bg-[#4d7cff] transition-[width] duration-500"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.max(
                        0,
                        (walletRemainingMinutes / walletPurchasedMinutes) * 100,
                      ),
                    )}%`,
                  }}
                />
              </div>
              <p className="mt-1.5 text-[9.5px] text-zinc-600">
                Prepaid credit · only counts while recording
              </p>
            </div>
          ) : null}

          <div className="mt-2 flex items-center justify-between gap-2 px-1 text-[10px] font-medium uppercase tracking-[0.13em] text-zinc-600">
            <span className="flex min-w-0 items-center gap-1.5">
              <StatusDot
                className={
                  recording
                    ? "text-emerald-400"
                    : connected
                      ? "text-emerald-600"
                      : "text-zinc-600"
                }
                pulse={recording}
              />
              <span className="truncate">
                {connected ? "Muse live transcription" : "Engine offline"}
              </span>
            </span>
            <span className="shrink-0">
              {recording
                ? `${Math.round(Math.min(1, level) * 100)}% input`
                : "Standby"}
            </span>
          </div>

          {error ? (
            <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-red-300/90">
              <KeyRound className="mt-0.5 size-3 shrink-0" />
              <span>{error}</span>
            </p>
          ) : trialExpired ? (
            <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-amber-300/90">
              <KeyRound className="mt-0.5 size-3 shrink-0" />
              <span>
                Your trial has ended. Please subscribe to continue using Lite
                Room AI.
              </span>
            </p>
          ) : needsKey ? (
            <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-amber-300/90">
              <KeyRound className="mt-0.5 size-3 shrink-0" />
              <span>Muse requires an API key. Please add it in Settings.</span>
            </p>
          ) : reconnecting ? (
            <p className="mt-2 flex items-center gap-1.5 text-[11px] text-amber-300/90">
              <Loader2 className="size-3 animate-spin" />
              <span>{status}</span>
            </p>
          ) : recording ? (
            <p className="mt-2 flex items-center gap-1.5 text-[11px] text-zinc-600">
              <span className="size-2 animate-pulse rounded-full bg-emerald-500" />
              Streaming to Muse. Text appears while you speak.
            </p>
          ) : null}
        </div>
      </div>
    </Panel>
  );
}
