import { useMemo, useState } from "react";
import {
  BibleReader,
  YouVersionProvider,
  useVersions,
} from "@youversion/platform-react-ui";
import {
  ScriptureBrowserPanelCore,
  type ScriptureBrowserPanelProps,
  type YouVersionPanelBinding,
  type YouVersionVersionOption,
} from "@/components/panels/scripture-browser-panel";

type VersionLike = {
  id: number;
  abbreviation?: string;
  localized_abbreviation?: string;
  title?: string;
  localized_title?: string;
};

function toOption(version: VersionLike): YouVersionVersionOption {
  return {
    id: version.id,
    shortName: (
      version.localized_abbreviation ||
      version.abbreviation ||
      `#${version.id}`
    ).trim(),
    title: (
      version.localized_title ||
      version.title ||
      `YouVersion Bible ${version.id}`
    ).trim(),
  };
}

const PRIORITY_ABBREVIATIONS = ["KJV", "NKJV", "NLT", "NIV", "MSG"];

function priorityRank(version: YouVersionVersionOption): number {
  const label = version.shortName.trim().toUpperCase();
  const index = PRIORITY_ABBREVIATIONS.indexOf(label);
  return index === -1 ? PRIORITY_ABBREVIATIONS.length : index;
}

/**
 * Curated order shared with the local SQLite library:
 * KJV, NKJV, NLT, NIV, MSG first, then everything else alphabetically.
 */
function sortVersions(
  versions: YouVersionVersionOption[],
): YouVersionVersionOption[] {
  return [...versions].sort(
    (a, b) =>
      priorityRank(a) - priorityRank(b) ||
      a.title.localeCompare(b.title, "en", { sensitivity: "base" }) ||
      a.id - b.id,
  );
}

/**
 * Online, read-only YouVersion integration for the Church Edition.
 *
 * The module is imported lazily from `scripture-browser-panel.tsx`, so the paid
 * commercial build never bundles or initialises the SDK. `includeAuth={false}`
 * keeps the integration reading-only: no sign-in, notes or account surface is
 * exposed. The SDK provider serves both the version list in the unified
 * translation menu and the reader that replaces the local verse list when a
 * YouVersion version is picked.
 */
function YouVersionBibleBridge(props: ScriptureBrowserPanelProps) {
  const [selectedVersion, setSelectedVersion] =
    useState<YouVersionVersionOption | null>(null);

  // Default English catalog only. The App Key's bulk `all_available` catalogue
  // returns licensed versions (KJV/NKJV/NLT/NIV/MSG and others) whose chapters
  // answer 403/404, so the menu must only offer versions we can actually read:
  // the default English list, priority-ordered. Installed SQLite translations
  // provide the rest offline.
  const englishQuery = useVersions("en");

  const englishVersions = useMemo(
    () =>
      sortVersions(
        (englishQuery.versions?.data ?? []).map((version) =>
          toOption(version as VersionLike),
        ),
      ),
    [englishQuery.versions],
  );

  const versionById = useMemo(() => {
    const map = new Map<number, YouVersionVersionOption>();
    for (const version of englishVersions) map.set(version.id, version);
    return map;
  }, [englishVersions]);

  const loading = englishQuery.loading;
  const queryError = englishQuery.error;
  const error = queryError
    ? queryError instanceof Error
      ? queryError.message
      : String(queryError)
    : null;

  const handleTranslationChange = (translationId: string) => {
    // Picking a local SQLite translation returns the browser to the offline
    // Bible without touching the app-level translation state.
    setSelectedVersion(null);
    props.onTranslationChange(translationId);
  };

  const handleReaderVersionChange = (versionId: number) => {
    setSelectedVersion(
      current =>
        versionById.get(versionId) ?? {
          id: versionId,
          shortName:
            current?.id === versionId
              ? current.shortName
              : `#${versionId}`,
          title:
            current?.id === versionId
              ? current.title
              : `YouVersion Bible ${versionId}`,
        },
    );
  };

  const reader = selectedVersion ? (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-3">
      <div className="mx-auto flex w-full max-w-[70ch] flex-1 flex-col">
        <BibleReader.Root
          versionId={selectedVersion.id}
          onVersionChange={handleReaderVersionChange}
          defaultLanguageId="en"
          defaultBook="JHN"
          defaultChapter="1"
          background="dark"
          showVerseNumbers
          verseActions="none"
        >
          <BibleReader.Toolbar border="bottom" />
          <BibleReader.Content />
        </BibleReader.Root>
      </div>
    </div>
  ) : null;

  const binding: YouVersionPanelBinding = {
    configured: true,
    selectedVersion,
    englishVersions,
    loading,
    error,
    onSelectVersion: setSelectedVersion,
    onRetry: () => {
      englishQuery.refetch();
    },
    reader,
  };

  return (
    <ScriptureBrowserPanelCore
      {...props}
      onTranslationChange={handleTranslationChange}
      youVersion={binding}
    />
  );
}

export default function ChurchYouVersionBiblePanel(
  props: ScriptureBrowserPanelProps,
) {
  const appKey = (import.meta.env.VITE_YOUVERSION_APP_KEY ?? "").trim();

  if (!appKey) {
    const unconfigured: YouVersionPanelBinding = {
      configured: false,
      selectedVersion: null,
      englishVersions: [],
      loading: false,
      error: null,
      onSelectVersion: () => {},
      onRetry: () => {},
      reader: null,
    };

    return <ScriptureBrowserPanelCore {...props} youVersion={unconfigured} />;
  }

  return (
    <YouVersionProvider
      appKey={appKey}
      theme="dark"
      includeAuth={false}
      appName="Lite Room Church Edition"
    >
      <YouVersionBibleBridge {...props} />
    </YouVersionProvider>
  );
}
