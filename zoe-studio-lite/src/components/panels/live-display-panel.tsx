import { History, MonitorOff, MonitorPlay, Radio } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Panel, PanelHeader, StatusDot } from "@/components/studio-panel";
import {
  formatReference,
  type Translation,
  type Verse,
} from "@/data/bible";

type LiveDisplayPanelProps = {
  activeVerse: Verse | null;
  history: Verse[];
  translation: Translation;
  live: boolean;
  blackout: boolean;
  onSelectHistory: (verse: Verse) => void;
  className?: string;
};

export function LiveDisplayPanel({
  activeVerse,
  history,
  translation,
  live,
  blackout,
  onSelectHistory,
  className,
}: LiveDisplayPanelProps) {
  const hidden = blackout || !live || !activeVerse;
  const statusTitle = blackout
    ? "Output blacked out"
    : !live
      ? "Output paused"
      : "No verse on screen";
  const statusCopy = blackout
    ? "The projector is hidden. Toggle BLACK in the top bar to restore the live slide."
    : !live
      ? "Live output is paused. Press LIVE in the top bar to resume the projector."
      : "Present a detection or choose a verse to send it to the live display.";

  return (
    <Panel className={cn("flex flex-col", className)}>
      <PanelHeader
        title="Live display"
        icon={MonitorPlay}
        badge={
          live && activeVerse && !blackout ? (
            <Badge className="ml-0.5 h-4 gap-1 rounded-md border border-orange-500/20 bg-orange-500/10 px-1.5 text-[10px] font-bold tracking-[0.12em] text-orange-400">
              <StatusDot className="text-orange-400" pulse />
              On air
            </Badge>
          ) : null
        }
        actions={
          <div className="flex items-center gap-1 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
            <Radio className="size-3 text-zinc-600" />
            {translation}
          </div>
        }
      />

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_100%_0%,rgba(77,153,255,0.1),transparent_48%)]" />

        {hidden ? (
          <div className="relative flex h-full flex-col items-center justify-center px-8 text-center">
            <div className="flex size-11 items-center justify-center rounded-full border border-[#2b2b2f] bg-[#18181b]">
              <MonitorOff className="size-4.5 text-zinc-600" />
            </div>
            <p className="mt-3 text-[14px] font-medium text-zinc-400">
              {statusTitle}
            </p>
            <p className="mt-1 max-w-48 text-[12px] leading-relaxed text-zinc-600">
              {statusCopy}
            </p>
          </div>
        ) : (
          <div className="relative flex h-full min-h-0 flex-col px-4 py-4">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[11px] font-bold uppercase tracking-[0.2em] text-orange-400">
                {formatReference(activeVerse, translation)}
              </div>
              <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.14em] text-emerald-400">
                <StatusDot className="text-emerald-400" />
                On screen
              </div>
            </div>

            <p className="mt-3 text-[17px] font-medium leading-[1.72] tracking-[-0.012em] text-zinc-100">
              {activeVerse.text}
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
        )}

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
