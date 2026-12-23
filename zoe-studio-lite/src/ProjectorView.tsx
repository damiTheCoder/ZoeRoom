import { useEffect, useRef, useState } from "react";
import logo from "@/assets/lite-room-logo.png";
import { SlideMedia } from "@/components/slide-media";
import { SlideCanvas } from "@/components/slide-canvas";
import { GradientBackground } from "@/components/gradient-background";
import { readableTextColor } from "@/data/media";
import type { DeckSlide } from "@/lib/slide-deck";
import { useTimerRemaining } from "@/hooks/useTimerRemaining";
import { formatClock } from "@/lib/timer";
import {
  DEFAULT_BACKGROUND,
  notifyProjectorReady,
  readProjectorBackground,
  readProjectorState,
  subscribeToProjector,
  subscribeToProjectorBackground,
  type ProjectorBackground,
  type ProjectorPayload,
  type ProjectorState,
} from "@/lib/projector";

function ProjectorFooter({ color }: { color?: string }) {
  return (
    <div
      className="pointer-events-none absolute bottom-[3.2vh] left-1/2 flex -translate-x-1/2 items-center gap-2.5 text-[clamp(0.55rem,0.8vw,0.85rem)] font-semibold uppercase tracking-[0.3em] text-white/25"
      style={color ? { color, opacity: 0.38 } : undefined}
    >
      <img
        src={logo}
        alt=""
        className="size-6 object-contain opacity-60"
        draggable={false}
      />
      Lite Room
    </div>
  );
}

function VerseProjection({
  payload,
}: {
  payload: Extract<ProjectorPayload, { type: "VERSE" }>;
}) {
  return (
    <>
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_120%,rgba(77,153,255,0.2),transparent_58%)]" />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-sky-400/50 to-transparent" />

      <div className="relative mx-auto flex max-w-[82vw] flex-col items-center px-[6vw] text-center">
        <div className="text-[clamp(0.9rem,1.9vw,1.8rem)] font-bold uppercase tracking-[0.38em] text-sky-300">
          {payload.reference}
          {payload.translation ? (
            <span className="ml-2 text-sky-300/60">
              ({payload.translation})
            </span>
          ) : null}
        </div>

        <p className="mt-[clamp(1.5rem,4vh,3.5rem)] text-[clamp(2rem,4.8vw,5.6rem)] font-medium leading-[1.22] tracking-[-0.02em] text-white [text-wrap:balance]">
          {payload.text}
        </p>
      </div>
    </>
  );
}

