import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import Database from "@tauri-apps/plugin-sql";
import {
  normalizeBook,
  parseReference,
  SEED_TRANSLATION,
  type ParsedReference,
  type Verse,
} from "@/data/bible";

export type BibleSource = "sqlite" | "local";
export type BibleStatus = "loading" | "ready" | "error";

type VerseRow = {
  book: string;
  chapter: number;
  verse: number;
  text: string;
};

export type SearchOutcome = {
  kind: "verse" | "chapter" | "text" | "empty";
  verses: Verse[];
  reference: ParsedReference | null;
};

export type SmartSearchMatchKind =
  | "direct"
  | "semantic"
  | "missing"
  | "empty";

export type SmartSearchResult = {
  kind: SmartSearchMatchKind;
  book: string;
  chapter: number;
  verse: number | null;
  reference: string;
  verses: Verse[];
  missingVerse: number | null;
};

type RawSmartSearchResult = Omit<SmartSearchResult, "verses"> & {
  verses: VerseRow[];
};

const DB_URL = "sqlite:bible.db";

let connection: Promise<Database> | null = null;

const toVerse = (row: VerseRow): Verse => ({
  id: `${row.book.toLowerCase().replace(/\s+/g, "-")}-${row.chapter}-${row.verse}`,
  book: row.book,
  chapter: row.chapter,
  verse: row.verse,
  text: row.text,
});

async function connect(): Promise<Database> {
  if (!connection) {
    connection = (async () => {
      await invoke("prepare_bible_database");
      return Database.load(DB_URL, { autoCreate: false });
    })().catch((error) => {
      connection = null;
      throw error;
    });
  }

  return connection;
}

async function queryChapter(
  db: Database,
  translationId: string,
  book: string,
  chapter: number,
): Promise<Verse[]> {
  const rows = await db.select<VerseRow[]>(
    `SELECT book, chapter, verse, text
       FROM verses
      WHERE translation = $1 AND book = $2 COLLATE NOCASE AND chapter = $3
      ORDER BY verse`,
    [translationId, normalizeBook(book), chapter],
  );

  return rows.map(toVerse);
}

async function queryVerse(
  db: Database,
  translationId: string,
  book: string,
  chapter: number,
  verse: number,
): Promise<Verse | null> {
  const rows = await db.select<VerseRow[]>(
    `SELECT book, chapter, verse, text
       FROM verses
      WHERE translation = $1 AND book = $2 COLLATE NOCASE
        AND chapter = $3 AND verse = $4
      LIMIT 1`,
    [translationId, normalizeBook(book), chapter, verse],
  );

  return rows.length > 0 ? toVerse(rows[0]) : null;
}

async function queryText(
  db: Database,
  translationId: string,
  query: string,
): Promise<Verse[]> {
  const needle = `%${query.trim()}%`;
  const rows = await db.select<VerseRow[]>(
    `SELECT book, chapter, verse, text
       FROM verses
      WHERE translation = $1
        AND (text LIKE $2 COLLATE NOCASE OR book LIKE $2 COLLATE NOCASE)
      ORDER BY book, chapter, verse
      LIMIT 50`,
    [translationId, needle],
  );

  return rows.map(toVerse);
}

export function useBible(
  initialBook = "Genesis",
  initialChapter = 1,
  initialTranslation = SEED_TRANSLATION,
) {
  const dbRef = useRef<Database | null>(null);
  const translationId = initialTranslation;
  const [verses, setVerses] = useState<Verse[]>([]);
  const [status, setStatus] = useState<BibleStatus>("loading");
  const [source, setSource] = useState<BibleSource>("local");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const boot = async () => {
      if (!isTauri()) {
        setStatus("ready");
        setSource("local");
        return;
      }

      try {
        const db = await connect();
        const rows = await queryChapter(
          db,
          translationId,
          initialBook,
          initialChapter,
        );
        if (cancelled) return;

        dbRef.current = db;
        setVerses(rows);
        setSource("sqlite");
        setStatus("ready");
      } catch (reason) {
        if (cancelled) return;
        dbRef.current = null;
        setSource("local");
        setStatus("error");
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    };

    void boot();

    return () => {
      cancelled = true;
    };
    // Load the initial chapter once.  Translation changes are handled through
    // `loadChapterForTranslation` so the current chapter and verse are kept.
  }, [initialBook, initialChapter]);

  const loadChapterForTranslation = useCallback(
    async (
      selectedTranslation: string,
      book: string,
      chapter: number,
    ): Promise<Verse[]> => {
      const db = dbRef.current;
      if (!db) {
        setVerses([]);
        return [];
      }

      try {
        const rows = await queryChapter(db, selectedTranslation, book, chapter);
        setVerses(rows);
        return rows;
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        setVerses([]);
        return [];
      }
    },
    [],
  );

  const findVerseForTranslation = useCallback(
    async (
      selectedTranslation: string,
      book: string,
      chapter: number,
      verse: number,
    ): Promise<Verse | null> => {
      const db = dbRef.current;
      if (!db) return null;

      try {
        return await queryVerse(
          db,
          selectedTranslation,
          book,
          chapter,
          verse,
        );
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        return null;
      }
    },
    [],
  );

  const loadChapter = useCallback(
    async (book: string, chapter: number): Promise<Verse[]> =>
      loadChapterForTranslation(translationId, book, chapter),
    [translationId, loadChapterForTranslation],
  );

  const findVerse = useCallback(
    async (
      book: string,
      chapter: number,
      verse: number,
    ): Promise<Verse | null> =>
      findVerseForTranslation(translationId, book, chapter, verse),
    [translationId, findVerseForTranslation],
  );

  const smartSearch = useCallback(
    async (input: string): Promise<SmartSearchResult | null> => {
      const query = input.trim();
      if (!query) return null;
      if (!isTauri()) return null;

      try {
        const result = await invoke<RawSmartSearchResult>("smart_search", {
          query,
          translation: translationId,
        });
        return {
          ...result,
          verses: result.verses.map(toVerse),
        };
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        return null;
      }
    },
    [translationId],
  );

  const search = useCallback(
    async (input: string): Promise<SearchOutcome> => {
      const query = input.trim();
      if (!query) {
        return { kind: "empty", verses: [], reference: null };
      }

      const parsed = parseReference(query);
      if (parsed) {
        if (parsed.verse != null) {
          const found = await findVerseForTranslation(
            translationId,
            parsed.book,
            parsed.chapter,
            parsed.verse,
          );
          return {
            kind: found ? "verse" : "empty",
            verses: found ? [found] : [],
            reference: parsed,
          };
        }

        const chapter = await loadChapterForTranslation(
          translationId,
          parsed.book,
          parsed.chapter,
        );
        return {
          kind: chapter.length > 0 ? "chapter" : "empty",
          verses: chapter,
          reference: parsed,
        };
      }

      const db = dbRef.current;
      if (!db) {
        return { kind: "text", verses: [], reference: null };
      }

      try {
        return {
          kind: "text",
          verses: await queryText(db, translationId, query),
          reference: null,
        };
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        return { kind: "text", verses: [], reference: null };
      }
    },
    [translationId, findVerseForTranslation, loadChapterForTranslation],
  );

  return {
    verses,
    status,
    source,
    error,
    translation: translationId,
    loadChapter,
    loadChapterForTranslation,
    findVerse,
    findVerseForTranslation,
    search,
    smartSearch,
  };
}
