import { useEffect, useRef } from "react";

export type KeyboardShortcutHandlers = {
  /** Push the current selection to the live output. */
  onPresent: () => void;
  /** Clear the queue and the live output. */
  onClear: () => void;
  /** Move focus to the scripture search field. */
  onFocusSearch: () => void;
  /** Move the highlighted verse up (-1) or down (1). */
  onNavigate: (direction: -1 | 1) => void;
  /** Send the highlighted verse to the preview pane. */
  onPreview: () => void;
};

const TEXT_ENTRY_TAGS = new Set(["input", "textarea", "select"]);

/**
 * True when the event originates from somewhere the user is typing, or from
 * an open menu/dialog that owns the keyboard. Keeping those untouched means a
 * space in the search box types a space instead of going live.
 */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;

  if (TEXT_ENTRY_TAGS.has(target.tagName.toLowerCase())) return true;
  if (target.isContentEditable) return true;

  const role = target.getAttribute("role");
  return role === "textbox" || role === "searchbox";
}

function hasOpenOverlay(): boolean {
  return (
    document.querySelector(
      '[role="dialog"][data-state="open"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"]',
    ) !== null
  );
}

/**
 * Wires the operator's global keyboard shortcuts. Handlers are read through a
 * ref so the listener is attached once and never goes stale between renders.
 */
export function useKeyboardShortcuts(handlers: KeyboardShortcutHandlers) {
  const handlersRef = useRef(handlers);

  useEffect(() => {
    handlersRef.current = handlers;
  }, [handlers]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const current = handlersRef.current;

      // Let dialogs, menus and selects keep their own keyboard behaviour.
      if (hasOpenOverlay()) return;

      // Search focus works from anywhere, including inside a text field.
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        current.onFocusSearch();
        return;
      }

      // Every other shortcut is a plain key. Leave modified chords alone.
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;

      switch (event.key) {
        case " ":
        case "Space":
        case "Spacebar":
          event.preventDefault();
          current.onPresent();
          return;
        case "Escape":
          event.preventDefault();
          current.onClear();
          return;
        case "ArrowUp":
          event.preventDefault();
          current.onNavigate(-1);
          return;
        case "ArrowDown":
          event.preventDefault();
          current.onNavigate(1);
          return;
        case "Enter":
          event.preventDefault();
          current.onPreview();
          return;
        default:
          return;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
