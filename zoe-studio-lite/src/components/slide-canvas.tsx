import type { MouseEvent } from "react";
import { cn } from "@/lib/utils";
import { GradientBackground } from "@/components/gradient-background";
import { SlideMedia } from "@/components/slide-media";
import {
  fittedFontSize,
  slideItemText,
  type DeckSlide,
  type SlideBackground,
  type SlideItem,
  type SlideTextAlign,
  type VariableContext,
} from "@/lib/slide-deck";

const alignClass: Record<SlideTextAlign, string> = {
  left: "items-start text-left",
  center: "items-center text-center",
  right: "items-end text-right",
};

const weightClass = {
  normal: "font-normal",
  semibold: "font-semibold",
  bold: "font-bold",
} as const;

export function SlideBackgroundLayer({
  background,
  className,
}: {
  background: SlideBackground;
  className?: string;
}) {
  if (background.type === "animated") {
    return (
      <GradientBackground
        className={className}
        background={{
          colors: background.animatedColors,
          style: background.animatedStyle,
          animated: background.animated,
        }}
      />
    );
  }

  if (background.type === "gradient") {
    return (
      <div
        aria-hidden="true"
        className={cn("pointer-events-none absolute inset-0", className)}
        style={{
          backgroundImage: `linear-gradient(${background.gradientAngle}deg, ${background.gradientFrom}, ${background.gradientTo})`,
        }}
      />
    );
  }

  if (background.type === "image" && background.mediaPath) {
    return (
      <div className={cn("absolute inset-0 overflow-hidden", className)}>
        <SlideMedia
          path={background.mediaPath}
          type={background.mediaType}
          className="h-full w-full object-cover"
        />
        <div className="pointer-events-none absolute inset-0 bg-black/35" />
      </div>
    );
  }

  return null;
}

type SlideCanvasProps = {
  slide: DeckSlide;
  context?: VariableContext;
  className?: string;
  selectedItemId?: string | null;
  onSelectItem?: (itemId: string) => void;
  onItemContextMenu?: (
    item: SlideItem,
    event: MouseEvent<HTMLDivElement>,
  ) => void;
  interactive?: boolean;
  showSafeArea?: boolean;
};

/**
 * Shared 16:9 renderer for the editor canvas, Live Display previews and the
 * projector. Positions and font sizes are percentages/cqw so the same deck
 * scales from a thumbnail to a 1080p projector without recalculating layout.
 */
export function SlideCanvas({
  slide,
  context,
  className,
  selectedItemId,
  onSelectItem,
  onItemContextMenu,
  interactive = false,
  showSafeArea = false,
}: SlideCanvasProps) {
  const hasText = slide.items.some(
    (item) => item.kind !== "media" && slideItemText(item, context).trim(),
  );
  const mediaItems = slide.items.filter((item) => item.kind === "media");
  const textItems = slide.items.filter((item) => item.kind !== "media");

  return (
    <div
      className={cn(
        "relative aspect-video w-full select-none overflow-hidden",
        className,
      )}
      style={{
        backgroundColor: slide.background.color,
        containerType: "inline-size",
      }}
    >
      <SlideBackgroundLayer background={slide.background} />

      {hasText && slide.background.type === "image" ? (
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/60 via-black/10 to-black/35" />
      ) : null}

      {mediaItems.map((item) => (
        <div
          key={item.id}
          data-slide-item-id={item.id}
          className={cn(
            "absolute",
            interactive ? "cursor-pointer" : "pointer-events-none",
            selectedItemId === item.id &&
              "outline outline-2 outline-offset-2 outline-sky-400/80",
          )}
          style={{
            left: `${item.x}%`,
            top: `${item.y}%`,
            width: `${item.width}%`,
            height: `${item.height}%`,
          }}
          onPointerDown={
            interactive && onSelectItem
              ? (event) => {
                  event.stopPropagation();
                  onSelectItem(item.id);
                }
              : undefined
          }
          onContextMenu={
            interactive && onItemContextMenu
              ? (event) => onItemContextMenu(item, event)
              : undefined
          }
        >
          <SlideMedia
            path={item.mediaPath}
            type={item.mediaType}
            className={cn(
              "h-full w-full",
              item.fit === "cover" ? "object-cover" : "object-contain",
            )}
          />
        </div>
      ))}

      {textItems.map((item) => {
        const text = slideItemText(item, context);
        const fontSize = fittedFontSize(item, text);
        const lines = text.split("\n");
        return (
          <div
            key={item.id}
            data-slide-item-id={item.id}
            className={cn(
              "absolute flex",
              alignClass[item.align],
              interactive ? "cursor-pointer" : "pointer-events-none",
              selectedItemId === item.id &&
                "outline outline-2 outline-offset-2 outline-sky-400/80",
            )}
            style={{
              left: `${item.x}%`,
              top: `${item.y}%`,
              width: `${item.width}%`,
              height: `${item.height}%`,
            }}
            onPointerDown={
              interactive && onSelectItem
                ? (event) => {
                    event.stopPropagation();
                    onSelectItem(item.id);
                  }
                : undefined
            }
            onContextMenu={
              interactive && onItemContextMenu
                ? (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onItemContextMenu(item, event);
                  }
                : undefined
            }
          >
            <p
              className={cn(
                "w-full whitespace-pre-wrap leading-[1.18] tracking-[-0.01em]",
                weightClass[item.weight],
              )}
              style={{
                fontSize: `${fontSize / 10}cqw`,
                color: item.color,
                textAlign: item.align,
              }}
            >
              {item.reveal === "line"
                ? lines.map((line, index) => (
                    <span
                      key={`${item.id}-line-${index}`}
                      className="slide-line-reveal block"
                      style={{ animationDelay: `${index * 0.16}s` }}
                    >
                      {line || "\u00a0"}
                    </span>
                  ))
                : text}
            </p>
          </div>
        );
      })}

      {showSafeArea ? (
        <div className="pointer-events-none absolute inset-[5%] rounded-sm border border-dashed border-white/15" />
      ) : null}
    </div>
  );
}
