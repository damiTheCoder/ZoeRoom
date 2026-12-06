import type { RefObject } from "react";
import { FileMusic, Music2, Play, Plus, Upload } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel, PanelHeader } from "@/components/studio-panel";
import { songDisplayTitle, type SongDraft } from "@/data/media";

type SongEditorPanelProps = {
  draft: SongDraft | null;
  isLive: boolean;
  onChange: (patch: Partial<SongDraft>) => void;
  onPresent: () => void;
  onCreate: () => void;
  onOpenImport?: () => void;
  titleInputRef?: RefObject<HTMLInputElement | null>;
  className?: string;
};

const fieldClass =
  "bg-[#0f0f11] text-[13px] text-zinc-200 shadow-[inset_0_0_0_1px_#2a2a2f] focus-visible:shadow-[inset_0_0_0_1px_rgba(59,130,246,0.55)]";

export function SongEditorPanel({
  draft,
  isLive,
  onChange,
  onPresent,
  onCreate,
  onOpenImport,
  titleInputRef,
  className,
}: SongEditorPanelProps) {
  if (!draft) {
    return (
      <Panel className={cn("flex flex-col", className)}>
        <PanelHeader title="Song editor" icon={FileMusic} />
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-8 text-center">
          <div className="flex size-11 items-center justify-center rounded-full border border-[#2b2b2f] bg-[#18181b]">
            <Music2 className="size-5 text-zinc-600" />
          </div>
          <p className="mt-3 text-[14px] font-medium text-zinc-400">
            Select a song to edit
          </p>
          <p className="mt-1 max-w-56 text-[12px] leading-relaxed text-zinc-600">
            Import lyrics or create a new song for the service.
          </p>
          <div className="mt-3 flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={onCreate}
              className="gap-1.5 bg-orange-500/15 text-orange-300 hover:bg-orange-500/25"
            >
              <Plus className="size-3.5" />
              New song
            </Button>
            {onOpenImport ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onOpenImport}
                className="gap-1.5 border-[#2b2b2f] bg-transparent text-zinc-300 hover:bg-white/[0.05] hover:text-white"
              >
                <Upload className="size-3.5" />
                Import
              </Button>
            ) : null}
          </div>
        </div>
      </Panel>
    );
  }

  return (
    <Panel className={cn("flex flex-col", className)}>
      <PanelHeader
        title="Song editor"
        icon={FileMusic}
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
          <Button
            type="button"
            size="xs"
            onClick={onPresent}
            title="Present this song (or press Space when not typing in the editor)"
            className="gap-1 rounded-md bg-orange-500/15 px-2 text-[11px] font-semibold text-orange-300 hover:bg-orange-500/25"
          >
            <Play className="size-3 fill-current" />
            Present
            <kbd className="ml-0.5 rounded-sm bg-black/25 px-1 py-0.5 font-mono text-[10px] font-semibold leading-none text-orange-200/80">
              Space
            </kbd>
          </Button>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="grid gap-3 p-3.5">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                Title
              </span>
              <Input
                ref={titleInputRef}
                value={draft.title}
                onChange={(event) => onChange({ title: event.target.value })}
                placeholder="Amazing Grace"
                className={fieldClass}
              />
            </label>
            <label className="grid gap-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                Author
              </span>
              <Input
                value={draft.author}
                onChange={(event) => onChange({ author: event.target.value })}
                placeholder="John Newton"
                className={fieldClass}
              />
            </label>
          </div>

          <label className="grid gap-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
              Lyrics
            </span>
            <textarea
              value={draft.lyrics}
              onChange={(event) => onChange({ lyrics: event.target.value })}
              placeholder={"Amazing grace, how sweet the sound\nThat saved a wretch like me…"}
              rows={10}
              className="min-h-[220px] w-full resize-y rounded-lg bg-[#0f0f11] px-3 py-2 text-[13px] leading-[1.65] text-zinc-200 outline-none placeholder:text-zinc-600 shadow-[inset_0_0_0_1px_#2a2a2f] focus:shadow-[inset_0_0_0_1px_rgba(59,130,246,0.55)]"
            />
          </label>
        </div>

        <div className="px-3.5 pb-3.5">
          <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-600">
            <span>Live preview · 16:9</span>
            <span>Lyrics</span>
          </div>
          <div className="relative flex aspect-video w-full flex-col items-center justify-center overflow-hidden rounded-lg bg-[#070709] px-6 text-center shadow-[0_18px_45px_-26px_rgba(0,0,0,0.9)]">
            <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_118%,rgba(77,153,255,0.18),transparent_60%)]" />
            <p className="relative line-clamp-1 text-[clamp(1rem,2.2vw,1.7rem)] font-bold leading-[1.1] tracking-[-0.02em] text-white">
              {songDisplayTitle(draft.title)}
            </p>
            {draft.author.trim() ? (
              <p className="relative mt-1 text-[clamp(0.45rem,0.8vw,0.65rem)] font-semibold uppercase tracking-[0.24em] text-sky-300/70">
                {draft.author}
              </p>
            ) : null}
            <p className="relative mt-2 line-clamp-5 whitespace-pre-wrap text-[clamp(0.62rem,1.05vw,0.85rem)] font-medium leading-[1.5] text-white/90">
              {draft.lyrics || "No lyrics yet"}
            </p>
          </div>
        </div>
      </div>

      <div className="flex h-8 shrink-0 items-center justify-center gap-2 border-t border-[#27272a] text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
        <span>Space present</span>
        <span className="text-zinc-800">·</span>
        <span>↑↓ browse</span>
        <span className="text-zinc-800">·</span>
        <span>Esc clear</span>
      </div>
    </Panel>
  );
}
