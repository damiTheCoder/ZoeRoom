import { useEffect, useMemo, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { TopNav, type StudioTab } from "@/components/top-nav";
import { LiveTranscriptPanel } from "@/components/panels/live-transcript-panel";
import { RecentDetectionsPanel } from "@/components/panels/recent-detections-panel";
import { LiveDisplayPanel } from "@/components/panels/live-display-panel";
import { MainOutputPanel } from "@/components/panels/main-output-panel";
import { ScriptureBrowserPanel } from "@/components/panels/scripture-browser-panel";
import { PreviewPanel } from "@/components/panels/preview-panel";
import { VersionManager } from "@/components/version-manager";
import {
  SEED_TRANSLATION,
  chapterLabel,
  formatReference,
  parseReference,
  type Detection,
  type TranscriptHighlight,
  type Translation,
  type Verse,
} from "@/data/bible";
import { useAutoQueue } from "@/hooks/useAutoQueue";
import { useBible } from "@/hooks/use-bible";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { useVersions } from "@/hooks/use-versions";
import {
  useZoeSocket,
  type ZoeDetectionCancelledMessage,
  type ZoeDetectionCorrectionMessage,
  type ZoeDetectionMessage,
  type ZoeDetectionPendingMessage,
} from "@/hooks/useZoeSocket";
import {
  blackProjector,
  clearProjector,
  listenForProjectorReady,
  presentOnProjector,
} from "@/lib/projector";

const projectorPayload = (verse: Verse, translation: Translation) => ({
  reference: formatReference(verse),
  text: verse.text,
  translation,
});

const LOADING_VERSE: Verse = {
  id: "loading-genesis-1-1",
  book: "Genesis",
  chapter: 1,
  verse: 1,
  text: "Loading scripture…",
};

// DeepSeek settings live in the browser so they survive restarts. The key is
// only forwarded to the local engine over the WebSocket; it is never written
// to disk by the engine.
const DEEPSEEK_STORAGE_KEY = "zoe.deepseek.settings";

type DeepseekSettings = {
  enabled: boolean;
  apiKey: string;
};

function loadDeepseekSettings(): DeepseekSettings {
  const fallback: DeepseekSettings = { enabled: true, apiKey: "" };
  if (typeof window === "undefined") return fallback;

  try {
    const raw = window.localStorage.getItem(DEEPSEEK_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<DeepseekSettings>;
    return {
      enabled: parsed.enabled !== false,
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
    };
  } catch {
    return fallback;
  }
}

function App() {
  const [activeTab, setActiveTab] = useState<StudioTab>("Scriptures");
  const [live, setLive] = useState(true);
  const [blackout, setBlackout] = useState(false);

  const versions = useVersions();
  const [selectedTranslationId, setSelectedTranslationId] = useState(
    SEED_TRANSLATION,
  );
  const selectedTranslation =
    versions.installed.find((item) => item.id === selectedTranslationId) ??
    versions.installed[0] ??
    null;
  const translation = selectedTranslation?.shortName || selectedTranslationId;

  const {
    verses: chapterVerses,
    status,
    source,
    loadChapter,
    loadChapterForTranslation,
    findVerseForTranslation,
    search: searchBible,
  } = useBible("Genesis", 1, selectedTranslationId);

  const [activeVerse, setActiveVerse] = useState<Verse | null>(null);
  const [selectedVerse, setSelectedVerse] = useState<Verse>(LOADING_VERSE);
  const [history, setHistory] = useState<Verse[]>([]);
  const [queue, setQueue] = useState<Verse[]>([]);
  const [detections, setDetections] = useState<Detection[]>([]);
  const [deepseek, setDeepseek] = useState<DeepseekSettings>(loadDeepseekSettings);
  const [deepseekClearKey, setDeepseekClearKey] = useState(false);
  const [highlights, setHighlights] = useState<TranscriptHighlight[]>([]);

  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<Verse[] | null>(null);
  const [searchStatus, setSearchStatus] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [listTitle, setListTitle] = useState("Genesis 1");
  const [currentChapter, setCurrentChapter] = useState({
    book: "Genesis",
    chapter: 1,
  });

  // Shared with the scripture browser so Cmd/Ctrl+K can focus the search.
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [keywordSearch, setKeywordSearch] = useState(true);
  const [aiSearch, setAiSearch] = useState(false);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        DEEPSEEK_STORAGE_KEY,
        JSON.stringify(deepseek),
      );
    } catch {
      // Storage can be unavailable (private mode); settings still work for
      // this session because the engine receives them over the socket.
    }
  }, [deepseek]);

  // On first launch, seed the key from the machine's provisioned secret so the
  // Settings field and the engine both have it without retyping. A key the
  // user already saved in localStorage wins.
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    void invoke<string | null>("read_deepseek_key")
      .then((key) => {
        if (cancelled || !key) return;
        setDeepseek((current) =>
          current.apiKey ? current : { ...current, apiKey: key },
        );
      })
      .catch(() => {
        // No provisioned key; the user can paste one in Settings.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Transcript highlights expire after six seconds (the CSS also fades them
  // out during the last quarter of that window).
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      setHighlights((current) => {
        const next = current.filter((item) => item.expiresAt > now);
        return next.length === current.length ? current : next;
      });
    }, 500);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (versions.installed.length === 0) return;
    if (
      versions.installed.some((item) => item.id === selectedTranslationId)
    ) {
      return;
    }

    const preferred =
      versions.installed.find((item) => item.shortName === "KJV") ??
      versions.installed[0];
    setSelectedTranslationId(preferred.id);
    void loadChapterForTranslation(
      preferred.id,
      currentChapter.book,
      currentChapter.chapter,
    ).then((rows) => {
      const next =
        rows.find((verse) => verse.verse === selectedVerse.verse) ?? rows[0];
      if (next) setSelectedVerse(next);
    });
  }, [
    currentChapter,
    loadChapterForTranslation,
    selectedTranslationId,
    selectedVerse.verse,
    versions.installed,
  ]);

  useEffect(() => {
    if (chapterVerses.length === 0) return;
    if (chapterVerses.some((verse) => verse.id === selectedVerse.id)) return;
    setSelectedVerse(chapterVerses[0]);
  }, [chapterVerses, selectedVerse.id]);

  // Phase 6 auto-queue ----------------------------------------------------
  // High-confidence detections sit behind a short timer so a spoken correction
  // replaces the verse before anything reaches the projector.

  const queueRef = useRef<Verse[]>([]);
  const presentVerseRef = useRef<(verse: Verse) => void>(() => {});
  const autoVerseIdRef = useRef<string | null>(null);
  const detectionSequenceRef = useRef(0);

  const autoQueue = useAutoQueue({
    onFire: (verseId) => {
      const verse = queueRef.current.find((item) => item.id === verseId);
      if (!verse) return;
      if (import.meta.env.DEV) {
        console.info("[zoe] auto-present", formatReference(verse));
      }
      presentVerseRef.current(verse);
    },
  });

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  const enqueueAutoVerse = (verse: Verse) => {
    const previousAutoId = autoVerseIdRef.current;
    autoVerseIdRef.current = verse.id;

    // Drop the superseded automatic verse so a correction never lingers in
    // the queue, then put the newest detection at the head of the line.
    setQueue((current) => [
      verse,
      ...current.filter(
        (item) => item.id !== verse.id && item.id !== previousAutoId,
      ),
    ]);

    if (import.meta.env.DEV) {
      console.info("[zoe] auto-queue", formatReference(verse));
    }

    autoQueue.arm(verse.id);
  };

  const pushHighlight = (text: string, kind: "direct" | "paraphrase") => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const now = Date.now();
    setHighlights((current) => {
      const next = current.filter(
        (item) =>
          item.text.toLowerCase() !== trimmed.toLowerCase() ||
          item.kind !== kind,
      );
      return [
        ...next,
        {
          id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
          text: trimmed,
          kind,
          expiresAt: now + 6000,
        },
      ].slice(-8);
    });
  };

  const registerDetection = (
    verse: Verse,
    rawConfidence: number,
    isLatest: boolean,
    source?: string,
    kind?: string,
    matchedText?: string,
    loading = false,
  ) => {
    const confidence = Math.round(
      Math.max(0, Math.min(1, rawConfidence)) * 100,
    );

    const detection: Detection = {
      ...verse,
      confidence,
      detectedAt: "now",
      source:
        source === "deepseek" ||
        source === "paraphrase" ||
        source === "streaming"
          ? source
          : "sensevoice",
      kind: kind || "direct",
      matchedText,
      reference: formatReference(verse),
      loading,
    };

    setDetections((current) =>
      [detection, ...current.filter((item) => item.id !== verse.id)].slice(
        0,
        8,
      ),
    );

    if (import.meta.env.DEV) {
      console.info(
        "[zoe] detection",
        formatReference(verse),
        `${confidence}%`,
        detection.source,
        isLatest ? "latest" : "stale",
      );
    }

    // Only confident, still-current detections are auto-queued. Older
    // detections that resolve late still show in Recent Detections.
    if (rawConfidence <= 0.85) return;
    if (!isLatest) return;

    enqueueAutoVerse(verse);
  };

  const updateDetectionVerse = (id: string, verse: Verse) => {
    setDetections((current) =>
      current.map((item) =>
        item.id === id ? { ...item, ...verse, id, loading: false } : item,
      ),
    );
  };

  const markDetectionUnavailable = (id: string, message: string) => {
    setDetections((current) =>
      current.map((item) =>
        item.id === id ? { ...item, text: message, loading: false } : item,
      ),
    );
  };

  const updateQueueVerse = (id: string, verse: Verse) => {
    setQueue((current) =>
      current.map((item) =>
        item.id === id ? { ...verse, id, loading: false } : item,
      ),
    );
  };

  const removeQueueItem = (id: string) => {
    setQueue((current) => current.filter((item) => item.id !== id));
  };

  const handleDetection = (message: ZoeDetectionMessage) => {
    const reference = message.reference?.trim();
    if (!reference) return;

    // Remove the DeepSeek "Checking..." placeholder for this transcript.
    if (message.raw) {
      setDetections((current) =>
        current.filter(
          (item) => !(item.pending && item.raw === message.raw),
        ),
      );
    }

    // The engine can report a range ("John 3:16-17"); resolve its first verse.
    const single = reference.replace(/(\d+)\s*[-–]\s*\d+/, "$1");
    const parsed = parseReference(single);
    if (!parsed || parsed.verse == null) return;

    const rawConfidence =
      typeof message.confidence === "number" ? message.confidence : 0;

    if (message.passed !== false) {
      const highlightKind =
        message.kind === "paraphrase" ? "paraphrase" : "direct";
      pushHighlight(message.matched_text ?? reference, highlightKind);
    }

    // Only confident detections compete for the auto-queue slot, so a noisy
    // low-confidence hit cannot invalidate a good one that is still loading.
    const queueCandidate = rawConfidence > 0.85;
    const sequence = queueCandidate
      ? ++detectionSequenceRef.current
      : detectionSequenceRef.current;
    const isLatest =
      queueCandidate && sequence === detectionSequenceRef.current;

    // Optimistic card + queue: paint the reference immediately, then fill in
    // the verse text when SQLite resolves. The pending id stays stable so the
    // card, queue entry, and auto-queue timer all keep the same identity.
    const pendingId = `det-${parsed.book}-${parsed.chapter}-${parsed.verse}`;
    const pendingVerse: Verse = {
      id: pendingId,
      book: parsed.book,
      chapter: parsed.chapter,
      verse: parsed.verse,
      text: "Loading verse…",
      loading: true,
    };

    registerDetection(
      pendingVerse,
      rawConfidence,
      isLatest,
      message.source,
      message.kind,
      message.matched_text,
      true,
    );

    void findVerseForTranslation(
      selectedTranslationId,
      parsed.book,
      parsed.chapter,
      parsed.verse,
    )
      .then((verse) => {
        if (!verse) {
          markDetectionUnavailable(
            pendingId,
            "Verse not found in this translation",
          );
          removeQueueItem(pendingId);
          return;
        }
        updateDetectionVerse(pendingId, verse);
        updateQueueVerse(pendingId, verse);
      })
      .catch(() => {
        markDetectionUnavailable(
          pendingId,
          "Could not load the verse text",
        );
        removeQueueItem(pendingId);
      });
  };

  const handleDetectionCorrection = (
    message: ZoeDetectionCorrectionMessage,
  ) => {
    const previous = message.previous?.trim();
    if (previous) {
      const previousKey = previous.toLowerCase();
      setDetections((current) =>
        current.filter(
          (item) =>
            (item.reference ?? "").trim().toLowerCase() !== previousKey,
        ),
      );
      setQueue((current) =>
        current.filter(
          (item) =>
            formatReference(item).trim().toLowerCase() !== previousKey,
        ),
      );
      // Stop the old countdown; the corrected detection re-arms it.
      autoQueue.cancel();
    }

    const reference = message.reference?.trim();
    if (!reference) return;
    handleDetection({
      type: "DETECTION",
      reference,
      confidence: message.confidence,
      passed: message.passed,
      kind: message.kind,
      source: message.source,
      matched_text: message.matched_text,
      raw: message.raw,
    });
  };

  const handleDetectionPending = (
    message: ZoeDetectionPendingMessage,
  ) => {    const raw = message.raw?.trim();
    if (!raw) return;
    const id = `checking-${raw.toLowerCase()}`;
    const pending: Detection = {
      id,
      book: "",
      chapter: 0,
      verse: 0,
      text: "",
      confidence: 0,
      detectedAt: "now",
      source: "deepseek",
      kind: "checking",
      pending: true,
      raw,
    };
    setDetections((current) =>
      [pending, ...current.filter((item) => item.id !== id)].slice(0, 8),
    );
  };

  const handleDetectionCancelled = (
    message: ZoeDetectionCancelledMessage,
  ) => {
    const raw = message.raw?.trim();
    if (!raw) return;
    setDetections((current) =>
      current.filter((item) => !(item.pending && item.raw === raw)),
    );
  };

  const {
    chunks: transcriptChunks,
    listening,
    connected: engineConnected,
    deepseekStatus,
    sendCommand,
  } = useZoeSocket({
    onDetection: handleDetection,
    onDetectionPending: handleDetectionPending,
    onDetectionCancelled: handleDetectionCancelled,
    onDetectionCorrection: handleDetectionCorrection,
    deepseekApiKey: deepseek.apiKey,
    deepseekEnabled: deepseek.enabled,
    deepseekClearKey,
    translationId: selectedTranslationId,
  });

  const handleToggleTranscribing = () => {
    sendCommand(listening ? "STOP_LISTENING" : "START_LISTENING");
  };

  // The projector may mount or wake up after Present was pressed. Keep the
  // latest slide in a ref so a ready signal can always restore the output.
  const projectorStateRef = useRef({
    activeVerse,
    live,
    blackout,
    translation,
  });
  const lastProjectorReadyRef = useRef(0);

  useEffect(() => {
    projectorStateRef.current = { activeVerse, live, blackout, translation };
  }, [activeVerse, live, blackout, translation]);

  useEffect(
    () =>
      listenForProjectorReady(() => {
        const now = Date.now();
        if (now - lastProjectorReadyRef.current < 700) return;
        lastProjectorReadyRef.current = now;

        const current = projectorStateRef.current;
        if (current.blackout || !current.live) {
          void blackProjector();
          return;
        }

        if (current.activeVerse) {
          void presentOnProjector(
            projectorPayload(current.activeVerse, current.translation),
          );
        }
      }),
    [],
  );

  const filteredVerses = useMemo(() => {
    if (searchResults) return searchResults;

    const query = search.trim().toLowerCase();
    if (!query) return chapterVerses;

    // A reference query is resolved by Enter, so keep the chapter visible
    // instead of filtering it down to zero rows while the user types.
    if (parseReference(query)) return chapterVerses;

    return chapterVerses.filter((verse) => {
      const reference =
        `${verse.book} ${verse.chapter}:${verse.verse}`.toLowerCase();
      return (
        reference.includes(query) ||
        verse.text.toLowerCase().includes(query) ||
        `${verse.chapter}:${verse.verse}`.includes(query)
      );
    });
  }, [chapterVerses, search, searchResults]);

  const navigationVerses =
    filteredVerses.length > 0 ? filteredVerses : chapterVerses;

  useEffect(() => {
    if (status === "error" && source === "local") {
      setSearchStatus(
        "SQLite could not be opened — showing the bundled local KJV dataset instead.",
      );
    }
  }, [source, status]);

  const presentVerse = (verse: Verse) => {
    // Any explicit present takes over from a pending auto-fire.
    autoQueue.cancel();
    autoVerseIdRef.current = null;

    void presentOnProjector(projectorPayload(verse, translation));

    setActiveVerse(verse);
    setSelectedVerse(verse);
    setLive(true);
    setBlackout(false);

    setHistory((current) => {
      if (!activeVerse || activeVerse.id === verse.id) return current;
      return [
        activeVerse,
        ...current.filter((item) => item.id !== activeVerse.id),
      ].slice(0, 4);
    });

    setQueue((current) => current.filter((item) => item.id !== verse.id));
  };

  // Keep the auto-fire callback pointing at the latest present function.
  useEffect(() => {
    presentVerseRef.current = presentVerse;
  });

  const addToQueue = (verse: Verse) => {
    setSelectedVerse(verse);
    autoVerseIdRef.current = null;
    setQueue((current) => [
      verse,
      ...current.filter((item) => item.id !== verse.id),
    ]);
    autoQueue.arm(verse.id);
  };

  const removeFromQueue = (verse: Verse) => {
    if (autoQueue.countdown?.verseId === verse.id) {
      autoQueue.cancel();
    }
    if (autoVerseIdRef.current === verse.id) {
      autoVerseIdRef.current = null;
    }
    setQueue((current) => current.filter((item) => item.id !== verse.id));
  };

  const clearQueue = () => {
    autoQueue.cancel();
    autoVerseIdRef.current = null;
    setQueue([]);
  };

  const handleToggleLive = () => {
    const next = !live;
    setLive(next);

    if (!next) {
      void blackProjector();
      return;
    }

    if (activeVerse && !blackout) {
      void presentOnProjector(projectorPayload(activeVerse, translation));
    } else if (!activeVerse) {
      void clearProjector();
    }
  };

  const handleToggleBlackout = () => {
    if (blackout) {
      setBlackout(false);
      if (activeVerse && live) {
        void presentOnProjector(projectorPayload(activeVerse, translation));
      } else if (!activeVerse) {
        void clearProjector();
      }
      return;
    }

    setBlackout(true);
    void blackProjector();
  };

  const clearOutput = () => {
    void clearProjector();
    setActiveVerse(null);
    setBlackout(false);
    setLive(true);
  };

  const selectVerse = (verse: Verse) => {
    setSelectedVerse(verse);
  };

  const selectHistory = (verse: Verse) => {
    presentVerse(verse);
  };

  const moveSelection = (direction: -1 | 1) => {
    if (navigationVerses.length === 0) return;

    const currentIndex = navigationVerses.findIndex(
      (verse) => verse.id === selectedVerse.id,
    );
    const nextIndex =
      currentIndex === -1
        ? 0
        : (currentIndex + direction + navigationVerses.length) %
          navigationVerses.length;

    setSelectedVerse(navigationVerses[nextIndex]);
  };

  const handleSearchChange = (value: string) => {
    setSearch(value);
    if (searchResults) setSearchResults(null);
    if (!value.trim()) {
      setSearchStatus(null);
    }
  };

  const handleTranslationChange = async (translationId: string) => {
    if (translationId === selectedTranslationId) return;
    if (!versions.installed.some((item) => item.id === translationId)) return;

    setSelectedTranslationId(translationId);
    setSearchResults(null);
    setSearching(false);

    const label =
      versions.installed.find((item) => item.id === translationId)
        ?.shortName ?? translationId;
    const chapter = chapterLabel(
      currentChapter.book,
      currentChapter.chapter,
    );
    setSearchStatus(`Switched to ${label} — reloading ${chapter}.`);

    try {
      const rows = await loadChapterForTranslation(
        translationId,
        currentChapter.book,
        currentChapter.chapter,
      );
      setListTitle(chapter);
      const next =
        rows.find((verse) => verse.verse === selectedVerse.verse) ?? rows[0];
      if (next) setSelectedVerse(next);
    } catch (error) {
      setSearchStatus(
        `Could not load ${label}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };

  const handleSearchSubmit = async () => {
    const query = search.trim();

    if (!query) {
      setSearchResults(null);
      setSearchStatus(null);
      setListTitle("Genesis 1");
      setCurrentChapter({ book: "Genesis", chapter: 1 });
      await loadChapter("Genesis", 1);
      return;
    }

    setSearching(true);
    setSearchStatus(null);

    try {
      const outcome = await searchBible(query);

      if (outcome.verses.length === 0) {
        setSearchResults(null);
        setSearchStatus(
          `No scripture found for “${query}”. Try John 3:16 or Psalm 23.`,
        );
        return;
      }

      if (outcome.kind === "verse") {
        const verse = outcome.verses[0];
        setSearchResults(null);
        setListTitle(chapterLabel(verse.book, verse.chapter));
        setSelectedVerse(verse);

        if (
          currentChapter.book !== verse.book ||
          currentChapter.chapter !== verse.chapter
        ) {
          setCurrentChapter({ book: verse.book, chapter: verse.chapter });
          await loadChapter(verse.book, verse.chapter);
        }

        setSearchStatus(
          `Found ${formatReference(verse)} — preview updated. Press Present to send it live.`,
        );
        return;
      }

      if (outcome.kind === "chapter" && outcome.reference) {
        const label = chapterLabel(
          outcome.reference.book,
          outcome.reference.chapter,
        );
        setSearchResults(null);
        setListTitle(label);
        setCurrentChapter({
          book: outcome.reference.book,
          chapter: outcome.reference.chapter,
        });
        setSelectedVerse(outcome.verses[0]);
        setSearchStatus(
          `Loaded ${label} · ${outcome.verses.length} verses from ${
            source === "sqlite" ? "SQLite" : "local data"
          }.`,
        );
        return;
      }

      setSearchResults(outcome.verses);
      setListTitle(`Search · “${query}”`);
      setSelectedVerse(outcome.verses[0]);
      setSearchStatus(
        `${outcome.verses.length} matches for “${query}” from ${
          source === "sqlite" ? "SQLite" : "local data"
        }.`,
      );
    } finally {
      setSearching(false);
    }
  };

  // Keyboard shortcuts -----------------------------------------------------

  // Space fires the pending auto-queue verse immediately, otherwise the next
  // queued verse, newest detection, or highlighted verse.
  const presentFromShortcut = () => {
    const pending = autoQueue.countdown;
    if (pending) {
      const verse = queue.find((item) => item.id === pending.verseId);
      autoQueue.cancel();
      if (verse) {
        presentVerse(verse);
        return;
      }
    }

    if (queue.length > 0) {
      presentVerse(queue[0]);
      return;
    }
    if (detections.length > 0) {
      presentVerse(detections[0]);
      return;
    }
    if (selectedVerse.id !== LOADING_VERSE.id) {
      presentVerse(selectedVerse);
    }
  };

  // Escape cancels a pending auto-fire without touching what is already live;
  // with nothing pending it clears the queue and output as before.
  const clearFromShortcut = () => {
    if (autoQueue.countdown) {
      autoQueue.cancel();
      autoVerseIdRef.current = null;
      setQueue([]);
      return;
    }

    clearQueue();
    clearOutput();
  };

  // Enter confirms the highlighted verse into the preview pane.
  const previewFromShortcut = () => {
    if (selectedVerse.id === LOADING_VERSE.id) return;
    selectVerse(selectedVerse);
  };

  useKeyboardShortcuts({
    onPresent: presentFromShortcut,
    onClear: clearFromShortcut,
    onFocusSearch: () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    },
    onNavigate: moveSelection,
    onPreview: previewFromShortcut,
  });

  return (
    <div className="relative flex h-screen min-h-[680px] flex-col overflow-hidden bg-[#0a0a0b] text-zinc-100">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_-10%,rgba(77,153,255,0.06),transparent_52%)]" />

      <TopNav
        activeTab={activeTab}
        onTabChange={setActiveTab}
        live={live}
        onToggleLive={handleToggleLive}
        blackout={blackout}
        onToggleBlackout={handleToggleBlackout}
        onClear={clearOutput}
        installedTranslationCount={versions.installed.length}
        deepseekEnabled={deepseek.enabled}
        deepseekApiKey={deepseek.apiKey}
        deepseekKeyReady={
          deepseekStatus?.hasKey ?? deepseek.apiKey.trim().length > 0
        }
        onDeepseekEnabledChange={(enabled) =>
          setDeepseek((current) => ({ ...current, enabled }))
        }
        onDeepseekApiKeyChange={(apiKey) => {
          const clearing =
            deepseek.apiKey.length > 0 && apiKey.length === 0;
          setDeepseekClearKey(clearing);
          setDeepseek((current) => ({ ...current, apiKey }));
        }}
        versionsPanel={
          <VersionManager
            installed={versions.installed}
            selectedId={selectedTranslationId}
            loading={versions.loading}
            error={versions.error}
            onRefresh={() => {
              void versions.refreshInstalled();
            }}
            onSelect={(id) => {
              void handleTranslationChange(id);
            }}
          />
        }
      />

      <main className="relative flex min-h-0 flex-1 flex-col overflow-y-auto p-3">
        <div className="studio-grid">
          <LiveTranscriptPanel
            className="pane-transcript"
            chunks={transcriptChunks}
            highlights={highlights}
            transcribing={listening}
            connected={engineConnected}
            onToggleTranscribing={handleToggleTranscribing}
          />

          <RecentDetectionsPanel
            className="pane-detections"
            detections={detections}
            onAddToQueue={addToQueue}
            onPresent={presentVerse}
            onClearAll={() => setDetections([])}
          />

          <LiveDisplayPanel
            className="pane-live"
            activeVerse={activeVerse}
            history={history}
            translation={translation}
            live={live}
            blackout={blackout}
            onSelectHistory={selectHistory}
          />

          <MainOutputPanel
            className="pane-output"
            activeVerse={activeVerse}
            queue={queue}
            translation={translation}
            live={live}
            blackout={blackout}
            autoQueue={autoQueue.countdown}
            onPresentQueue={presentVerse}
            onRemoveQueue={removeFromQueue}
            onClearQueue={clearQueue}
          />

          <ScriptureBrowserPanel
            className="pane-browser"
            verses={filteredVerses}
            selectedVerse={selectedVerse}
            translation={translation}
            translationId={selectedTranslationId}
            installedTranslations={versions.installed}
            onTranslationChange={(id) => {
              void handleTranslationChange(id);
            }}
            listTitle={listTitle}
            search={search}
            onSearchChange={handleSearchChange}
            onSearchSubmit={() => void handleSearchSubmit()}
            searchInputRef={searchInputRef}
            searchStatus={searchStatus}
            searching={searching}
            source={source}
            keywordSearch={keywordSearch}
            aiSearch={aiSearch}
            onToggleKeyword={() => setKeywordSearch((value) => !value)}
            onToggleAi={() => setAiSearch((value) => !value)}
            onPrevious={() => moveSelection(-1)}
            onNext={() => moveSelection(1)}
            onSelectVerse={selectVerse}
            onPresentVerse={presentVerse}
          />

          <PreviewPanel
            className="pane-preview"
            verse={selectedVerse}
            activeVerse={activeVerse}
            translation={translation}
            onPresent={presentVerse}
          />
        </div>
      </main>
    </div>
  );
}

export default App;
