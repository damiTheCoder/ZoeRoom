import { useEffect, useMemo, useRef, useState } from "react";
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

import { useBible } from "@/hooks/use-bible";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { useVersions } from "@/hooks/use-versions";
import {
  useZoeSocket,
  type ZoeDetectionCorrectionMessage,
  type ZoeDetectionMessage,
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
    loadChapterForTranslation,
    smartSearch,
  } = useBible("Genesis", 1, selectedTranslationId);

  const [activeVerse, setActiveVerse] = useState<Verse | null>(null);
  const [selectedVerse, setSelectedVerse] = useState<Verse>(LOADING_VERSE);
  const [history, setHistory] = useState<Verse[]>([]);
  const [queue, setQueue] = useState<Verse[]>([]);
  const [detections, setDetections] = useState<Detection[]>([]);
  const [highlights, setHighlights] = useState<TranscriptHighlight[]>([]);

  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<Verse[] | null>(null);
  const [searchStatus, setSearchStatus] = useState<string | null>(null);
  const [searchMatchKind, setSearchMatchKind] = useState<
    "direct" | "semantic" | null
  >(null);
  const [searching, setSearching] = useState(false);
  const [listTitle, setListTitle] = useState("Genesis 1");
  const [currentChapter, setCurrentChapter] = useState({
    book: "Genesis",
    chapter: 1,
  });

  // Shared with the scripture browser so Cmd/Ctrl+K can focus the search.
  const searchInputRef = useRef<HTMLInputElement>(null);
  const hadSearchRef = useRef(false);
  const searchErrorTimerRef = useRef<number | null>(null);
  const presentVerseRef = useRef<(verse: Verse) => void>(() => {});

  const [keywordSearch, setKeywordSearch] = useState(true);
  const [autoPresent, setAutoPresent] = useState(false);
  const [searchError, setSearchError] = useState(false);

  // Debounced live search: phonetic reference first, FTS5 paraphrase second.
  useEffect(() => {
    const query = search.trim();
    let cancelled = false;

    if (!query) {
      // Do not reset the browser on first mount or when the translation
      // changes; only an actual clear of a previous query returns to Genesis 1.
      if (!hadSearchRef.current) {
        return () => {
          cancelled = true;
        };
      }
      hadSearchRef.current = false;
      setSearchMatchKind(null);
      setSearchStatus(null);
      setSearchResults(null);
      setSearching(false);
      setListTitle("Genesis 1");
      setCurrentChapter({ book: "Genesis", chapter: 1 });
      void loadChapterForTranslation(
        selectedTranslationId,
        "Genesis",
        1,
      ).then((rows) => {
        if (cancelled) return;
        if (rows[0]) setSelectedVerse(rows[0]);
      });
      return () => {
        cancelled = true;
      };
    }

    hadSearchRef.current = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        setSearching(true);
        const result = await smartSearch(query);
        if (cancelled) return;
        setSearching(false);

        if (result?.kind === "missing") {
          setSearchError(true);
          setSearchMatchKind(null);
          setSearchStatus(`Verse not found · ${result.reference}`);
          if (searchErrorTimerRef.current !== null) {
            window.clearTimeout(searchErrorTimerRef.current);
          }
          searchErrorTimerRef.current = window.setTimeout(() => {
            setSearchError(false);
            searchErrorTimerRef.current = null;
          }, 1600);
          return;
        }

        if (!result || result.kind === "empty" || result.verses.length === 0) {
          setSearchError(false);
          setSearchResults([]);
          setSearchMatchKind(null);
          setListTitle(`Search · “${query}”`);
          setSearchStatus(`No scripture found for “${query}”.`);
          return;
        }

        setSearchError(false);
        setSearchResults(result.verses);
        setCurrentChapter({
          book: result.book,
          chapter: result.chapter,
        });
        setListTitle(result.reference);
        setSearchMatchKind(result.kind);

        const selected =
          result.verse == null
            ? result.verses[0]
            : result.verses.find((verse) => verse.verse === result.verse) ??
              result.verses[0];
        if (selected) setSelectedVerse(selected);

        if (result.kind === "semantic") {
          setSearchStatus(`Semantic match · ${result.reference}`);
        } else {
          setSearchStatus(`Direct match · ${result.reference}`);
        }

        // Type-to-live: only an explicit, existing verse is broadcast. A
        // chapter-only or semantic result still requires an operator action.
        if (
          autoPresent &&
          result.kind === "direct" &&
          result.verse != null &&
          selected
        ) {
          presentVerseRef.current(selected);
        }
      })();
    }, 200);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    autoPresent,
    loadChapterForTranslation,
    search,
    selectedTranslationId,
    smartSearch,
  ]);

  useEffect(
    () => () => {
      if (searchErrorTimerRef.current !== null) {
        window.clearTimeout(searchErrorTimerRef.current);
      }
    },
    [],
  );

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

  // The queue is manual-only: detections never arm a timer or auto-present.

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
        source === "paraphrase" || source === "streaming"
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
      );
    }

    // Manual queue: never auto-present or arm a timer here.
  };

  const handleDetection = (message: ZoeDetectionMessage) => {
    const reference = message.reference?.trim();
    if (!reference) return;

    // The engine can report a range ("John 3:16-17"); resolve its first verse.
    const single = reference.replace(/(\d+)\s*[-–]\s*\d+/, "$1");
    const parsed = parseReference(single);
    if (!parsed || parsed.verse == null) return;

    const book = message.book?.trim() || parsed.book;
    const chapter =
      typeof message.chapter === "number" ? message.chapter : parsed.chapter;
    const verse =
      typeof message.verse === "number" ? message.verse : parsed.verse;
    const text = typeof message.text === "string" ? message.text.trim() : "";
    const hasText = text.length > 0;

    const rawConfidence =
      typeof message.confidence === "number" ? message.confidence : 0;

    if (message.passed !== false) {
      const highlightKind =
        message.kind === "paraphrase" ? "paraphrase" : "direct";
      pushHighlight(message.matched_text ?? reference, highlightKind);
    }

    // The local engine sends the full verse in the detection payload, so the
    // card renders immediately. A missing verse means the reference does not
    // exist in the active translation (for example 1 Corinthians 5:17).
    const detectionId = `det-${book}-${chapter}-${verse}`;
    const detectionVerse: Verse = {
      id: detectionId,
      book,
      chapter,
      verse,
      text: hasText ? text : "Verse not found in this translation",
      loading: false,
    };

    registerDetection(
      detectionVerse,
      rawConfidence,
      message.source,
      message.kind,
      message.matched_text,
      false,
    );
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
      book: message.book,
      chapter: message.chapter,
      verse: message.verse,
      text: message.text,
      translation: message.translation,
    });
  };

  const {
    chunks: transcriptChunks,
    listening,
    connected: engineConnected,
    sendCommand,
  } = useZoeSocket({
    onDetection: handleDetection,
    onDetectionCorrection: handleDetectionCorrection,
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

  const filteredVerses = useMemo(
    () => searchResults ?? chapterVerses,
    [chapterVerses, searchResults],
  );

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

  // The debounced search effect runs before this function is declared, so it
  // reaches the latest presenter through a ref.
  presentVerseRef.current = presentVerse;

  const addToQueue = (verse: Verse) => {
    setSelectedVerse(verse);
    setQueue((current) => [
      verse,
      ...current.filter((item) => item.id !== verse.id),
    ]);
  };

  const removeFromQueue = (verse: Verse) => {
    setQueue((current) => current.filter((item) => item.id !== verse.id));
  };

  const clearQueue = () => {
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
    if (!value.trim()) {
      setSearchStatus(null);
      setSearchMatchKind(null);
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

  // Enter in the search box confirms the currently selected verse into the
  // Preview pane. The list result already updates live from the debounced
  // smart search.
  const handleSearchSubmit = () => {
    if (selectedVerse.id !== LOADING_VERSE.id) {
      selectVerse(selectedVerse);
    }
  };

  // Keyboard shortcuts -----------------------------------------------------

  // Space presents the first queued verse, otherwise the newest detection or
  // the highlighted verse. There is no automatic timer.
  const presentFromShortcut = () => {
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

  // Escape clears the queue and output.
  const clearFromShortcut = () => {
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
            searchMatchKind={searchMatchKind}
            searchError={searchError}
            searching={searching}
            source={source}
            keywordSearch={keywordSearch}
            autoPresent={autoPresent}
            onToggleAutoPresent={() => setAutoPresent((value) => !value)}
            onToggleKeyword={() => setKeywordSearch((value) => !value)}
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
