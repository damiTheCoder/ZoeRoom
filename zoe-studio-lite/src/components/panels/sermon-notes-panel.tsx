import { useEffect, useRef, useState } from "react";
import { Check, Copy, ScrollText, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Panel, PanelHeader, StatusDot } from "@/components/studio-panel";

type SermonNotesPanelProps = {
  text: string;
  onClear: () => void;
  className?: string;
};

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    try {
      const textarea = document.createElement("textarea");
      textarea.value = value;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand("copy");
      document.body.removeChild(textarea);
      return copied;
    } catch {
      return false;
    }
  }
}

export function SermonNotesPanel({
  text,
  onClear,
  className,
}: SermonNotesPanelProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    },
    [],
  );

  const handleCopy = async () => {
    if (!text.trim()) return;
    const ok = await copyText(text);
    if (!ok) return;
    setCopied(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setCopied(false);
      timerRef.current = null;
    }, 1600);
  };

  return (
    <Panel className={cn("flex flex-col", className)}>
      <PanelHeader
        title="Sermon Notes"
        icon={ScrollText}
        badge={
          <span className="ml-0.5 hidden rounded-full border border-[#303035] bg-[#1b1b1f] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-500 min-[1500px]:inline-flex">
            {text.trim() ? `${text.trim().split(/\s+/).length} words` : "Session"}
          </span>
        }
        actions={
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => void handleCopy()}
              disabled={!text.trim()}
              title="Copy sermon notes"
              aria-label="Copy sermon notes"
              className="rounded-md text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-100 disabled:text-zinc-700"
            >
              {copied ? (
                <Check className="size-3.5 text-emerald-400" />
              ) : (
                <Copy className="size-3.5" />
              )}
            </Button>
            <button
              type="button"
              onClick={onClear}
              disabled={!text.trim()}
              className="flex items-center gap-1.5 rounded px-1.5 py-1 text-[11px] font-medium uppercase tracking-[0.12em] text-zinc-600 transition-colors hover:bg-white/[0.04] hover:text-zinc-300 disabled:opacity-40"
            >
              <Trash2 className="size-3" />
              Clear
            </button>
          </>
        }
      />

      <div className="relative min-h-0 flex-1">
        {text.trim() ? (
          <ScrollArea className="h-full">
            <div className="whitespace-pre-wrap px-4 py-4 text-[13px] leading-7 tracking-[-0.005em] text-zinc-300">
              {text}
            </div>
          </ScrollArea>
        ) : (
          <div className="flex h-full min-h-40 flex-col items-center justify-center px-8 text-center">
            <div className="flex size-10 items-center justify-center rounded-full border border-[#2b2b2f] bg-[#19191c]">
              <ScrollText className="size-4 text-zinc-600" />
            </div>
            <p className="mt-3 text-[13px] font-medium text-zinc-400">
              Sermon notes will appear here
            </p>
            <p className="mt-1 max-w-[230px] text-[12px] leading-relaxed text-zinc-600">
              Start transcribing, then stop when the sermon is finished. The
              full settled transcript is saved automatically.
            </p>
          </div>
        )}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[#141416] to-transparent" />

        {copied ? (
          <div
            role="status"
            aria-live="polite"
            className="absolute right-3 top-3 flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-[#0d1a14] px-2.5 py-1.5 text-[11px] font-semibold text-emerald-300 shadow-lg"
          >
            <Check className="size-3" />
            Copied to clipboard!
          </div>
        ) : null}
      </div>

      <div className="flex h-8 shrink-0 items-center justify-between border-t border-[#27272a] px-3.5 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
        <span className="flex items-center gap-1.5">
          <StatusDot
            className={text.trim() ? "text-emerald-500" : "text-zinc-600"}
            pulse={Boolean(text.trim())}
          />
          {text.trim() ? "Session saved" : "Manual notes"}
        </span>
        <span>{text.trim() ? `${text.length.toLocaleString()} chars` : "Awaiting session"}</span>
      </div>
    </Panel>
  );
}
