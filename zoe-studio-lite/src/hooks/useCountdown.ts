import { useCallback, useEffect, useRef, useState } from "react";

const MAX_DURATION_SECONDS = 99 * 60 * 60 + 59 * 60 + 59;

const clampDuration = (seconds: number) =>
  Number.isFinite(seconds)
    ? Math.max(0, Math.min(MAX_DURATION_SECONDS, Math.floor(seconds)))
    : 0;

export type CountdownState = {
  durationSeconds: number;
  remainingSeconds: number;
  running: boolean;
  finished: boolean;
  /** Epoch milliseconds when the current run ends, while running. */
  endsAt: number | null;
  chimeEnabled: boolean;
  /** Increments on operator actions so the projector can be re-synced. */
  revision: number;
};

export type CountdownControls = {
  setDuration: (seconds: number) => void;
  start: () => void;
  pause: () => void;
  toggle: () => void;
  reset: () => void;
  setChimeEnabled: (enabled: boolean) => void;
};

export type Countdown = CountdownState & CountdownControls;

/**
 * A wall-clock countdown. The remaining value is derived from an end
 * timestamp, so it stays accurate even when the window is backgrounded.
 */
export function useCountdown(
  initialSeconds = 5 * 60,
  onFinish?: () => void,
): Countdown {
  const initial = clampDuration(initialSeconds);

  const [durationSeconds, setDurationSeconds] = useState(initial);
  const [remainingSeconds, setRemainingSeconds] = useState(initial);
  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState(false);
  const [endsAt, setEndsAt] = useState<number | null>(null);
  const [chimeEnabled, setChimeEnabledState] = useState(true);
  const [revision, setRevision] = useState(0);

  const remainingRef = useRef(initial);
  const durationRef = useRef(initial);
  const runningRef = useRef(false);
  const chimeRef = useRef(true);
  const endAtRef = useRef<number | null>(null);
  const onFinishRef = useRef(onFinish);
  const audioRef = useRef<AudioContext | null>(null);

  useEffect(() => {
    runningRef.current = running;
  }, [running]);

  useEffect(() => {
    durationRef.current = durationSeconds;
  }, [durationSeconds]);

  useEffect(() => {
    chimeRef.current = chimeEnabled;
  }, [chimeEnabled]);

  useEffect(() => {
    onFinishRef.current = onFinish;
  }, [onFinish]);

  const bumpRevision = useCallback(() => {
    setRevision((value) => value + 1);
  }, []);

  const ensureAudio = useCallback(() => {
    try {
      if (!audioRef.current) {
        const Ctor =
          window.AudioContext ??
          (
            window as unknown as {
              webkitAudioContext?: typeof AudioContext;
            }
          ).webkitAudioContext;
        if (Ctor) audioRef.current = new Ctor();
      }
      void audioRef.current?.resume();
    } catch {
      // Audio is optional; a blocked context simply stays silent.
    }
  }, []);

  const playChime = useCallback(() => {
    const context = audioRef.current;
    if (!context) return;

    try {
      const now = context.currentTime;
      [880, 1174.66, 1567.98].forEach((frequency, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const start = now + index * 0.18;

        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.22, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.55);

        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(start);
        oscillator.stop(start + 0.6);
      });
    } catch {
      // Ignore audio failures so the countdown UI keeps working.
    }
  }, []);

  const setDuration = useCallback(
    (seconds: number) => {
      const next = clampDuration(seconds);
      durationRef.current = next;
      remainingRef.current = next;
      endAtRef.current = null;

      setDurationSeconds(next);
      setRemainingSeconds(next);
      setEndsAt(null);
      setRunning(false);
      setFinished(false);
      bumpRevision();
    },
    [bumpRevision],
  );

  const start = useCallback(() => {
    const next =
      remainingRef.current > 0 ? remainingRef.current : durationRef.current;
    if (next <= 0) return;

    const endAt = Date.now() + next * 1000;
    remainingRef.current = next;
    endAtRef.current = endAt;

    setRemainingSeconds(next);
    setEndsAt(endAt);
    setRunning(true);
    setFinished(false);
    bumpRevision();
    ensureAudio();
  }, [bumpRevision, ensureAudio]);

  const pause = useCallback(() => {
    const endAt = endAtRef.current;
    const next = endAt
      ? Math.max(0, Math.ceil((endAt - Date.now()) / 1000))
      : remainingRef.current;

    remainingRef.current = next;
    endAtRef.current = null;

    setRemainingSeconds(next);
    setEndsAt(null);
    setRunning(false);
    bumpRevision();
  }, [bumpRevision]);

  const reset = useCallback(() => {
    remainingRef.current = durationRef.current;
    endAtRef.current = null;

    setRemainingSeconds(durationRef.current);
    setEndsAt(null);
    setRunning(false);
    setFinished(false);
    bumpRevision();
  }, [bumpRevision]);

  const toggle = useCallback(() => {
    if (runningRef.current) pause();
    else start();
  }, [pause, start]);

  const setChimeEnabled = useCallback(
    (enabled: boolean) => {
      chimeRef.current = enabled;
      setChimeEnabledState(enabled);
      bumpRevision();
    },
    [bumpRevision],
  );

  useEffect(() => {
    if (!running) return;

    const tick = () => {
      const endAt = endAtRef.current;
      if (!endAt) return;

      const next = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
      if (next !== remainingRef.current) {
        remainingRef.current = next;
        setRemainingSeconds(next);
      }

      if (next <= 0) {
        endAtRef.current = null;
        setEndsAt(null);
        setRunning(false);
        setFinished(true);
        bumpRevision();
        if (chimeRef.current) playChime();
        onFinishRef.current?.();
      }
    };

    tick();
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [bumpRevision, playChime, running]);

  return {
    durationSeconds,
    remainingSeconds,
    running,
    finished,
    endsAt,
    chimeEnabled,
    revision,
    setDuration,
    start,
    pause,
    toggle,
    reset,
    setChimeEnabled,
  };
}
