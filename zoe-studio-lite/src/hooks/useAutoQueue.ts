import { useCallback, useEffect, useRef, useState } from "react";

/** How long a freshly queued verse waits before it auto-presents. */
export const AUTO_QUEUE_DELAY_MS = 2000;

/** How often the countdown UI refreshes while armed. */
const TICK_MS = 100;

export type AutoQueueCountdown = {
  /** Id of the queued verse that will auto-present. */
  verseId: string;
  /** Milliseconds left before it fires. */
  remainingMs: number;
  /** The full countdown duration, for the progress bar. */
  totalMs: number;
};

type UseAutoQueueOptions = {
  delayMs?: number;
  /** Called once the countdown elapses. The verse may already be gone. */
  onFire: (verseId: string) => void;
};

export type UseAutoQueueResult = {
  countdown: AutoQueueCountdown | null;
  /** Start or restart the countdown for a queued verse. */
  arm: (verseId: string) => void;
  /** Stop the countdown without presenting anything. */
  cancel: () => void;
};

/**
 * Tracks the delayed "push to live" window for freshly queued verses. Arming a
 * new verse replaces any running countdown, so a correction from the pastor
 * (John 3:16 … wait, Romans 8:28) never flickers the wrong verse on screen.
 */
export function useAutoQueue({
  delayMs = AUTO_QUEUE_DELAY_MS,
  onFire,
}: UseAutoQueueOptions): UseAutoQueueResult {
  const [countdown, setCountdown] = useState<AutoQueueCountdown | null>(null);
  const deadlineRef = useRef(0);
  const intervalRef = useRef<number | null>(null);
  const onFireRef = useRef(onFire);

  useEffect(() => {
    onFireRef.current = onFire;
  }, [onFire]);

  const stopTicking = useCallback(() => {
    if (intervalRef.current !== null) {
      window.clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }, []);

  const cancel = useCallback(() => {
    stopTicking();
    deadlineRef.current = 0;
    setCountdown(null);
  }, [stopTicking]);

  const arm = useCallback(
    (verseId: string) => {
      stopTicking();
      deadlineRef.current = Date.now() + delayMs;
      setCountdown({ verseId, remainingMs: delayMs, totalMs: delayMs });

      intervalRef.current = window.setInterval(() => {
        const remaining = deadlineRef.current - Date.now();
        if (remaining <= 0) {
          stopTicking();
          deadlineRef.current = 0;
          setCountdown(null);
          onFireRef.current(verseId);
          return;
        }
        setCountdown({ verseId, remainingMs: remaining, totalMs: delayMs });
      }, TICK_MS);
    },
    [delayMs, stopTicking],
  );

  // Stop the interval if the app unmounts mid-countdown.
  useEffect(() => stopTicking, [stopTicking]);

  return { countdown, cancel, arm };
}
