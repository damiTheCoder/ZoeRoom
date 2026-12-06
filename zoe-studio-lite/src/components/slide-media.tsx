import type { SlideMediaType } from "@/data/media";
import { mediaUrl } from "@/lib/projector";

type SlideMediaProps = {
  path: string;
  type: SlideMediaType;
  className?: string;
  autoPlay?: boolean;
};

/**
 * Renders an imported slide image or looping video. Tauri's asset protocol
 * streams the file directly to the WebView instead of base64-encoding it.
 */
export function SlideMedia({
  path,
  type,
  className,
  autoPlay = true,
}: SlideMediaProps) {
  if (!path || !type) return null;

  const src = mediaUrl(path);
  if (!src) return null;

  if (type === "video") {
    return (
      <video
        src={src}
        autoPlay={autoPlay}
        muted
        loop
        playsInline
        preload="metadata"
        className={className}
      />
    );
  }

  return <img src={src} alt="" className={className} draggable={false} />;
}