function SlideProjection({
  payload,
}: {
  payload: Extract<ProjectorPayload, { type: "SLIDE" }>;
}) {
  const hasDeck = Boolean(
    payload.background || (payload.items && payload.items.length > 0),
  );

  if (hasDeck) {
    const slide: DeckSlide = {
      id: "projector",
      section: payload.section ?? "",
      background:
        payload.background ?? {
          type: "solid",
          color: payload.backgroundColor || "#101014",
          gradientFrom: "#101014",
          gradientTo: "#1d2b4a",
          gradientAngle: 160,
          mediaPath: "",
          mediaType: "",
          mediaName: "",
          animatedStyle: "liquid",
          animatedColors: ["#1d4ed8", "#0f766e"],
          animated: true,
        },
      items: payload.items ?? [],
    };
    return (
      <div className="relative h-full w-full overflow-hidden">
        <SlideCanvas
          slide={slide}
          context={{ title: payload.title }}
          className="h-full w-full"
        />
      </div>
    );
  }

  const hasMedia = Boolean(payload.mediaPath && payload.mediaType);
  const hasText = Boolean(payload.title.trim() || payload.content.trim());
  const foreground =
    hasMedia && hasText
      ? "#ffffff"
      : readableTextColor(payload.backgroundColor);

  return (
    <div
      className="relative flex h-full w-full items-center justify-center overflow-hidden"
      style={{ backgroundColor: payload.backgroundColor }}
    >
      {hasMedia ? (
        <SlideMedia
          path={payload.mediaPath ?? ""}
          type={payload.mediaType ?? ""}
          className="absolute inset-0 h-full w-full object-contain"
        />
      ) : null}

      {hasMedia && hasText ? (
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-black/45" />
      ) : null}

      {!hasMedia ? (
        <>
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_115%,rgba(255,255,255,0.14),transparent_58%)]" />
          <div
            className="pointer-events-none absolute inset-x-0 top-0 h-px opacity-40"
            style={{
              backgroundImage: `linear-gradient(to right, transparent, ${foreground}, transparent)`,
            }}
          />
        </>
      ) : null}

      {hasText ? (
        <div className="relative mx-auto flex max-w-[86vw] flex-col items-center px-[6vw] text-center">
          {payload.title.trim() ? (
            <h1
              className="text-[clamp(2.5rem,6.5vw,7rem)] font-bold leading-[1.06] tracking-[-0.035em] [text-wrap:balance]"
              style={{ color: foreground }}
            >
              {payload.title}
            </h1>
          ) : null}

          {payload.content.trim() ? (
            <p
              className="mt-[clamp(1rem,3vh,2.8rem)] whitespace-pre-wrap text-[clamp(1.2rem,3vw,3.8rem)] font-medium leading-[1.35] [text-wrap:balance]"
              style={{ color: foreground, opacity: 0.92 }}
            >
              {payload.content}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function SongProjection({
  payload,
}: {
  payload: Extract<ProjectorPayload, { type: "SONG" }>;
}) {
  return (
    <>
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_118%,rgba(77,153,255,0.18),transparent_60%)]" />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-sky-400/45 to-transparent" />

      <div className="relative mx-auto flex max-w-[84vw] flex-col items-center px-[5vw] text-center">
        <h1 className="text-[clamp(1.8rem,4.2vw,4.8rem)] font-bold leading-[1.08] tracking-[-0.03em] text-white [text-wrap:balance]">
          {payload.title || "Untitled song"}
        </h1>

        {payload.author?.trim() ? (
          <div className="mt-[clamp(0.4rem,1.2vh,1rem)] text-[clamp(0.6rem,1vw,1rem)] font-semibold uppercase tracking-[0.32em] text-sky-300/70">
            {payload.author}
          </div>
        ) : null}

        <p className="mt-[clamp(1rem,3vh,2.5rem)] max-h-[68vh] whitespace-pre-wrap text-[clamp(1.05rem,2.1vw,2.7rem)] font-medium leading-[1.52] tracking-[-0.01em] text-white/95">
          {payload.lyrics}
        </p>
      </div>
    </>
  );
}

function TimerProjection({
  payload,
}: {
  payload: Extract<ProjectorPayload, { type: "TIMER" }>;
}) {
  const remaining = useTimerRemaining(payload);
  const expired = remaining <= 0;
  const playedRef = useRef(false);
  const runKey = `${payload.endsAt ?? "paused"}-${payload.durationSeconds}`;
  const runKeyRef = useRef(runKey);

  useEffect(() => {
    if (runKeyRef.current === runKey) return;
    runKeyRef.current = runKey;
    playedRef.current = false;
  }, [runKey]);

  useEffect(() => {
    if (!expired || !payload.running || playedRef.current) return;
    playedRef.current = true;
    if (!payload.chime) return;

    try {
      const Ctor =
        window.AudioContext ??
        (
          window as unknown as {
            webkitAudioContext?: typeof AudioContext;
          }
        ).webkitAudioContext;
      if (!Ctor) return;

      const context = new Ctor();
      void context.resume();
      const now = context.currentTime;
      [880, 1174.66, 1567.98].forEach((frequency, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const start = now + index * 0.18;

        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.24, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.55);

        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(start);
        oscillator.stop(start + 0.6);
      });
    } catch {
      // Projector audio can be blocked; the studio chime still plays.
    }
  }, [expired, payload.chime, payload.running]);

  const progress =
    payload.durationSeconds > 0
      ? Math.max(
          0,
          Math.min(
            100,
            ((payload.durationSeconds - remaining) /
              payload.durationSeconds) *
              100,
          ),
        )
      : 100;

  return (
    <>
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_50%,rgba(77,153,255,0.16),transparent_65%)]" />

      <div className="relative mx-auto flex max-w-[86vw] flex-col items-center px-[5vw] text-center">
        <div className="text-[clamp(0.75rem,1.5vw,1.35rem)] font-bold uppercase tracking-[0.42em] text-white/55">
          Service timer
        </div>

        <div
          className={`mt-[clamp(1rem,3vh,2.5rem)] font-mono text-[clamp(5rem,15vw,13rem)] font-bold leading-none tracking-[-0.06em] tabular-nums ${
            expired
              ? "text-red-400 drop-shadow-[0_0_50px_rgba(248,113,113,0.4)]"
              : "text-white"
          }`}
        >
          {formatClock(remaining)}
        </div>

        <div className="mt-[clamp(1rem,2.8vh,2.2rem)] h-1 w-[min(46vw,560px)] overflow-hidden rounded-full bg-white/10">
          <div
            className={`h-full rounded-full transition-[width] duration-300 ${
              expired ? "bg-red-400" : "bg-sky-300"
            }`}
            style={{ width: `${progress}%` }}
          />
        </div>

        <div className="mt-3 text-[clamp(0.7rem,1.2vw,1rem)] font-semibold uppercase tracking-[0.3em] text-white/45">
          {expired
            ? "Time is up"
            : payload.running
              ? "Counting down"
              : "Paused"}
        </div>
      </div>
    </>
  );
}

