import type { RefObject } from "react";
import { Eye, Layers, Play, PenLine, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel, PanelHeader } from "@/components/studio-panel";
import {
  DEFAULT_SLIDE_BACKGROUND,
  readableTextColor,
  slideDisplayTitle,
  type SlideDraft,
} from "@/data/media";

type SlideEditorPanelProps = {
  draft: SlideDraft | null;
  isLive: boolean;
  onChange: (patch: Partial<SlideDraft>) => void;
  onPresent: () => void;
  onCreate: () => void;
  titleInputRef?: RefObject<HTMLInputElement | null>;
  className?: string;
};

const fieldClass =
  "bg-[#0f0f11] text-[13px] text-zinc-200 shadow-[inset_0_0_0_1px_#2a2a2f] focus-visible:shadow-[inset_0_0_0_1px_rgba(59,130,246,0.55)]";

export function SlideEditorPanel({
  draft,
  isLive,
  onChange,
  onPresent,
  onCreate,
  titleInputRef,
  className,
}: SlideEditorPanelProps) {
  if (!draft) {
    return (
      <Panel className={cn("flex flex-col", className)}>
        <PanelHeader title="Slide editor" icon={PenLine} />
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-8 text-center">
          <div className="flex size-11 items-center justify-center rounded-full border border-[#2b2b2f] bg-[#18181b]">
            <Layers className="size-5 text-zinc-600" />
          </div>
          <p className="mt-3 text-[14px] font-medium text-zinc-400">
            Select a slide to edit
          </p>
          <p className="mt-1 max-w-56 text-[12px] leading-relaxed text-zinc-600">
            Or create a new custom announcement for the screen.
          </p>
          <Button
            type="button"
            size="sm"
            onClick={onCreate}
            className="mt-3 gap-1.5 bg-orange-500/15 text-orange-300 hover:bg-orange-500/25"
          >
            <Plus className="size-3.5" />
            New slide
          </Button>
        </div>
      </Panel>
    );
  }

  const foreground = readableTextColor(draft.backgroundColor);

  return (
    <Panel className={cn("flex flex-col", className)}>
      <PanelHeader
        title="Slide editor"
        icon={PenLine}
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
            title="Present this slide (or press Space when not typing in the editor)"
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
          <label className="grid gap-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
              Title
            </span>
            <Input
              ref={titleInputRef}
              value={draft.title}
              onChange={(event) => onChange({ title: event.target.value })}
              placeholder="Welcome to Church"
              className={fieldClass}
            />
          </label>

          <label className="grid gap-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
              Content
            </span>
            <textarea
              value={draft.content}
              onChange={(event) => onChange({ content: event.target.value })}
              placeholder="Write the announcement, welcome, or message here…"
              rows={5}
              className={cn(
                "min-h-[118px] w-full resize-y rounded-lg bg-[#0f0f11] px-3 py-2 text-[13px] leading-relaxed text-zinc-200 outline-none placeholder:text-zinc-600",
                "shadow-[inset_0_0_0_1px_#2a2a2f] focus:shadow-[inset_0_0_0_1px_rgba(59,130,246,0.55)]",
              )}
            />
          </label>

          <div className="grid gap-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
              Background color
            </span>
            <div className="flex items-center gap-2">
              <label
                className="relative flex size-9 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-md shadow-[inset_0_0_0_1px_rgba(255,255,255,0.1)]"
                style={{ backgroundColor: draft.backgroundColor }}
                title="Choose background color"
              >
                <input
                  type="color"
                  value={draft.backgroundColor}
                  onChange={(event) =>
                    onChange({ backgroundColor: event.target.value })
                  }
                  className="absolute inset-0 size-full cursor-pointer opacity-0"
                />
                <Eye className="size-3.5" style={{ color: foreground }} />
              </label>
              <Input
                value={draft.backgroundColor}
                onChange={(event) =>
                  onChange({ backgroundColor: event.target.value })
                }
                placeholder={DEFAULT_SLIDE_BACKGROUND}
                className={cn(fieldClass, "w-32 font-mono uppercase")}
              />
              <span className="text-[11px] text-zinc-600">
                Pick a color and the slide preview updates instantly.
              </span>
            </div>
          </div>
        </div>

        <div className="px-3.5 pb-3.5">
          <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-600">
            <span>Live preview · 16:9</span>
            <span>Safe area</span>
          </div>
          <div
            className="relative flex aspect-video w-full flex-col items-center justify-center overflow-hidden rounded-lg px-6 text-center shadow-[0_18px_45px_-26px_rgba(0,0,0,0.9)]"
            style={{ backgroundColor: draft.backgroundColor }}
          >
            <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_120%,rgba(255,255,255,0.16),transparent_60%)]" />
            <p
              className="relative line-clamp-2 text-[clamp(1.15rem,2.4vw,2rem)] font-bold leading-[1.1] tracking-[-0.025em] [text-wrap:balance]"
              style={{ color: foreground }}
            >
              {slideDisplayTitle(draft.title)}
            </p>
            {draft.content.trim() ? (
              <p
                className="relative mt-2 line-clamp-4 whitespace-pre-wrap text-[clamp(0.72rem,1.25vw,1rem)] font-medium leading-[1.45] opacity-90 [text-wrap:balance]"
                style={{ color: foreground }}
              >
                {draft.content}
              </p>
            ) : null}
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
