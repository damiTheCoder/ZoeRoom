import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emit } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import { TopNav, type StudioTab } from "@/components/top-nav";
import { LiveTranscriptPanel } from "@/components/panels/live-transcript-panel";
import { RecentDetectionsPanel } from "@/components/panels/recent-detections-panel";
import { LiveDisplayPanel } from "@/components/panels/live-display-panel";
import { MainOutputPanel } from "@/components/panels/main-output-panel";
import { ScriptureBrowserPanel } from "@/components/scripture-browser-panel";
import { PreviewPanel } from "@/components/panels/preview-panel";
import { VersionManager } from "@/components/version-manager";
import { HardLockModal } from "@/components/hard-lock-modal";
import { getOrCreateServiceRoomCode, useBroadcast } from "@/hooks/useBroadcast";
import { useWallet } from "@/hooks/useWallet";
import {
  CHURCH_BIBLE_SOURCE_KEY,
  IS_CHURCH_EDITION,
  type BibleSourcePreference,
} from "@/lib/edition";
import { readTokenHours } from "@/lib/activation-token";
import {
  SEED_TRANSLATION,
  chapterLabel,
  formatReference,
  parseReference,
  type Detection,
  type Translation,
  type Verse,
} from "@/data/bible";
import {
  DEFAULT_SLIDE_BACKGROUND,
  draftFromSlide,
  draftFromSong,
  songDisplayTitle,
  type Song,
  type SongDraft,
  type Slide,
  type SlideDraft,
  type SlideMedia,
} from "@/data/media";
import {
  cloneSlideDocument,
  deckFromSlide,
  deckFromText,
  deckPlainText,
  deckTitleFromText,
  emptyDeck,
  parseSlideDocument,
  serializeSlideDocument,
  type DeckSlide,
  type SlideDocument,
} from "@/lib/slide-deck";
import type { NewSlideRequest } from "@/components/new-slide-dialog";

import { useBible } from "@/hooks/use-bible";
import { useCountdown } from "@/hooks/useCountdown";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { useSlides } from "@/hooks/useSlides";
import { useSongs } from "@/hooks/useSongs";
import { useSubscription } from "@/hooks/useSubscription";
import { useVersions } from "@/hooks/use-versions";
import {
  useZoeSocket,
  type ZoeDetectionCorrectionMessage,
  type ZoeDetectionMessage,
} from "@/hooks/useZoeSocket";
import {
  blackProjector,
  clearProjector,
  DEFAULT_BACKGROUND,
  listenForProjectorReady,
  presentOnProjector,
  readProjectorBackground,
  readProjectorState,
  setProjectorBackground,
  updateProjectorContent,
  type ProjectorBackground,
  type ProjectorPayload,
} from "@/lib/projector";