export function ProjectorView() {
  const [state, setState] = useState<ProjectorState | null>(() =>
    readProjectorState(),
  );
  const [background, setBackground] = useState<ProjectorBackground>(
    () => readProjectorBackground() ?? DEFAULT_BACKGROUND,
  );

  useEffect(() => {
    document.documentElement.classList.add("dark");
    document.body.style.background = "#000000";

    const unsubscribe = subscribeToProjector(setState);
    const unsubscribeBackground =
      subscribeToProjectorBackground(setBackground);

    // The projector is hidden at launch and shown only on Present. When the
    // OS brings it back on screen, re-read the last state and tell the studio
    // to re-send the current slide.
    const sync = () => {
      setState(readProjectorState());
      setBackground(readProjectorBackground() ?? DEFAULT_BACKGROUND);
      notifyProjectorReady();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") sync();
    };

    window.addEventListener("pageshow", sync);
    document.addEventListener("visibilitychange", onVisibility);

    // Catch the case where the webview was ready before Present was pressed.
    sync();

    return () => {
      unsubscribe();
      unsubscribeBackground();
      window.removeEventListener("pageshow", sync);
      document.removeEventListener("visibilitychange", onVisibility);
      document.body.style.background = "";
    };
  }, []);

  const payload = state?.kind === "content" ? state.payload : null;

  return (
    <div className="relative flex h-screen w-screen select-none items-center justify-center overflow-hidden bg-black text-white">
      {state?.kind === "content" ? (
        <>
          <GradientBackground background={background} />
          <div className="pointer-events-none absolute inset-0 bg-black/25" />
        </>
      ) : null}

      {payload?.type === "VERSE" ? (
        <VerseProjection payload={payload} />
      ) : null}
      {payload?.type === "SLIDE" ? (
        <SlideProjection payload={payload} />
      ) : null}
      {payload?.type === "SONG" ? (
        <SongProjection payload={payload} />
      ) : null}
      {payload?.type === "TIMER" ? (
        <TimerProjection payload={payload} />
      ) : null}
      {payload ? (
        <ProjectorFooter
          color={
            payload.type === "SLIDE"
              ? readableTextColor(payload.backgroundColor)
              : undefined
          }
        />
      ) : null}
    </div>
  );
}

export default ProjectorView;
