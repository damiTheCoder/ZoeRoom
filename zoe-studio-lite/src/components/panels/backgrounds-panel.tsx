import {
  Check,
  Layers,
  MonitorUp,
  Orbit,
  Paintbrush,
  Waves,
  Zap,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/studio-panel";
import { GradientBackground } from "@/components/gradient-background";
import type {
  ProjectorBackground,
  ProjectorBackgroundStyle,
} from "@/lib/projector";

const STYLES: {
  id: ProjectorBackgroundStyle;
  label: string;
  description: string;
  icon: typeof Waves;
}[] = [
  {
    id: "liquid",
    label: "Liquid",
    description: "Flowing fluid colour",
    icon: Waves,
  },
  {
    id: "space-warp",
    label: "Space Warp",
    description: "Deep, subtle distortion",
    icon: Orbit,
  },
  {
    id: "glass",
    label: "Glass",
    description: "Frosted, muted finish",
    icon: Layers,
  },
];

const PRESETS: { name: string; colors: [string, string] }[] = [
  { name: "Midnight", colors: ["#1d4ed8", "#0f766e"] },
  { name: "Ember", colors: ["#7c2d12", "#f59e0b"] },
  { name: "Aurora", colors: ["#0f766e", "#6ee7d0"] },
  { name: "Violet", colors: ["#4c1d95", "#db2777"] },
];

type BackgroundsPanelProps = {
  background: ProjectorBackground;
  onChange: (background: ProjectorBackground) => void;
  onApply: () => void;
  className?: string;
};

export function BackgroundsPanel({
  background,
  onChange,
  onApply,
  className,
}: BackgroundsPanelProps) {
  const updateColor = (index: 0 | 1, value: string) => {
    const colors: [string, string] = [background.colors[0], background.colors[1]];
    colors[index] = value;
    onChange({ ...background, colors });
  };

  return (
    <Panel className={cn("flex flex-col", className)}>
      <PanelHeader
        title="Backgrounds"
        icon={Paintbrush}
        badge={
          <Badge className="ml-0.5 h-4 gap-1 rounded-md border border-emerald-500/20 bg-emerald-500/10 px-1.5 text-[10px] font-bold tracking-[0.12em] text-emerald-300">
            <span className="size-1 rounded-full bg-emerald-400" />
            Live
          </Badge>
        }
        actions={
          <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-600">
            {background.animated ? "Animated" : "Static"}
          </span>
        }
      />

      <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto p-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(330px,0.9fr)]">
        <div className="flex min-h-0 flex-col gap-3">
          <div className="relative aspect-video overflow-hidden rounded-xl border border-[#27272a] shadow-[0_24px_60px_-30px_rgba(77,153,255,0.4)]">
            <GradientBackground background={background} />
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/20 px-8 text-center">
              <span className="text-[9px] font-bold uppercase tracking-[0.32em] text-white/55">
                Live preview
              </span>
              <p className="mt-3 max-w-[84%] text-[clamp(1.3rem,3.2vw,2.7rem)] font-semibold leading-[1.16] tracking-[-0.02em] text-white [text-wrap:balance] drop-shadow-[0_2px_12px_rgba(0,0,0,0.35)]">
                The Lord is my shepherd; I shall not want.
              </p>
              <span className="mt-3 text-[10px] font-bold uppercase tracking-[0.24em] text-white/70">
                Psalm 23:1 · KJV
              </span>
            </div>

            <div className="absolute left-3 top-3 rounded-full border border-white/15 bg-black/25 px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.18em] text-white/70 backdrop-blur-sm">
              Background
            </div>
            <div className="absolute right-3 top-3 rounded-full border border-white/15 bg-black/25 px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.18em] text-white/70 backdrop-blur-sm">
              {background.animated ? "Animated" : "Static"}
            </div>
          </div>

          <div className="rounded-lg border border-[#27272a] bg-[#0f0f11] px-3.5 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-400">
              How it is used
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-zinc-600">
              Verses, songs and the service timer sit on this background on the
              live display and projector. Slides keep their own background
              colour and media.
            </p>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <section className="rounded-lg border border-[#27272a] bg-[#0f0f11] p-3.5">
            <div className="mb-2.5 flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-400">
                Colours
              </h3>
              <span className="text-[10px] uppercase tracking-[0.14em] text-zinc-600">
                Two-stop gradient
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  ["From", background.colors[0], 0],
                  ["To", background.colors[1], 1],
                ] as const
              ).map(([label, color, index]) => (
                <label
                  key={label}
                  className="group relative flex cursor-pointer items-center gap-2.5 rounded-lg border border-[#2a2a2e] bg-[#141416] p-2 transition-colors hover:border-zinc-700"
                >
                  <span
                    className="relative size-9 shrink-0 overflow-hidden rounded-md ring-1 ring-white/15"
                    style={{ backgroundColor: color }}
                  >
                    <input
                      type="color"
                      value={color}
                      aria-label={`${label} colour`}
                      onChange={(event) =>
                        updateColor(index, event.target.value)
                      }
                      className="absolute inset-0 size-full cursor-pointer opacity-0"
                    />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-600">
                      {label}
                    </span>
                    <span className="block font-mono text-[12px] uppercase text-zinc-300">
                      {color}
                    </span>
                  </span>
                </label>
              ))}
            </div>

            <div className="mt-2.5 flex items-center gap-2">
              {PRESETS.map((preset) => (
                <button
                  key={preset.name}
                  type="button"
                  title={preset.name}
                  aria-label={`Use ${preset.name} gradient`}
                  onClick={() =>
                    onChange({
                      ...background,
                      colors: [preset.colors[0], preset.colors[1]],
                    })
                  }
                  className={cn(
                    "h-7 flex-1 rounded-md ring-1 transition-all hover:scale-[1.03]",
                    background.colors[0].toLowerCase() ===
                      preset.colors[0].toLowerCase() &&
                      background.colors[1].toLowerCase() ===
                        preset.colors[1].toLowerCase()
                      ? "ring-white/70"
                      : "ring-white/10",
                  )}
                  style={{
                    backgroundImage: `linear-gradient(135deg, ${preset.colors[0]}, ${preset.colors[1]})`,
                  }}
                />
              ))}
            </div>
          </section>

          <section className="rounded-lg border border-[#27272a] bg-[#0f0f11] p-3.5">
            <h3 className="mb-2.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-400">
              Animation
            </h3>

            <div className="grid gap-2">
              {STYLES.map((style) => {
                const Icon = style.icon;
                const active = background.style === style.id;
                return (
                  <button
                    key={style.id}
                    type="button"
                    onClick={() =>
                      onChange({ ...background, style: style.id })
                    }
                    className={cn(
                      "flex items-center gap-3 rounded-lg border p-2.5 text-left transition-colors",
                      active
                        ? "border-[#4d99ff]/45 bg-[#4d99ff]/10"
                        : "border-[#2a2a2e] bg-[#141416] hover:border-zinc-700 hover:bg-white/[0.03]",
                    )}
                  >
                    <span
                      className={cn(
                        "flex size-8 shrink-0 items-center justify-center rounded-md",
                        active
                          ? "bg-[#4d99ff]/15 text-[#8cc4ff]"
                          : "bg-[#1a1a1d] text-zinc-500",
                      )}
                    >
                      <Icon className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[12px] font-medium text-zinc-200">
                        {style.label}
                      </span>
                      <span className="block text-[11px] text-zinc-600">
                        {style.description}
                      </span>
                    </span>
                    {active ? (
                      <Check className="size-3.5 text-[#8cc4ff]" />
                    ) : null}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() =>
                onChange({ ...background, animated: !background.animated })
              }
              className="mt-2.5 flex w-full items-center justify-between rounded-lg border border-[#2a2a2e] bg-[#141416] px-3 py-2.5 text-left transition-colors hover:border-zinc-700"
            >
              <span className="flex items-center gap-2.5">
                <Zap
                  className={cn(
                    "size-4",
                    background.animated ? "text-[#8cc4ff]" : "text-zinc-600",
                  )}
                />
                <span>
                  <span className="block text-[12px] font-medium text-zinc-200">
                    Animated background
                  </span>
                  <span className="block text-[11px] text-zinc-600">
                    Turn off to save battery
                  </span>
                </span>
              </span>
              <span
                className={cn(
                  "relative h-5 w-9 shrink-0 rounded-full transition-colors",
                  background.animated ? "bg-[#4d99ff]" : "bg-zinc-700",
                )}
              >
                <span
                  className={cn(
                    "absolute top-0.5 size-4 rounded-full bg-white shadow-sm transition-transform",
                    background.animated ? "translate-x-4" : "translate-x-0.5",
                  )}
                />
              </span>
            </button>
          </section>

          <Button
            type="button"
            onClick={onApply}
            className="brand-gradient h-9 gap-2 text-[13px] font-semibold text-white hover:brightness-110"
          >
            <MonitorUp className="size-4" />
            Push to projector
          </Button>
        </div>
      </div>
    </Panel>
  );
}
