import { useEffect, useRef, useState } from "react";
import { FluidShader, type FluidShaderOptions } from "fluid-shader";
import { cn } from "@/lib/utils";
import type {
  ProjectorBackground,
  ProjectorBackgroundStyle,
} from "@/lib/projector";

const STYLE_OPTIONS: Record<ProjectorBackgroundStyle, FluidShaderOptions> = {
  liquid: { speed: 0.12, grain: 0.03, warp: 0.22, interaction: 0.18 },
  "space-warp": { speed: 0.05, grain: 0.05, warp: 0.72, interaction: 0.06 },
  glass: { speed: 0.08, grain: 0.12, warp: 0.16, interaction: 0.08 },
};

const channel = (value: string) => {
  const hex = value.replace("#", "");
  const normalized =
    hex.length === 3
      ? hex
          .split("")
          .map((character) => character + character)
          .join("")
      : hex;
  return [
    Number.parseInt(normalized.slice(0, 2), 16),
    Number.parseInt(normalized.slice(2, 4), 16),
    Number.parseInt(normalized.slice(4, 6), 16),
  ];
};

let shaderWarningLogged = false;

const toHex = (value: number) =>
  Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, "0");

const mix = (from: string, to: string, amount: number) => {
  const [r1, g1, b1] = channel(from);
  const [r2, g2, b2] = channel(to);
  return `#${toHex(r1 + (r2 - r1) * amount)}${toHex(
    g1 + (g2 - g1) * amount,
  )}${toHex(b1 + (b2 - b1) * amount)}`;
};

/** The shader wants five colours; interpolate the two the operator picked. */
const palette = (colors: [string, string]) => [
  colors[0],
  mix(colors[0], colors[1], 0.25),
  mix(colors[0], colors[1], 0.5),
  mix(colors[0], colors[1], 0.75),
  colors[1],
];

type GradientBackgroundProps = {
  background: ProjectorBackground;
  className?: string;
};

export function GradientBackground({
  background,
  className,
}: GradientBackgroundProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const shaderRef = useRef<FluidShader | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [shaderFailed, setShaderFailed] = useState(false);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  const animated = background.animated && !reducedMotion;
  const forceCss =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("cssbg") === "1";
  const cssAnimated = animated && (shaderFailed || forceCss);

  // Recreate the shader when the animation style changes. Colours are updated
  // in place below so dragging a colour picker does not rebuild WebGL.
  useEffect(() => {
    if (!animated || shaderFailed || forceCss) return;

    const canvas = canvasRef.current;
    if (!canvas) return;

    let shader: FluidShader | null = null;
    try {
      shader = new FluidShader(canvas, {
        colors: palette(background.colors),
        ...STYLE_OPTIONS[background.style],
      });
      shaderRef.current = shader;
    } catch (error) {
      if (!shaderWarningLogged) {
        shaderWarningLogged = true;
        console.warn(
          "WebGL background unavailable; using the CSS animation fallback.",
          error,
        );
      }
      setShaderFailed(true);
    }

    return () => {
      shader?.destroy();
      if (shaderRef.current === shader) shaderRef.current = null;
    };
    // Colours are intentionally excluded: they are applied by the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animated, background.style, shaderFailed, forceCss]);

  useEffect(() => {
    if (!animated) return;
    shaderRef.current?.setOptions({ colors: palette(background.colors) });
  }, [animated, background.colors[0], background.colors[1]]);

  return (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-0 overflow-hidden",
        className,
      )}
    >
      <div
        className="absolute inset-0"
        style={{
          backgroundImage: `linear-gradient(135deg, ${background.colors[0]}, ${background.colors[1]})`,
        }}
      />

      {animated && !shaderFailed && !forceCss ? (
        <canvas
          ref={canvasRef}
          className="absolute inset-0 block h-full w-full"
        />
      ) : null}

      {cssAnimated ? (
        <div className="absolute inset-0 overflow-hidden">
          {background.style === "liquid" ? (
            <>
              <span
                className="zoe-blob zoe-blob-1"
                style={{
                  background: `radial-gradient(circle, ${background.colors[0]}, transparent 62%)`,
                }}
              />
              <span
                className="zoe-blob zoe-blob-2"
                style={{
                  background: `radial-gradient(circle, ${background.colors[1]}, transparent 62%)`,
                }}
              />
              <span
                className="zoe-blob zoe-blob-3"
                style={{
                  background: `radial-gradient(circle, ${mix(
                    background.colors[0],
                    background.colors[1],
                    0.5,
                  )}, transparent 62%)`,
                }}
              />
            </>
          ) : background.style === "space-warp" ? (
            <>
              <div
                className="zoe-warp"
                style={{
                  background: `conic-gradient(from 0deg at 50% 50%, ${
                    background.colors[0]
                  }, ${background.colors[1]}, ${mix(
                    background.colors[0],
                    background.colors[1],
                    0.5,
                  )}, ${background.colors[0]})`,
                }}
              />
              <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,transparent_28%,rgba(0,0,0,0.55)_100%)]" />
            </>
          ) : (
            <>
              <div className="zoe-glass" />
              <div className="absolute inset-0 bg-white/[0.07] backdrop-blur-md" />
              <div className="absolute inset-0 bg-[radial-gradient(circle_at_70%_20%,rgba(255,255,255,0.18),transparent_45%)]" />
            </>
          )}
        </div>
      ) : null}

      {background.style === "glass" ? (
        <>
          <div className="absolute inset-0 bg-white/[0.07] backdrop-blur-md" />
          <div className="absolute inset-0 bg-[linear-gradient(120deg,rgba(255,255,255,0.2),transparent_38%,rgba(255,255,255,0.08))]" />
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_75%_15%,rgba(255,255,255,0.18),transparent_40%)]" />
        </>
      ) : null}

      {background.style === "space-warp" ? (
        <>
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_30%,rgba(0,0,0,0.42)_100%)]" />
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_50%,rgba(255,255,255,0.06),transparent_55%)]" />
        </>
      ) : null}

      {background.style === "liquid" ? (
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_20%_18%,rgba(255,255,255,0.14),transparent_45%)]" />
      ) : null}
    </div>
  );
}
