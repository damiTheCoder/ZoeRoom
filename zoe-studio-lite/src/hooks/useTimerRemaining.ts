import { useEffect, useState } from "react";
import type { ProjectorTimer } from "@/lib/projector";

/**
 * Drives a countdown display from a timer payload. Running timers use the
 * absolute end time so the studio and projector stay in sync.
 */
export function useTimerRemaining(timer: ProjectorTimer) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!timer.running) return;
    setNow(Date.now());
    const handle = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(handle);
  }, [timer.running, timer.endsAt, timer.remainingSeconds]);

  if (timer.running && timer.endsAt) {
    return Math.max(0, Math.ceil((timer.endsAt - now) / 1000));
  }

  return Math.max(0, timer.remainingSeconds);
}
