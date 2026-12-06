/**
 * Lightweight pub/sub used by the pointer-based verse drag.
 *
 * HTML5 drag events are unreliable inside WKWebView, so the Scripture browser
 * implements dragging with pointer events. The floating preview lives in the
 * browser panel, while the Queue panel only needs to know when the pointer is
 * over a valid drop target.
 */
const VERSE_DRAG_OVER_EVENT = "zoe:verse-drag-over";

export function emitVerseDragOver(active: boolean) {
  window.dispatchEvent(
    new CustomEvent<boolean>(VERSE_DRAG_OVER_EVENT, { detail: active }),
  );
}

export function subscribeVerseDragOver(listener: (active: boolean) => void) {
  const handler = (event: Event) => {
    listener(Boolean((event as CustomEvent<boolean>).detail));
  };

  window.addEventListener(VERSE_DRAG_OVER_EVENT, handler);
  return () => window.removeEventListener(VERSE_DRAG_OVER_EVENT, handler);
}
