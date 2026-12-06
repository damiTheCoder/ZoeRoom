import { useEffect, useState } from "react";

/**
 * Read microphone amplitude with the Web Audio API while capture is active.
 *
 * The Python engine owns the authoritative microphone stream; this hook opens a
 * second short-lived capture only for the visualizer and releases it as soon as
 * listening stops. If the browser/OS denies the stream, the visualizer still
 * animates from its synthetic fallback so the console never looks frozen.
 */
export function useAudioLevel(active: boolean): number {
  const [level, setLevel] = useState(0);

  useEffect(() => {
    if (!active) {
      setLevel(0);
      return;
    }

    let cancelled = false;
    let frame = 0;
    let stream: MediaStream | null = null;
    let context: AudioContext | null = null;

    const start = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        context = new AudioContext();
        const source = context.createMediaStreamSource(stream);
        const analyser = context.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.78;
        source.connect(analyser);

        const samples = new Uint8Array(analyser.fftSize);

        const tick = () => {
          if (cancelled) return;
          analyser.getByteTimeDomainData(samples);
          let sum = 0;
          for (const sample of samples) {
            const value = (sample - 128) / 128;
            sum += value * value;
          }
          const rms = Math.sqrt(sum / samples.length);
          const next = Math.min(1, rms * 4.8);
          setLevel((previous) => previous + (next - previous) * 0.38);
          frame = requestAnimationFrame(tick);
        };

        tick();
      } catch {
        if (!cancelled) setLevel(0);
      }
    };

    void start();

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      if (context && context.state !== "closed") {
        void context.close();
      }
    };
  }, [active]);

  return level;
}
