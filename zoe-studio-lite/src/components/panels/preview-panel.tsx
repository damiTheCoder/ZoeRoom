import { Eye, Play } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/studio-panel";
import {
  formatReference,
  type Translation,
  type Verse,
} from "@/data/bible";

type PreviewPanelProps = {
  verse: Verse;
  activeVerse: Verse | null;
  translation: Translation;
  onPresent: (verse: Verse) => void;
  className?: string;
};

function HintKey({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded-sm bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-zinc-400">
      {children}
    </kbd>
  );
}

export function PreviewPanel({
  verse,
  activeVerse,
  translation,
  onPresent,
  className,
}: PreviewPanelProps) {
  const isLive = activeVerse?.id === verse.id;

  return (
    <Panel className={cn("flex flex-col", className)}>
      <PanelHeader
        title="Preview"
        icon={Eye}
        badge={
          <Badge
            className={cn(
              "ml-0.5 h-4 rounded-md px-1.5 text-[10px] font-bold tracking-[0.12em]",
              isLive
                ? "border border-orange-500/25 bg-orange-500/10 text-orange-400"
                : "border border-[#303035] bg-[#1b1b1f] text-zinc-500",
            )}
          >
            {isLive ? "LIVE" : "NOT LIVE"}
          </Badge>
        }
        actions={
          <span className="text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
            {translation}
          </span>
        }
      />

      <div className="flex min-h-0 flex-1 flex-col p-3">
        <div className="brand-gradient relative aspect-video overflow-hidden rounded-lg shadow-[0_14px_36px_-24px_rgba(77,153,255,0.55)]">
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/25 via-black/10 to-black/35" />
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_80%_0%,rgba(255,255,255,0.18),transparent_42%)]" />
          <div className="pointer-events-none absolute -right-10 -top-12 size-36 rounded-full bg-white/15 blur-3xl" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/25 to-transparent" />

          <div className="relative flex h-full flex-col justify-center px-3.5 py-2.5">
            <div className="text-[11px] font-bold uppercase tracking-[0.2em] text-white/70">
              {formatReference(verse, translation)}
            </div>
            <p className="mt-1.5 line-clamp-3 text-[13px] font-medium leading-[1.5] text-white/95 drop-shadow-sm">
              {verse.text}
            </p>
          </div>

          <div className="absolute left-2 top-2 rounded-sm border border-white/15 bg-black/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.18em] text-white/75 backdrop-blur-sm">
            Preview
          </div>
          <div className="absolute bottom-2 right-2 text-[10px] font-medium uppercase tracking-[0.16em] text-white/45">
            16:9 · Safe area
          </div>
        </div>

        <div className="mt-2 flex items-center gap-2 rounded-md border border-[#27272a] bg-[#101012] px-2.5 py-2">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[11px] font-semibold uppercase tracking-[0.12em] text-zinc-300">
              {formatReference(verse)}
            </div>
            <div className="mt-0.5 text-[10px] text-zinc-600">
              {isLive ? "Currently on screen" : "Ready to present"}
            </div>
          </div>
          <Button
            type="button"
            size="xs"
            onClick={() => onPresent(verse)}
            title="Present this verse (Space)"
            className="brand-gradient h-7 shrink-0 gap-1 px-2.5 text-[11px] font-semibold text-white hover:brightness-110"
          >
            <Play className="size-3 fill-current" />
            Present
            <span className="ml-0.5 rounded-sm bg-black/25 px-1 py-0.5 font-mono text-[10px] font-semibold leading-none text-white/75">
              Space
            </span>
          </Button>
        </div>

        <div className="mt-auto flex flex-wrap items-center justify-center gap-x-2 gap-y-1 pt-2 text-[10px] font-medium uppercase tracking-[0.13em] text-zinc-600">
          <span className="inline-flex items-center gap-1">
            <HintKey>↑</HintKey>
            <HintKey>↓</HintKey>
            browse
          </span>
          <span className="text-zinc-800">·</span>
          <span className="inline-flex items-center gap-1">
            <HintKey>Space</HintKey>
            present
          </span>
          <span className="text-zinc-800">·</span>
          <span className="inline-flex items-center gap-1">
            <HintKey>Esc</HintKey>
            clear
          </span>
          <span className="text-zinc-800">·</span>
          <span className="inline-flex items-center gap-1">
            <HintKey>⌘K</HintKey>
            search
          </span>
        </div>
      </div>
    </Panel>
  );
}
