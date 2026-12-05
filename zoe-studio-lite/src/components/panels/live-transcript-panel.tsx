import { useEffect, useRef, useState } from "react";
import {
  AudioLines,
  Maximize2,
  Mic,
  Square,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Panel, PanelHeader, StatusDot } from "@/components/studio-panel";
import type { TranscriptChunk, TranscriptHighlight } from "@/data/bible";

type LiveTranscriptPanelProps = {
  chunks: TranscriptChunk[];
  highlights?: TranscriptHighlight[];
  transcribing: boolean;
  connected?: boolean;
  onToggleTranscribing: () => void;
  className?: string;
};

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function HighlightedText({
  text,
  highlights,
}: {
  text: string;
  highlights: TranscriptHighlight[];
}) {
  if (highlights.length === 0) return <>{text}</>;

  const active = highlights
    .filter(
      (highlight) =>
        highlight.text.trim() &&
        text.toLowerCase().includes(highlight.text.trim().toLowerCase()),
    )
    .sort((a, b) => b.text.length - a.text.length);
  if (active.length === 0) return <>{text}</>;

  const pattern = new RegExp(
    `(${active
      .map((highlight) => escapeRegExp(highlight.text.trim()))
      .join("|")})`,
    "gi",
  );

  return (
    <>
      {text.split(pattern).map((part, index) => {
        const match = active.find(
          (highlight) =>
            highlight.text.trim().toLowerCase() === part.toLowerCase(),
        );
        if (!match) return <span key={index}>{part}</span>;
        return (
          <span
            key={`${match.id}-${index}`}
            className={
              match.kind === "paraphrase"
                ? "zoe-highlight zoe-highlight-paraphrase"
                : "zoe-highlight zoe-highlight-direct"
            }
          >
            {part}
          </span>
        );
      })}
    </>
  );
}

function TranscriptBody({
  chunks,
  highlights = [],
  large = false,
}: {
  chunks: TranscriptChunk[];
  highlights?: TranscriptHighlight[];
  large?: boolean;
}) {
  return (
    <div className={cn("space-y-5", large ? "px-1 py-2" : "px-4 py-4")}>
      {chunks.map((chunk) => (
        <div key={chunk.id}>
          <div className="mb-1.5 flex items-center gap-2">
            <span
              className={cn(
                "text-[10px] font-semibold uppercase tracking-[0.17em]",
                chunk.settled ? "text-zinc-600" : "text-orange-400/90",
              )}
            >
              {chunk.settled ? "Settled" : "Listening"}
            </span>
            <span className="font-mono text-[11px] text-zinc-700">
              {chunk.time}
            </span>
            {!chunk.settled ? (
              <span className="flex items-end gap-[2px]">
                <span className="h-1.5 w-[2px] animate-pulse rounded-full bg-orange-500/70" />
                <span className="h-2.5 w-[2px] animate-pulse rounded-full bg-orange-500/50 [animation-delay:120ms]" />
                <span className="h-1 w-[2px] animate-pulse rounded-full bg-orange-500/70 [animation-delay:240ms]" />
              </span>
            ) : null}
          </div>
          <p
            className={cn(
              "leading-[1.75] tracking-[-0.005em]",
              large ? "text-[17px]" : "text-[14px]",
              chunk.settled ? "text-zinc-200" : "text-zinc-500",
            )}
          >
            <HighlightedText text={chunk.text} highlights={highlights} />
            {!chunk.settled ? (
              <span className="ml-1 inline-block h-3.5 w-[1.5px] animate-pulse bg-orange-500 align-middle" />
            ) : null}
          </p>
        </div>
      ))}
    </div>
  );
}

export function LiveTranscriptPanel({
  chunks,
  highlights = [],
  transcribing,
  connected = true,
  onToggleTranscribing,
  className,
}: LiveTranscriptPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [chunks]);

  return (
    <>
      <Panel className={cn("flex flex-col", className)}>
        <PanelHeader
          title="Live transcript"
          icon={AudioLines}
          badge={
            transcribing ? (
              <span className="ml-0.5 flex items-center gap-1.5 rounded-full border border-emerald-500/15 bg-emerald-500/[0.07] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-emerald-400">
                <StatusDot pulse />
                Live
              </span>
            ) : null
          }
          actions={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              title="Expand transcript"
              aria-label="Expand transcript"
              onClick={() => setExpanded(true)}
              className="rounded-md text-zinc-600 hover:bg-white/[0.06] hover:text-zinc-200"
            >
              <Maximize2 />
            </Button>
          }
        />

        <div className="relative min-h-0 flex-1">
          <ScrollArea className="h-full">
            <TranscriptBody chunks={chunks} highlights={highlights} />
            <div ref={bottomRef} className="h-8" />
          </ScrollArea>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-[#141416] via-[#141416]/80 to-transparent" />
        </div>

        <div className="shrink-0 border-t border-[#27272a] p-2.5">
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              onClick={onToggleTranscribing}
              className={cn(
                "h-8 flex-1 gap-1.5 text-[13px] font-semibold transition-all",
                transcribing
                  ? "border border-red-500/30 bg-red-500/15 text-red-300 hover:bg-red-500/20"
                  : "bg-emerald-500 text-emerald-950 shadow-[0_0_24px_-10px_rgba(16,185,129,0.8)] hover:bg-emerald-400",
              )}
            >
              {transcribing ? (
                <Square className="size-3 fill-current" />
              ) : (
                <Mic className="size-3.5" strokeWidth={2.2} />
              )}
              {transcribing ? "Stop transcribing" : "Start transcribing"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onToggleTranscribing}
              disabled={!transcribing}
              title="Stop transcribing"
              aria-label="Stop transcribing"
              className="size-8 border border-red-500/20 bg-red-500/10 text-red-400 hover:bg-red-500/15 hover:text-red-300 disabled:border-zinc-800 disabled:bg-zinc-900/40 disabled:text-zinc-700"
            >
              <Square className="size-2.5 fill-current" />
            </Button>
          </div>
          <div className="mt-2 flex items-center justify-between px-0.5 text-[11px] font-medium uppercase tracking-[0.14em] text-zinc-600">
            <span className="flex items-center gap-1.5">
              <StatusDot
                className={connected ? "text-emerald-500" : "text-zinc-600"}
              />
              SenseVoice · AI engine
            </span>
            <span>{connected ? "English · 48 kHz" : "Bridge offline"}</span>
          </div>
        </div>
      </Panel>

      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent className="border border-[#27272a] bg-[#141416] text-zinc-200 shadow-2xl shadow-black/70 sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold text-white">
              <AudioLines className="size-4 text-orange-400" />
              Live transcript
            </DialogTitle>
            <DialogDescription className="text-[14px] text-zinc-500">
              Full session transcript · {chunks.length} segments captured
            </DialogDescription>
          </DialogHeader>
          <ScrollArea className="h-[55vh] rounded-lg border border-[#27272a] bg-[#0f0f11] p-4">
            <TranscriptBody chunks={chunks} highlights={highlights} large />
          </ScrollArea>
        </DialogContent>
      </Dialog>
    </>
  );
}
