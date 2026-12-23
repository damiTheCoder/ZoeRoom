import { useEffect, useMemo, useState } from "react";
import { FileText, LayoutTemplate, Plus, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { deckFromText } from "@/lib/slide-deck";

export type NewSlideRequest =
  | { kind: "blank"; title: string }
  | { kind: "text"; title: string; text: string; maxLines: number };

type NewSlideDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialText?: string;
  onCreate: (request: NewSlideRequest) => void;
};

const SAMPLE = `Title=Sunday Announcements

Welcome to church
We are glad you are here

[Youth]
Youth night this Friday at 7 PM
Bring a friend

Next week
Baptism service at 10 AM`;

const fieldClass =
  "bg-[#0f0f11] text-[13px] text-zinc-200 shadow-[inset_0_0_0_1px_#2a2a2f] focus-visible:shadow-[inset_0_0_0_1px_rgba(59,130,246,0.55)]";

export function NewSlideDialog({
  open,
  onOpenChange,
  initialText = "",
  onCreate,
}: NewSlideDialogProps) {
  const [mode, setMode] = useState<"blank" | "text">("blank");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [maxLines, setMaxLines] = useState(0);

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setMaxLines(0);
    if (initialText.trim()) {
      setMode("text");
      setText(initialText);
    } else {
      setMode("blank");
      setText("");
    }
    // Only reset when the dialog opens (or the prefilled clipboard changes).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const preview = useMemo(
    () => deckFromText(text, { maxLines }),
    [text, title, maxLines],
  );
  const sections = useMemo(
    () => new Set(preview.slides.map((slide) => slide.section).filter(Boolean)),
    [preview],
  );

  const submit = () => {
    if (mode === "blank") {
      onCreate({ kind: "blank", title: title.trim() });
    } else {
      onCreate({
        kind: "text",
        title: title.trim(),
        text,
        maxLines: Math.max(0, maxLines),
      });
    }
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="border border-[#27272a] bg-[#141416] p-0 text-zinc-200 shadow-2xl shadow-black/70 sm:max-w-2xl">
        <div className="border-b border-[#27272a] px-5 py-4">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[15px] font-semibold text-white">
              <Sparkles className="size-4 text-sky-400" />
              New slide
            </DialogTitle>
            <DialogDescription className="text-[12px] leading-relaxed text-zinc-500">
              Start with a blank slide or paste text to build a multi-slide
              deck. No song parsing is applied here.
            </DialogDescription>
          </DialogHeader>
        </div>

        <div className="max-h-[70vh] overflow-y-auto px-5 py-4">
          <div className="grid grid-cols-2 gap-3">
            {[
              {
                id: "blank" as const,
                label: "Blank Slide",
                copy: "One empty 16:9 slide ready for text, media or variables.",
                icon: LayoutTemplate,
              },
              {
                id: "text" as const,
                label: "Paste Text / Quick Slide",
                copy: "Blank lines split slides, [Section] groups them, Title= names the deck.",
                icon: FileText,
              },
            ].map((option) => {
              const Icon = option.icon;
              const active = mode === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setMode(option.id)}
                  className={cn(
                    "rounded-xl border p-3.5 text-left transition-colors",
                    active
                      ? "border-sky-400/50 bg-sky-500/[0.08]"
                      : "border-[#27272a] bg-[#101012] hover:border-[#35353b] hover:bg-white/[0.03]",
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        "flex size-7 items-center justify-center rounded-md",
                        active
                          ? "bg-sky-500/15 text-sky-300"
                          : "bg-white/[0.05] text-zinc-500",
                      )}
                    >
                      <Icon className="size-3.5" />
                    </span>
                    <span className="text-[13px] font-semibold text-zinc-100">
                      {option.label}
                    </span>
                  </div>
                  <p className="mt-2 text-[11px] leading-relaxed text-zinc-500">
                    {option.copy}
                  </p>
                </button>
              );
            })}
          </div>

          <div className="mt-4 grid gap-3">
            <label className="grid gap-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                Slide title
              </span>
              <Input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="e.g. Sunday announcements"
                className={fieldClass}
              />
            </label>

            {mode === "text" ? (
              <>
                <label className="grid gap-1.5">
                  <span className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                    <span>Paste text</span>
                    <button
                      type="button"
                      onClick={() => setText(SAMPLE)}
                      className="text-[10px] font-medium normal-case tracking-normal text-sky-400 hover:text-sky-300"
                    >
                      Load example
                    </button>
                  </span>
                  <textarea
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                    rows={9}
                    autoFocus
                    placeholder={
                      "Paste or type here…\n\nBlank lines separate slides.\n[Section] labels create groups.\nTitle=My deck"
                    }
                    className={cn(
                      "min-h-[190px] w-full resize-y rounded-lg px-3 py-2 text-[13px] leading-relaxed text-zinc-200 outline-none placeholder:text-zinc-600",
                      fieldClass,
                    )}
                  />
                </label>

                <div className="flex flex-wrap items-end justify-between gap-3">
                  <label className="grid gap-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                      Max lines per slide
                    </span>
                    <Input
                      type="number"
                      min={0}
                      max={40}
                      value={maxLines}
                      onChange={(event) =>
                        setMaxLines(
                          Math.max(
                            0,
                            Number.parseInt(event.target.value, 10) || 0,
                          ),
                        )
                      }
                      className={cn(fieldClass, "w-28 font-mono")}
                    />
                  </label>
                  <p className="text-[11px] leading-relaxed text-zinc-600">
                    0 keeps each paragraph whole. Higher numbers split long
                    paragraphs.
                  </p>
                </div>

                <div className="rounded-lg border border-[#27272a] bg-[#0f0f11] px-3 py-2.5">
                  <div className="flex items-center justify-between text-[11px] text-zinc-400">
                    <span>
                      <span className="font-semibold text-zinc-200">
                        {preview.slides.length}
                      </span>{" "}
                      {preview.slides.length === 1 ? "slide" : "slides"}
                    </span>
                    <span>
                      {sections.size > 0
                        ? `${sections.size} ${sections.size === 1 ? "group" : "groups"}`
                        : "No groups"}
                    </span>
                  </div>
                  {preview.slides.length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {preview.slides.slice(0, 8).map((slide, index) => {
                        const first =
                          slide.items[0]?.kind === "text"
                            ? slide.items[0].text
                            : "";
                        return (
                          <span
                            key={slide.id}
                            className="max-w-[190px] truncate rounded-md border border-[#2a2a2f] bg-[#151518] px-2 py-1 text-[10px] text-zinc-400"
                            title={first}
                          >
                            {index + 1}. {slide.section ? `[${slide.section}] ` : ""}
                            {first.split("\n")[0] || "Empty slide"}
                          </span>
                        );
                      })}
                      {preview.slides.length > 8 ? (
                        <span className="px-1 py-1 text-[10px] text-zinc-600">
                          +{preview.slides.length - 8} more
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </>
            ) : null}
          </div>
        </div>

        <DialogFooter className="mx-0 mb-0 rounded-b-xl border-t border-[#27272a] bg-[#101012] px-5 py-3.5">
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
            className="text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200"
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={submit}
            disabled={mode === "text" && !text.trim()}
            className="gap-1.5 bg-sky-500 text-white hover:bg-sky-400"
          >
            <Plus className="size-3.5" />
            {mode === "blank" ? "Create blank slide" : "Build slides"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