const projectorPayload = (
  verse: Verse,
  translation: Translation,
): ProjectorPayload => ({
  type: "VERSE",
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

// Media and utility tabs are split into lazy chunks so the initial Scriptures
// workspace stays small and fast to open.
const SlidesListPanel = lazy(() =>
  import("@/components/panels/slides-list-panel").then((module) => ({
    default: module.SlidesListPanel,
  })),
);
const SlideEditorPanel = lazy(() =>
  import("@/components/panels/slide-editor-panel").then((module) => ({
    default: module.SlideEditorPanel,
  })),
);
const SongsListPanel = lazy(() =>
  import("@/components/panels/songs-list-panel").then((module) => ({
    default: module.SongsListPanel,
  })),
);
const SongEditorPanel = lazy(() =>
  import("@/components/panels/song-editor-panel").then((module) => ({
    default: module.SongEditorPanel,
  })),
);
const TimerPanel = lazy(() =>
  import("@/components/panels/timer-panel").then((module) => ({
    default: module.TimerPanel,
  })),
);
const BackgroundsPanel = lazy(() =>
  import("@/components/panels/backgrounds-panel").then((module) => ({
    default: module.BackgroundsPanel,
  })),
);
const NewSlideDialog = lazy(() =>
  import("@/components/new-slide-dialog").then((module) => ({
    default: module.NewSlideDialog,
  })),
);

const readBibleSourcePreference = (): BibleSourcePreference => {
  if (!IS_CHURCH_EDITION) return "offline";
  try {
    const stored = localStorage.getItem(CHURCH_BIBLE_SOURCE_KEY);
    if (stored === "online" || stored === "offline") return stored;
  } catch {
    // Storage can be unavailable; fall back to the online default.
  }
  return "online";
};

const SUBSCRIPTION_URL = "https://paystack.shop/pay/79rwwcpkrb";

const initialTab = (): StudioTab => {
  const tab = new URLSearchParams(window.location.search).get("tab");
  return tab === "Slides" ||
    tab === "Songs" ||
    tab === "Timer" ||
    tab === "Backgrounds"
    ? tab
    : "Scriptures";
};

function App() {
  const [activeTab, setActiveTab] = useState<StudioTab>(initialTab);
  const [live, setLive] = useState(true);
  const [blackout, setBlackout] = useState(false);
  const [bibleSource, setBibleSource] = useState<BibleSourcePreference>(
    readBibleSourcePreference,
  );

  useEffect(() => {
    if (!IS_CHURCH_EDITION) return;
    try {
      localStorage.setItem(CHURCH_BIBLE_SOURCE_KEY, bibleSource);
    } catch {
      // Storage can be unavailable; the in-memory preference still works.
    }
  }, [bibleSource]);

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
    findVerse,
  } = useBible("Genesis", 1, selectedTranslationId);

  const [activeVerse, setActiveVerse] = useState<Verse | null>(null);
  const [activePayload, setActivePayload] = useState<ProjectorPayload | null>(
    () => {
      const state = readProjectorState();
      if (state?.kind !== "content") return null;
      // Do not restore a stale timer from a previous session.
      return state.payload.type === "TIMER" ? null : state.payload;
    },
  );
  const [activeSlideId, setActiveSlideId] = useState<number | null>(null);
  const [activeSongId, setActiveSongId] = useState<number | null>(null);
  const [selectedVerse, setSelectedVerse] = useState<Verse>(LOADING_VERSE);
  const [history, setHistory] = useState<Verse[]>([]);
  const [queue, setQueue] = useState<Verse[]>([]);
  const [detections, setDetections] = useState<Detection[]>([]);
  const [windowMaximized, setWindowMaximized] = useState(false);

  useEffect(() => {
    if (!isTauri()) return;
    const win = getCurrentWindow();
    let alive = true;
    let unlisten: (() => void) | undefined;
    const sync = async () => {
      try {
        const value = (await win.isMaximized()) || (await win.isFullscreen());
        if (alive) setWindowMaximized(value);
      } catch {
        // The window API is unavailable outside Tauri.
      }
    };
    void sync();
    void win.onResized(() => void sync()).then((stop) => {
      if (alive) unlisten = stop;
      else stop();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  const [toast, setToast] = useState<{
    id: number;
    message: string;
    tone: "success" | "error";
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const pendingRefreshToastRef = useRef(false);

  const showToast = (message: string, tone: "success" | "error" = "success") => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ id: Date.now(), message, tone });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3200);
  };

  const slidesLibrary = useSlides();
  const songsLibrary = useSongs();
  const subscription = useSubscription();
  const wallet = useWallet();
  const walletRemaining = wallet.wallet?.remainingMinutes ?? 0;
  const trialExpired =
    subscription.state?.status === "expired" && walletRemaining <= 0;
  const [subscriptionBusy, setSubscriptionBusy] = useState(false);
  const [selectedSlideId, setSelectedSlideId] = useState<number | null>(null);
  const [slideDraft, setSlideDraft] = useState<SlideDraft | null>(null);
  const [slideSearch, setSlideSearch] = useState("");
  const [newSlideOpen, setNewSlideOpen] = useState(false);
  const [newSlideInitialText, setNewSlideInitialText] = useState("");
  const [selectedSongId, setSelectedSongId] = useState<number | null>(null);
  const [songDraft, setSongDraft] = useState<SongDraft | null>(null);
  const [songSearch, setSongSearch] = useState("");

  const countdown = useCountdown(5 * 60);
  const [background, setBackground] = useState<ProjectorBackground>(
    () => readProjectorBackground() ?? DEFAULT_BACKGROUND,
  );
  const backgroundInitializedRef = useRef(false);

  const timerPayload = useMemo<
    Extract<ProjectorPayload, { type: "TIMER" }>
  >(
    () => ({
      type: "TIMER",
      durationSeconds: countdown.durationSeconds,
      remainingSeconds: countdown.remainingSeconds,
      running: countdown.running,
      endsAt: countdown.endsAt ?? undefined,
      chime: countdown.chimeEnabled,
    }),
    [
      countdown.durationSeconds,
      countdown.remainingSeconds,
      countdown.running,
      countdown.endsAt,
      countdown.chimeEnabled,
    ],
  );

  const slideTitleInputRef = useRef<HTMLInputElement>(null);
  const songTitleInputRef = useRef<HTMLInputElement>(null);
  const songsSearchInputRef = useRef<HTMLInputElement>(null);
  const slideSaveTimerRef = useRef<number | null>(null);
  const songSaveTimerRef = useRef<number | null>(null);
  const pendingSlideSaveRef = useRef<{
    id: number;
    draft: SlideDraft;
  } | null>(null);
  const quickSlideFromClipboardRef = useRef<() => void>(() => {});
  const pendingSongSaveRef = useRef<{
    id: number;
    draft: SongDraft;
  } | null>(null);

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
  const appReadyRef = useRef(false);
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
      setSearchError(false);
      if (searchErrorTimerRef.current !== null) {
        window.clearTimeout(searchErrorTimerRef.current);
        searchErrorTimerRef.current = null;
      }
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
          setSearchResults([]);
          setSearchMatchKind(null);
          setCurrentChapter({
            book: result.book,
            chapter: result.chapter,
          });
          setListTitle(result.reference);
          setSearchStatus(`Verse not found · ${result.reference}`);
          if (searchErrorTimerRef.current !== null) {
            window.clearTimeout(searchErrorTimerRef.current);
          }
          searchErrorTimerRef.current = window.setTimeout(() => {
            setSearchError(false);
            searchErrorTimerRef.current = null;
          }, 2600);
          return;
        }

        if (!result || result.kind === "empty" || result.verses.length === 0) {
          setSearchError(false);
          if (searchErrorTimerRef.current !== null) {
            window.clearTimeout(searchErrorTimerRef.current);
            searchErrorTimerRef.current = null;
          }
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

        // Type-to-live: direct references are broadcast. Chapter-only
        // references resolve to verse 1, so they go live too; semantic
        // matches still wait for the operator.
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

  useEffect(
    () => () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    },
    [],
  );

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

  // The queue is manual-only: detections never arm a timer or auto-present.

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
      source: source === "paraphrase" ? "paraphrase" : "deepgram",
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
    if (!parsed) return;

    const book = message.book?.trim() || parsed.book;
    const chapter =
      typeof message.chapter === "number" ? message.chapter : parsed.chapter;
    // Spoken chapter-only references ("Matthew chapter 5") resolve to the
    // chapter's first verse so they appear and can be presented.
    const verse =
      typeof message.verse === "number" ? message.verse : parsed.verse ?? 1;
    const text = typeof message.text === "string" ? message.text.trim() : "";
    const hasText = text.length > 0;

    const rawConfidence =
      typeof message.confidence === "number" ? message.confidence : 0;

    // The local engine sends the full verse in the detection payload, so the
    // card renders immediately. A missing verse means the reference does not
    // exist in the active translation (for example 1 Corinthians 5:17).
    const detectionId = `det-${book}-${chapter}-${verse}`;
    const detectionVerse: Verse = {
      id: detectionId,
      book,
      chapter,
      verse,
      text: hasText ? text : "Looking up the local verse…",
      loading: !hasText,
    };

    registerDetection(
      detectionVerse,
      rawConfidence,
      message.source,
      message.kind,
      message.transcript || message.matched_text,
      !hasText,
    );

    if (!hasText) {
      void findVerse(book, chapter, verse)
        .then((found) => {
          setDetections((current) =>
            current.map((item) =>
              item.id === detectionId
                ? {
                    ...item,
                    text:
                      found?.text ??
                      "Verse not found in this translation",
                    loading: false,
                  }
                : item,
            ),
          );
        })
        .catch(() => {
          setDetections((current) =>
            current.map((item) =>
              item.id === detectionId
                ? {
                    ...item,
                    text: "Could not read the local Bible database.",
                    loading: false,
                  }
                : item,
            ),
          );
        });
    }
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
    connected: engineConnected,
    reconnecting: engineReconnecting,
    recording,
    chunks,
    asrError,
    asrStatus,
    sendCommand,
    clearTranscript,
    refresh: refreshEngine,
  } = useZoeSocket({
    onDetection: handleDetection,
    onDetectionCorrection: handleDetectionCorrection,
    translationId: selectedTranslationId,
  });

  // Congregation live bridge. Every settled transcript line and every verse
  // that goes to the projector is mirrored to this installation's permanent
  // service room.
  const [roomCode] = useState<string>(() => getOrCreateServiceRoomCode());
  const {
    broadcastVerse,
    broadcastTranscript,
    broadcastRecording,
    broadcastClear,
  } = useBroadcast(roomCode);

  // Mirror the studio's recording state so the congregation page shows the
  // waveform only while recording. The short heartbeat lets phones that join
  // mid-service pick up the current state.
  useEffect(() => {
    broadcastRecording(recording);
    const timer = window.setInterval(() => {
      broadcastRecording(recording);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [recording, broadcastRecording]);

  // Prepaid credit only drains while the engine is recording. The Church
  // Edition has permanent access and must never be stopped by an empty wallet
  // (its balance is always zero because it never purchases one), and stopping
  // Recording pauses the wallet.
  useEffect(() => {
    if (IS_CHURCH_EDITION || !recording) return;
    const timer = window.setInterval(() => {
      void wallet.consumeMinute();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [recording, wallet.consumeMinute]);

  useEffect(() => {
    if (IS_CHURCH_EDITION) return;
    if (!recording || walletRemaining > 0) return;
    if (!wallet.wallet) return;
    sendCommand("STOP_RECORDING");
    showToast("Your AI credit has run out. Top up to keep recording.", "error");
  }, [recording, sendCommand, wallet.wallet, walletRemaining]);

  const lastBroadcastTranscriptRef = useRef<string | null>(null);
  useEffect(() => {
    const settled = chunks.filter((chunk) => chunk.settled);
    const latest = settled[settled.length - 1];
    if (!latest || latest.id === lastBroadcastTranscriptRef.current) return;
    lastBroadcastTranscriptRef.current = latest.id;
    broadcastTranscript(latest.text);
  }, [chunks, broadcastTranscript]);

  // Announce a successful refresh only after the new socket is actually open,
  // so "Connections restored." is true rather than optimistic.
  useEffect(() => {
    if (!engineConnected || !pendingRefreshToastRef.current) return;
    pendingRefreshToastRef.current = false;
    showToast("App refreshed. Connections restored.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineConnected]);

  // The native shell keeps the splash window on top until React confirms that
  // the local database and Python engine are ready.
  useEffect(() => {
    if (!isTauri() || appReadyRef.current) return;
    const databaseReady =
      !versions.loading && (status === "ready" || status === "error");
    if (!databaseReady) return;

    appReadyRef.current = true;
    void emit("app_ready").catch(() => {});
    // A second emit covers the tiny race where the native listener is still
    // being registered while the first event is sent.
    window.setTimeout(() => {
      void emit("app_ready").catch(() => {});
    }, 750);
  }, [status, versions.loading]);

  useEffect(() => {
    if (!isTauri()) return;
    const timer = window.setTimeout(() => {
      if (appReadyRef.current) return;
      appReadyRef.current = true;
      void emit("app_ready").catch(() => {});
    }, 250);
    return () => window.clearTimeout(timer);
  }, []);

  const handleSubscribe = (email: string) => {
    const normalized = email.trim().toLowerCase();
    const url = normalized
      ? `${SUBSCRIPTION_URL}?email=${encodeURIComponent(normalized)}`
      : SUBSCRIPTION_URL;
    if (isTauri()) {
      void openUrl(url).catch(() => {
        showToast("Could not open the subscription page.", "error");
      });
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const handleActivate = async (email: string, code: string) => {
    if (subscriptionBusy) return;
    setSubscriptionBusy(true);
    const hours = readTokenHours(code);
    try {
      const result = await subscription.activate(code, email);
      if (result.ok) {
        await wallet.refresh();
        if (hours) {
          showToast(
            `Wallet topped up! ${hours} ${hours === 1 ? "hour" : "hours"} added.`,
          );
          return;
        }
        const date = new Date(result.expiresAt).toLocaleDateString("en-NG", {
          year: "numeric",
          month: "short",
          day: "numeric",
        });
        showToast(`Subscription activated! Expires on ${date}.`);
        return;
      }

      if (result.reason === "email_mismatch") {
        showToast(
          "This activation code was issued to a different email address. Please use the email you used for payment.",
          "error",
        );
      } else if (result.reason === "token_expired") {
        showToast(
          "This activation code has expired. Please renew your subscription.",
          "error",
        );
      } else {
        showToast(
          "This activation code is not valid. Please check it and try again.",
          "error",
        );
      }
    } finally {
      setSubscriptionBusy(false);
    }
  };

  const handleEmailSaved = (email: string) => {
    void subscription.saveEmail(email);
  };

  const handleToggleRecording = () => {
    if (recording) {
      sendCommand("STOP_RECORDING");
      return;
    }
    if (trialExpired && !IS_CHURCH_EDITION) {
      showToast(
        "Your trial has ended. Please subscribe to continue using Lite Room AI.",
      );
      return;
    }
    // Recording keeps the same permanent room code so already-connected
    // phones continue receiving room notes when Stop/Record is toggled.
    sendCommand("START_RECORDING");
  };

  // The projector may mount or wake up after Present was pressed. Keep the
  // latest slide in a ref so a ready signal can always restore the output.
  const projectorStateRef = useRef({
    activePayload,
    live,
    blackout,
  });
  const lastProjectorReadyRef = useRef(0);

  useEffect(() => {
    projectorStateRef.current = { activePayload, live, blackout };
  }, [activePayload, live, blackout]);

  useEffect(
    () =>
      listenForProjectorReady(() => {
        const now = Date.now();
        if (now - lastProjectorReadyRef.current < 700) return;
        lastProjectorReadyRef.current = now;

        const current = projectorStateRef.current;
        if (current.blackout || !current.live) {
          void blackProjector({ force: true });
          return;
        }

        if (current.activePayload) {
          // Bypass projector dedupe: this window may have missed the original
          // emission while hidden or reloading.
          void presentOnProjector(current.activePayload, { force: true });
        }
      }),
    [],
  );

  // Background changes appear in the live previews immediately and reach the
  // projector after the operator pauses (avoids a flash per colour tick).
  useEffect(() => {
    if (!backgroundInitializedRef.current) {
      backgroundInitializedRef.current = true;
      return;
    }

    const handle = window.setTimeout(() => {
      void setProjectorBackground(background);
    }, 200);

    return () => window.clearTimeout(handle);
  }, [background]);

  // Operator actions (start / pause / reset) bump the countdown revision. The
  // projector counts down locally from `endsAt`, so no per-second events.
  useEffect(() => {
    if (activePayload?.type !== "TIMER") return;
    setActivePayload(timerPayload);
    void updateProjectorContent(timerPayload);
    // The revision is the explicit sync trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countdown.revision]);

  const filteredVerses = useMemo(
    () => searchResults ?? chapterVerses,
    [chapterVerses, searchResults],
  );

  // Keep the highlighted verse valid for whatever list is on screen. Validate
  // against the visible verses (search results or the chapter), never against
  // the background chapter alone: otherwise a search match or a clicked verse
  // would immediately snap back to Genesis 1.
  useEffect(() => {
    if (filteredVerses.length === 0) return;
    if (filteredVerses.some((verse) => verse.id === selectedVerse.id)) return;
    setSelectedVerse(filteredVerses[0]);
  }, [filteredVerses, selectedVerse.id]);

  const navigationVerses =
    filteredVerses.length > 0 ? filteredVerses : chapterVerses;

  const filteredSongs = useMemo(() => {
    const query = songSearch.trim().toLowerCase();
    if (!query) return songsLibrary.songs;
    return songsLibrary.songs.filter(
      (song) =>
        song.title.toLowerCase().includes(query) ||
        song.author.toLowerCase().includes(query),
    );
  }, [songSearch, songsLibrary.songs]);

  useEffect(() => {
    const slides = slidesLibrary.slides;
    if (slides.length === 0) {
      if (selectedSlideId !== null) {
        setSelectedSlideId(null);
        setSlideDraft(null);
      }
      return;
    }
    if (
      selectedSlideId !== null &&
      slides.some((slide) => slide.id === selectedSlideId)
    ) {
      return;
    }
    const first = slides[0];
    setSelectedSlideId(first.id);
    setSlideDraft(draftFromSlide(first));
  }, [selectedSlideId, slidesLibrary.slides]);

  useEffect(() => {
    if (filteredSongs.length === 0) {
      if (selectedSongId !== null) {
        setSelectedSongId(null);
        setSongDraft(null);
      }
      return;
    }
    if (
      selectedSongId !== null &&
      filteredSongs.some((song) => song.id === selectedSongId)
    ) {
      return;
    }
    const first = filteredSongs[0];
    setSelectedSongId(first.id);
    setSongDraft(draftFromSong(first));
  }, [filteredSongs, selectedSongId]);

  useEffect(() => {
    if (status === "error" && source === "local") {
      setSearchStatus(
        "SQLite could not be opened — showing the bundled local KJV dataset instead.",
      );
    }
  }, [source, status]);

  const presentVerse = (verse: Verse) => {
    const payload = projectorPayload(verse, translation);
    void presentOnProjector(payload);
    broadcastVerse(verse, translation);

    setActiveVerse(verse);
    setActivePayload(payload);
    setActiveSlideId(null);
    setActiveSongId(null);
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

  // Timer ------------------------------------------------------------------
  const presentTimer = () => {
    const payload = timerPayload;
    void presentOnProjector(payload);
    setActivePayload(payload);
    setActiveVerse(null);
    setActiveSlideId(null);
    setActiveSongId(null);
    setLive(true);
    setBlackout(false);
  };

  const handleTimerDuration = (
    hours: number,
    minutes: number,
    seconds: number,
  ) => {
    countdown.setDuration(hours * 3600 + minutes * 60 + seconds);
  };

  // Backgrounds -------------------------------------------------------------
  const applyBackground = () => {
    void setProjectorBackground(background);
  };

  // Slides ----------------------------------------------------------------
  const flushSlideSave = () => {
    if (slideSaveTimerRef.current !== null) {
      window.clearTimeout(slideSaveTimerRef.current);
      slideSaveTimerRef.current = null;
    }
    const pending = pendingSlideSaveRef.current;
    pendingSlideSaveRef.current = null;
    if (pending) {
      void slidesLibrary.updateSlide(pending.id, pending.draft);
    }
  };

  const scheduleSlideSave = (id: number, draft: SlideDraft) => {
    pendingSlideSaveRef.current = { id, draft };
    if (slideSaveTimerRef.current !== null) {
      window.clearTimeout(slideSaveTimerRef.current);
    }
    slideSaveTimerRef.current = window.setTimeout(() => {
      slideSaveTimerRef.current = null;
      const pending = pendingSlideSaveRef.current;
      pendingSlideSaveRef.current = null;
      if (pending) {
        void slidesLibrary.updateSlide(pending.id, pending.draft);
      }
    }, 450);
  };

  const handleSlideDraftChange = (patch: Partial<SlideDraft>) => {
    if (!slideDraft || selectedSlideId === null) return;
    const next = { ...slideDraft, ...patch };
    setSlideDraft(next);
    slidesLibrary.setSlides((current) =>
      current.map((slide) =>
        slide.id === selectedSlideId ? { ...slide, ...next } : slide,
      ),
    );
    scheduleSlideSave(selectedSlideId, next);
  };

  const selectSlide = (slide: Slide | null) => {
    flushSlideSave();
    setSelectedSlideId(slide?.id ?? null);
    setSlideDraft(slide ? draftFromSlide(slide) : null);
  };

  const draftFromDeck = (
    deck: SlideDocument,
    title: string,
  ): SlideDraft => {
    const firstSlide = deck.slides[0];
    const firstMedia = firstSlide?.items.find(
      (item) => item.kind === "media" && item.mediaPath,
    );
    const media =
      firstMedia && firstMedia.kind === "media"
        ? firstMedia
        : firstSlide?.background.type === "image" &&
            firstSlide.background.mediaPath
          ? {
              mediaPath: firstSlide.background.mediaPath,
              mediaType: firstSlide.background.mediaType,
              mediaName: firstSlide.background.mediaName,
            }
          : null;
    return {
      title,
      content: deckPlainText(deck),
      backgroundColor:
        firstSlide?.background.color || DEFAULT_SLIDE_BACKGROUND,
      mediaPath: media?.mediaPath ?? "",
      mediaType: media?.mediaType ?? "",
      mediaName: media?.mediaName ?? "",
      document: serializeSlideDocument(deck),
      updatedAt: new Date().toISOString(),
    };
  };

  const openNewSlideDialog = (initialText = "") => {
    flushSlideSave();
    setNewSlideInitialText(initialText);
    setNewSlideOpen(true);
  };

  const createSlideFromRequest = async (request: NewSlideRequest) => {
    flushSlideSave();
    try {
      const now = new Date().toISOString();
      let title = request.title.trim();
      let deck: SlideDocument;
      if (request.kind === "blank") {
        deck = {
          version: 1,
          slides: [
            {
              ...emptyDeck().slides[0],
            },
          ],
        };
      } else {
        title = title || deckTitleFromText(request.text);
        deck = deckFromText(request.text, {
          maxLines: request.maxLines,
        });
      }
      const draft = draftFromDeck(deck, title);
      draft.updatedAt = now;
      const slide = await slidesLibrary.createSlide(draft);
      setSlideSearch("");
      setSelectedSlideId(slide.id);
      setSlideDraft(draftFromSlide(slide));
      window.setTimeout(() => slideTitleInputRef.current?.focus(), 0);
    } catch {
      // The hook stores the error for the list footer.
    }
  };

  quickSlideFromClipboardRef.current = () => {
    if (trialExpired || newSlideOpen) return;
    void (async () => {
      let text = "";
      try {
        text = (await navigator.clipboard.readText()).trim();
      } catch {
        text = "";
      }
      if (!text) {
        openNewSlideDialog();
        return;
      }
      setActiveTab("Slides");
      await createSlideFromRequest({
        kind: "text",
        title: deckTitleFromText(text),
        text,
        maxLines: 0,
      });
    })();
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.altKey) return;
      if (event.key.toLowerCase() !== "i") return;
      event.preventDefault();
      quickSlideFromClipboardRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const disposeSlideMedia = (path: string) => {
    if (!path) return;
    if (path.startsWith("blob:")) {
      URL.revokeObjectURL(path);
      return;
    }
    if (isTauri()) {
      void slidesLibrary.deleteMedia(path);
    }
  };

  const createMediaSlide = async (media: SlideMedia) => {
    flushSlideSave();
    const slide = await slidesLibrary.createSlide({
      title: media.name || "Media slide",
      content: "",
      backgroundColor: DEFAULT_SLIDE_BACKGROUND,
      mediaPath: media.path,
      mediaType: media.mediaType,
      mediaName: media.name,
      document: "",
      updatedAt: new Date().toISOString(),
    });
    setSelectedSlideId(slide.id);
    setSlideDraft(draftFromSlide(slide));
    return slide;
  };

  const handleAddMedia = async () => {
    try {
      const selected = await open({
        multiple: false,
        directory: false,
        title: "Add an image or video to the media library",
        filters: [
          {
            name: "Images and videos",
            extensions: [
              "png",
              "jpg",
              "jpeg",
              "webp",
              "gif",
              "bmp",
              "mp4",
              "mov",
              "m4v",
              "webm",
            ],
          },
        ],
      });

      if (typeof selected !== "string") return;

      const media = await slidesLibrary.importMedia(selected);
      try {
        await createMediaSlide(media);
      } catch (reason) {
        disposeSlideMedia(media.path);
        throw reason;
      }
    } catch {
      // The hook stores the error for the list footer.
    }
  };

  const handleAddMediaFile = async (file: File) => {
    const mediaType = file.type.startsWith("video/") ? "video" : "image";
    const path = URL.createObjectURL(file);
    try {
      await createMediaSlide({ path, mediaType, name: file.name });
    } catch {
      URL.revokeObjectURL(path);
    }
  };

  const slideMediaPaths = (slide: Slide) => {
    const paths = new Set<string>();
    if (slide.mediaPath) paths.add(slide.mediaPath);
    const deck = parseSlideDocument(slide.document);
    if (!deck) return paths;
    for (const deckSlide of deck.slides) {
      if (
        deckSlide.background.type === "image" &&
        deckSlide.background.mediaPath
      ) {
        paths.add(deckSlide.background.mediaPath);
      }
      for (const item of deckSlide.items) {
        if (item.kind === "media" && item.mediaPath) {
          paths.add(item.mediaPath);
        }
      }
    }
    return paths;
  };

  const handleImportItemMedia = async (): Promise<SlideMedia | null> => {
    if (!isTauri()) return null;
    try {
      const selected = await open({
        multiple: false,
        directory: false,
        title: "Choose an image or video",
        filters: [
          {
            name: "Images and videos",
            extensions: [
              "png",
              "jpg",
              "jpeg",
              "webp",
              "gif",
              "bmp",
              "mp4",
              "mov",
              "m4v",
              "webm",
            ],
          },
        ],
      });
      if (typeof selected !== "string") return null;
      return await slidesLibrary.importMedia(selected);
    } catch {
      return null;
    }
  };

  const handleRenameSlide = async (id: number, title: string) => {
    flushSlideSave();
    const source = slidesLibrary.slides.find((slide) => slide.id === id);
    if (!source) return;
    const next: SlideDraft = {
      ...draftFromSlide(source),
      title,
      updatedAt: new Date().toISOString(),
    };
    try {
      await slidesLibrary.updateSlide(id, next);
      if (selectedSlideId === id) setSlideDraft(next);
    } catch {
      // The hook stores the error for the list footer.
    }
  };

  const handleDuplicateSlide = async (id: number) => {
    flushSlideSave();
    const source = slidesLibrary.slides.find((slide) => slide.id === id);
    if (!source) return;
    try {
      const clonedDeck = cloneSlideDocument(deckFromSlide(source));
      const title = `${source.title.trim() || "Untitled slide"} copy`;
      const draft = draftFromDeck(clonedDeck, title);
      const slide = await slidesLibrary.createSlide(draft);
      setSelectedSlideId(slide.id);
      setSlideDraft(draftFromSlide(slide));
    } catch {
      // The hook stores the error for the list footer.
    }
  };

  const handleDeleteSlide = async (id: number) => {
    flushSlideSave();
    const slideToDelete = slidesLibrary.slides.find(
      (slide) => slide.id === id,
    );
    const remaining = slidesLibrary.slides.filter((slide) => slide.id !== id);
    const wasActive = activeSlideId === id;

    try {
      await slidesLibrary.deleteSlide(id);
      if (slideToDelete && !wasActive) {
        const remainingPaths = new Set<string>();
        for (const slide of remaining) {
          slideMediaPaths(slide).forEach((path) => remainingPaths.add(path));
        }
        slideMediaPaths(slideToDelete).forEach((path) => {
          if (!remainingPaths.has(path)) disposeSlideMedia(path);
        });
      }
      if (wasActive) {
        void clearProjector();
        setActivePayload(null);
        setActiveSlideId(null);
      }
      if (selectedSlideId === id) {
        const first = remaining[0] ?? null;
        setSelectedSlideId(first?.id ?? null);
        setSlideDraft(first ? draftFromSlide(first) : null);
      }
    } catch {
      // The hook stores the error for the list footer.
    }
  };

  const presentSlide = (
    draft?: SlideDraft,
    slideId: number | null = selectedSlideId,
    deckSlide?: DeckSlide,
  ) => {
    const pending = pendingSlideSaveRef.current;
    const current =
      draft ??
      (slideId !== null && pending?.id === slideId ? pending.draft : null) ??
      slideDraft;
    if (!current) return;

    flushSlideSave();

    const row =
      slideId !== null
        ? slidesLibrary.slides.find((slide) => slide.id === slideId)
        : undefined;
    const deck =
      parseSlideDocument(current.document) ??
      (row
        ? deckFromSlide(row)
        : deckSlide
          ? { version: 1 as const, slides: [deckSlide] }
          : null);

    let activeDeckSlide = deckSlide;
    if (activeDeckSlide && deck) {
      activeDeckSlide =
        deck.slides.find((slide) => slide.id === activeDeckSlide?.id) ??
        activeDeckSlide;
    }
    if (!activeDeckSlide) activeDeckSlide = deck?.slides[0];

    const payload: ProjectorPayload = {
      type: "SLIDE",
      title: current.title.trim(),
      content: current.content,
      backgroundColor:
        activeDeckSlide?.background.color ||
        current.backgroundColor ||
        DEFAULT_SLIDE_BACKGROUND,
      mediaPath: current.mediaPath,
      mediaType: current.mediaType,
      mediaName: current.mediaName,
      ...(activeDeckSlide
        ? {
            items: activeDeckSlide.items,
            background: activeDeckSlide.background,
            section: activeDeckSlide.section || undefined,
          }
        : {}),
    };
    void presentOnProjector(payload);
    setActivePayload(payload);
    setActiveVerse(null);
    setActiveSlideId(slideId);
    setActiveSongId(null);
    setLive(true);
    setBlackout(false);
  };

  const presentMediaSlide = (slide: Slide) => {
    const draft = draftFromSlide(slide);
    setSelectedSlideId(slide.id);
    setSlideDraft(draft);
    presentSlide(draft, slide.id);
  };

  // Songs -----------------------------------------------------------------
  const flushSongSave = () => {
    if (songSaveTimerRef.current !== null) {
      window.clearTimeout(songSaveTimerRef.current);
      songSaveTimerRef.current = null;
    }
    const pending = pendingSongSaveRef.current;
    pendingSongSaveRef.current = null;
    if (pending) {
      void songsLibrary.updateSong(pending.id, pending.draft);
    }
  };

  const scheduleSongSave = (id: number, draft: SongDraft) => {
    pendingSongSaveRef.current = { id, draft };
    if (songSaveTimerRef.current !== null) {
      window.clearTimeout(songSaveTimerRef.current);
    }
    songSaveTimerRef.current = window.setTimeout(() => {
      songSaveTimerRef.current = null;
      const pending = pendingSongSaveRef.current;
      pendingSongSaveRef.current = null;
      if (pending) {
        void songsLibrary.updateSong(pending.id, pending.draft);
      }
    }, 450);
  };

  const handleSongDraftChange = (patch: Partial<SongDraft>) => {
    if (!songDraft || selectedSongId === null) return;
    const next = { ...songDraft, ...patch };
    setSongDraft(next);
    songsLibrary.setSongs((current) =>
      current
        .map((song) =>
          song.id === selectedSongId ? { ...song, ...next } : song,
        )
        .sort((a, b) => a.title.localeCompare(b.title)),
    );
    scheduleSongSave(selectedSongId, next);
  };

  const selectSong = (song: Song | null) => {
    flushSongSave();
    setSelectedSongId(song?.id ?? null);
    setSongDraft(song ? draftFromSong(song) : null);
  };

  const handleCreateSong = async (draft?: SongDraft) => {
    flushSongSave();
    try {
      const song = await songsLibrary.createSong(
        draft ?? { title: "", author: "", lyrics: "" },
      );
      setSelectedSongId(song.id);
      setSongDraft(draftFromSong(song));
      setSongSearch("");
      window.setTimeout(() => songTitleInputRef.current?.focus(), 0);
    } catch {
      // The hook stores the error for the list footer.
    }
  };

  const handleDeleteSong = async (id: number) => {
    flushSongSave();
    const remaining = filteredSongs.filter((song) => song.id !== id);
    try {
      await songsLibrary.deleteSong(id);
      if (selectedSongId === id) {
        const first = remaining[0] ?? null;
        setSelectedSongId(first?.id ?? null);
        setSongDraft(first ? draftFromSong(first) : null);
      }
    } catch {
      // The hook stores the error for the list footer.
    }
  };

  const presentSong = (draft?: SongDraft) => {
    const current = draft ?? songDraft;
    if (!current) return;

    flushSongSave();
    const payload: ProjectorPayload = {
      type: "SONG",
      title: songDisplayTitle(current.title),
      author: current.author.trim(),
      lyrics: current.lyrics,
    };
    void presentOnProjector(payload);
    setActivePayload(payload);
    setActiveVerse(null);
    setActiveSongId(selectedSongId);
    setActiveSlideId(null);
    setLive(true);
    setBlackout(false);
  };

  const flushPendingSaves = () => {
    flushSlideSave();
    flushSongSave();
  };

  const removeFromQueue = (verse: Verse) => {
    setQueue((current) => current.filter((item) => item.id !== verse.id));
  };

  const addToQueue = (verse: Verse) => {
    setQueue((current) =>
      current.some((item) => item.id === verse.id)
        ? current
        : [...current, verse],
    );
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

    if (activePayload && !blackout) {
      void presentOnProjector(activePayload);
    } else if (!activePayload) {
      void clearProjector();
    }
  };

  const handleToggleBlackout = () => {
    if (blackout) {
      setBlackout(false);
      if (activePayload && live) {
        void presentOnProjector(activePayload);
      } else if (!activePayload) {
        void clearProjector();
      }
      return;
    }

    setBlackout(true);
    void blackProjector();
  };

  const clearOutput = () => {
    void clearProjector();
    broadcastClear();
    setActiveVerse(null);
    setActivePayload(null);
    setActiveSlideId(null);
    setActiveSongId(null);
    setBlackout(false);
    setLive(true);
  };

  // Soft reset: clears transient UI state and forces a fresh engine socket.
  // Saved content (API key, slides, songs) is never touched.
  const handleRefresh = () => {
    flushPendingSaves();
    pendingRefreshToastRef.current = true;
    refreshEngine();

    setDetections([]);
    setQueue([]);
    setHistory([]);
    setActiveVerse(null);
    setActivePayload(null);
    setActiveSlideId(null);
    setActiveSongId(null);
    setBlackout(false);
    setLive(true);
    setSearchError(false);
    setSearchStatus(null);
    void clearProjector();
  };

  const handleRestartEngine = async () => {
    showToast("Restarting AI Engine...");
    if (!isTauri()) return;
    try {
      await invoke("restart_ai_engine");
    } catch (error) {
      showToast(
        `Could not restart the AI engine: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };

  const selectVerse = (verse: Verse) => {
    setSelectedVerse(verse);
  };

  const selectHistory = (verse: Verse) => {
    presentVerse(verse);
  };

  const moveSelection = (direction: -1 | 1) => {
    if (activeTab === "Slides") {
      if (slidesLibrary.slides.length === 0) return;
      flushSlideSave();
      const currentIndex = slidesLibrary.slides.findIndex(
        (slide) => slide.id === selectedSlideId,
      );
      const nextIndex =
        currentIndex === -1
          ? 0
          : (currentIndex + direction + slidesLibrary.slides.length) %
            slidesLibrary.slides.length;
      const next = slidesLibrary.slides[nextIndex];
      setSelectedSlideId(next.id);
      setSlideDraft(draftFromSlide(next));
      return;
    }

    if (activeTab === "Songs") {
      if (filteredSongs.length === 0) return;
      flushSongSave();
      const currentIndex = filteredSongs.findIndex(
        (song) => song.id === selectedSongId,
      );
      const nextIndex =
        currentIndex === -1
          ? 0
          : (currentIndex + direction + filteredSongs.length) %
            filteredSongs.length;
      const next = filteredSongs[nextIndex];
      setSelectedSongId(next.id);
      setSongDraft(draftFromSong(next));
      return;
    }

    if (activeTab === "Timer" || activeTab === "Backgrounds") return;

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

  const handleTabChange = (tab: StudioTab) => {
    if (tab === activeTab) return;

    flushPendingSaves();
    setActiveTab(tab);

    if (tab === "Slides") {
      const first = slidesLibrary.slides[0] ?? null;
      setSelectedSlideId(first?.id ?? null);
      setSlideDraft(first ? draftFromSlide(first) : null);
      return;
    }

    if (tab === "Songs") {
      const first = filteredSongs[0] ?? null;
      setSelectedSongId(first?.id ?? null);
      setSongDraft(first ? draftFromSong(first) : null);
      return;
    }

    if (tab === "Timer" || tab === "Backgrounds") return;

    const first = navigationVerses[0];
    if (first) setSelectedVerse(first);
  };

  const handleSearchChange = (value: string) => {
    setSearch(value);
    if (!value.trim()) {
      setSearchStatus(null);
      setSearchMatchKind(null);
      setSearchError(false);
      if (searchErrorTimerRef.current !== null) {
        window.clearTimeout(searchErrorTimerRef.current);
        searchErrorTimerRef.current = null;
      }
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
    if (trialExpired) return;
    if (activeTab === "Slides") {
      presentSlide();
      return;
    }
    if (activeTab === "Songs") {
      presentSong();
      return;
    }
    if (activeTab === "Timer") {
      presentTimer();
      return;
    }
    if (activeTab === "Backgrounds") return;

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
    if (trialExpired) return;
    clearQueue();
    clearOutput();
  };

  // Enter confirms the highlighted verse into the preview pane.
  const previewFromShortcut = () => {
    if (trialExpired) return;
    if (activeTab !== "Scriptures") return;
    if (selectedVerse.id === LOADING_VERSE.id) return;
    selectVerse(selectedVerse);
  };

  useKeyboardShortcuts({
    onPresent: presentFromShortcut,
    onClear: clearFromShortcut,
    onFocusSearch: () => {
      if (trialExpired) return;
      if (activeTab === "Slides") {
        slideTitleInputRef.current?.focus();
        slideTitleInputRef.current?.select();
        return;
      }
      if (activeTab === "Songs") {
        songsSearchInputRef.current?.focus();
        songsSearchInputRef.current?.select();
        return;
      }
      if (activeTab === "Timer" || activeTab === "Backgrounds") return;
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    },
    onNavigate: moveSelection,
    onPreview: previewFromShortcut,
  });

  return (
    <div
      className={`relative flex h-screen min-h-[680px] flex-col overflow-hidden bg-[#0a0a0b] text-zinc-100 ${
        windowMaximized ? "" : "rounded-[12px] ring-1 ring-white/[0.06]"
      }`}
    >
      <TopNav
        activeTab={activeTab}
        onTabChange={handleTabChange}
        live={live}
        onToggleLive={handleToggleLive}
        blackout={blackout}
        onToggleBlackout={handleToggleBlackout}
        onClear={clearOutput}
        installedTranslationCount={versions.installed.length}
        refreshing={engineReconnecting}
        onRefresh={handleRefresh}
        onRestartEngine={() => void handleRestartEngine()}
        subscription={subscription.state}
        subscriptionLoading={subscription.loading}
        subscriptionBusy={subscriptionBusy}
        wallet={wallet.wallet}
        onSubscribe={handleSubscribe}
        onActivate={handleActivate}
        onEmailSaved={handleEmailSaved}
        bibleSource={bibleSource}
        onBibleSourceChange={setBibleSource}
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
        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center text-[12px] text-zinc-600">
              Loading…
            </div>
          }
        >
        {activeTab === "Scriptures" ? (
          <div className="studio-grid">
            <LiveTranscriptPanel
              className="pane-transcript"
              chunks={chunks}
              detections={detections}
              recording={recording}
              connected={engineConnected}
              trialExpired={IS_CHURCH_EDITION ? false : trialExpired}
              walletRemainingMinutes={
                IS_CHURCH_EDITION ? 0 : walletRemaining
              }
              walletPurchasedMinutes={
                IS_CHURCH_EDITION
                  ? 0
                  : (wallet.wallet?.purchasedMinutes ?? 0)
              }
              error={asrError}
              status={asrStatus}
              onToggleRecording={handleToggleRecording}
              onClear={clearTranscript}
            />

            <RecentDetectionsPanel
              className="pane-detections"
              detections={detections}
              onClear={() => setDetections([])}
              onAddToQueue={addToQueue}
              onPresent={presentVerse}
            />

            <LiveDisplayPanel
              className="pane-live"
              payload={activePayload}
              history={history}
              translation={translation}
              live={live}
              blackout={blackout}
              background={background}
              onSelectHistory={selectHistory}
            />

            <MainOutputPanel
              className="pane-output"
              payload={activePayload}
              queue={queue}
              translation={translation}
              live={live}
              blackout={blackout}
              background={background}
              onPresentQueue={presentVerse}
              onRemoveQueue={removeFromQueue}
              onClearQueue={clearQueue}
              onAddQueue={addToQueue}
              roomCode={roomCode}
            />

            <ScriptureBrowserPanel
              className="pane-browser"
              verses={filteredVerses}
              selectedVerse={selectedVerse}
              translation={translation}
              translationId={selectedTranslationId}
              installedTranslations={versions.installed}
              useYouVersion={IS_CHURCH_EDITION && bibleSource === "online"}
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
              onAddToQueue={addToQueue}
            />

            <PreviewPanel
              className="pane-preview"
              verse={selectedVerse}
              activeVerse={activeVerse}
              translation={translation}
              onPresent={presentVerse}
            />
          </div>
        ) : activeTab === "Slides" ? (
          <div className="media-grid">
            <SlidesListPanel
              className="media-list"
              slides={slidesLibrary.slides}
              selectedId={selectedSlideId}
              loading={slidesLibrary.loading}
              error={slidesLibrary.error}
              search={slideSearch}
              onSearchChange={setSlideSearch}
              onSelect={selectSlide}
              onCreate={() => openNewSlideDialog()}
              onDelete={(id) => void handleDeleteSlide(id)}
              onRename={(id, title) => void handleRenameSlide(id, title)}
              onDuplicate={(id) => void handleDuplicateSlide(id)}
              onImportMedia={() => void handleAddMedia()}
              onMediaFile={(file) => void handleAddMediaFile(file)}
              onPresentMedia={presentMediaSlide}
            />

            <SlideEditorPanel
              className="media-editor"
              slide={
                slidesLibrary.slides.find(
                  (item) => item.id === selectedSlideId,
                ) ?? null
              }
              draft={slideDraft}
              isLive={
                activePayload?.type === "SLIDE" &&
                activeSlideId !== null &&
                activeSlideId === selectedSlideId
              }
              onChange={handleSlideDraftChange}
              onPresent={(deckSlide) =>
                presentSlide(undefined, selectedSlideId, deckSlide)
              }
              onCreate={() => openNewSlideDialog()}
              onImportItemMedia={handleImportItemMedia}
              titleInputRef={slideTitleInputRef}
            />

            <LiveDisplayPanel
              className="media-live"
              payload={activePayload}
              history={history}
              translation={translation}
              live={live}
              blackout={blackout}
              background={background}
              onSelectHistory={selectHistory}
            />
          </div>
        ) : activeTab === "Timer" ? (
          <TimerPanel
            className="flex-1"
            durationSeconds={countdown.durationSeconds}
            remainingSeconds={countdown.remainingSeconds}
            running={countdown.running}
            finished={countdown.finished}
            chimeEnabled={countdown.chimeEnabled}
            isLive={activePayload?.type === "TIMER"}
            onDurationChange={handleTimerDuration}
            onToggle={countdown.toggle}
            onReset={countdown.reset}
            onPresent={presentTimer}
            onToggleChime={() =>
              countdown.setChimeEnabled(!countdown.chimeEnabled)
            }
          />
        ) : activeTab === "Backgrounds" ? (
          <BackgroundsPanel
            className="flex-1"
            background={background}
            onChange={setBackground}
            onApply={applyBackground}
          />
        ) : (
          <div className="media-grid">
            <SongsListPanel
              className="media-list"
              songs={filteredSongs}
              totalCount={songsLibrary.songs.length}
              selectedId={selectedSongId}
              search={songSearch}
              searchInputRef={songsSearchInputRef}
              loading={songsLibrary.loading}
              error={songsLibrary.error}
              onSearchChange={setSongSearch}
              onSelect={selectSong}
              onCreate={() => void handleCreateSong()}
              onDelete={(id) => void handleDeleteSong(id)}
              onImport={(draft) => void handleCreateSong(draft)}
            />

            <SongEditorPanel
              className="media-editor"
              draft={songDraft}
              isLive={
                activePayload?.type === "SONG" &&
                activeSongId !== null &&
                activeSongId === selectedSongId
              }
              onChange={handleSongDraftChange}
              onPresent={() => presentSong()}
              onCreate={() => void handleCreateSong()}
              titleInputRef={songTitleInputRef}
            />

            <LiveDisplayPanel
              className="media-live"
              payload={activePayload}
              history={history}
              translation={translation}
              live={live}
              blackout={blackout}
              background={background}
              onSelectHistory={selectHistory}
            />
          </div>
        )}
        </Suspense>
      </main>

      {newSlideOpen ? (
        <Suspense fallback={null}>
          <NewSlideDialog
            open={newSlideOpen}
            onOpenChange={(open) => {
              setNewSlideOpen(open);
              if (!open) setNewSlideInitialText("");
            }}
            initialText={newSlideInitialText}
            onCreate={(request) => void createSlideFromRequest(request)}
          />
        </Suspense>
      ) : null}

      {subscription.state?.status === "expired" ? (
        <HardLockModal
          subscription={subscription.state}
          busy={subscriptionBusy}
          onSubscribe={handleSubscribe}
          onActivate={handleActivate}
          onEmailSaved={handleEmailSaved}
          onRenew={() => handleSubscribe(subscription.state?.email ?? "")}
        />
      ) : null}

      {toast ? (
        <div
          key={toast.id}
          role="status"
          aria-live="polite"
          className={
            toast.tone === "error"
              ? "pointer-events-none fixed bottom-5 right-5 z-[70] flex max-w-sm items-start gap-2 rounded-lg border border-red-500/30 bg-[#1a0f10]/95 px-3.5 py-2.5 text-[13px] font-medium text-red-200 shadow-2xl shadow-black/60 backdrop-blur"
              : "pointer-events-none fixed bottom-5 right-5 z-[70] flex items-center gap-2 rounded-lg border border-[#2a2a2e] bg-[#141416]/95 px-3.5 py-2.5 text-[13px] font-medium text-zinc-200 shadow-2xl shadow-black/60 backdrop-blur"
          }
        >
          {toast.tone === "error" ? (
            <AlertCircle className="mt-0.5 size-4 shrink-0 text-red-400" />
          ) : (
            <CheckCircle2 className="size-4 shrink-0 text-emerald-400" />
          )}
          {toast.message}
        </div>
      ) : null}
    </div>
  );
}

export default App;
