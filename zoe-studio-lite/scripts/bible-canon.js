/**
 * Canonical 66-book Protestant canon plus the chapter count for every book.
 *
 * Shared by the importer and the audit so both use the same definition of a
 * complete Bible.
 */

export const CANONICAL_BOOKS = [
  "Genesis", "Exodus", "Leviticus", "Numbers", "Deuteronomy", "Joshua",
  "Judges", "Ruth", "1 Samuel", "2 Samuel", "1 Kings", "2 Kings",
  "1 Chronicles", "2 Chronicles", "Ezra", "Nehemiah", "Esther", "Job",
  "Psalms", "Proverbs", "Ecclesiastes", "Song of Solomon", "Isaiah",
  "Jeremiah", "Lamentations", "Ezekiel", "Daniel", "Hosea", "Joel", "Amos",
  "Obadiah", "Jonah", "Micah", "Nahum", "Habakkuk", "Zephaniah", "Haggai",
  "Zechariah", "Malachi", "Matthew", "Mark", "Luke", "John", "Acts",
  "Romans", "1 Corinthians", "2 Corinthians", "Galatians", "Ephesians",
  "Philippians", "Colossians", "1 Thessalonians", "2 Thessalonians",
  "1 Timothy", "2 Timothy", "Titus", "Philemon", "Hebrews", "James",
  "1 Peter", "2 Peter", "1 John", "2 John", "3 John", "Jude", "Revelation",
];

export const CANONICAL_CHAPTERS = {
  Genesis: 50, Exodus: 40, Leviticus: 27, Numbers: 36, Deuteronomy: 34,
  Joshua: 24, Judges: 21, Ruth: 4, "1 Samuel": 31, "2 Samuel": 24,
  "1 Kings": 22, "2 Kings": 25, "1 Chronicles": 29, "2 Chronicles": 36,
  Ezra: 10, Nehemiah: 13, Esther: 10, Job: 42, Psalms: 150, Proverbs: 31,
  Ecclesiastes: 12, "Song of Solomon": 8, Isaiah: 66, Jeremiah: 52,
  Lamentations: 5, Ezekiel: 48, Daniel: 12, Hosea: 14, Joel: 3, Amos: 9,
  Obadiah: 1, Jonah: 4, Micah: 7, Nahum: 3, Habakkuk: 3, Zephaniah: 3,
  Haggai: 2, Zechariah: 14, Malachi: 4, Matthew: 28, Mark: 16, Luke: 24,
  John: 21, Acts: 28, Romans: 16, "1 Corinthians": 16, "2 Corinthians": 13,
  Galatians: 6, Ephesians: 6, Philippians: 4, Colossians: 4,
  "1 Thessalonians": 5, "2 Thessalonians": 3, "1 Timothy": 6,
  "2 Timothy": 4, Titus: 3, Philemon: 1, Hebrews: 13, James: 5,
  "1 Peter": 5, "2 Peter": 3, "1 John": 5, "2 John": 1, "3 John": 1,
  Jude: 1, Revelation: 22,
};

/** Verses every complete translation must contain with non-empty text. */
export const SPOT_CHECKS = [
  { book: "Genesis", chapter: 1, verse: 1 },
  { book: "1 Thessalonians", chapter: 1, verse: 1 },
  { book: "Song of Solomon", chapter: 1, verse: 1 },
  { book: "Revelation", chapter: 22, verse: 21 },
];

const CANONICAL_BY_KEY = new Map(
  CANONICAL_BOOKS.map((book) => [book.toLowerCase(), book]),
);

const BOOK_ALIASES = new Map([
  ["song", "Song of Solomon"],
  ["songs", "Song of Solomon"],
  ["song of songs", "Song of Solomon"],
  ["song of sol", "Song of Solomon"],
  ["song sol", "Song of Solomon"],
  ["song of solomon", "Song of Solomon"],
  ["the song of solomon", "Song of Solomon"],
  ["canticles", "Song of Solomon"],
  ["psalm", "Psalms"],
  ["revelation of john", "Revelation"],
  ["the revelation", "Revelation"],
  ["revelations", "Revelation"],
  ["acts of the apostles", "Acts"],
  ["the acts", "Acts"],
  ["deeds (act) of apostles", "Acts"],
  ["apocalypse (revelations) of john", "Revelation"],
  ["thessalonians", "1 Thessalonians"],
  ["first thessalonians", "1 Thessalonians"],
  ["second thessalonians", "2 Thessalonians"],
  ["first corinthians", "1 Corinthians"],
  ["second corinthians", "2 Corinthians"],
  ["first samuel", "1 Samuel"],
  ["second samuel", "2 Samuel"],
  ["first kings", "1 Kings"],
  ["second kings", "2 Kings"],
  ["first chronicles", "1 Chronicles"],
  ["second chronicles", "2 Chronicles"],
  ["first peter", "1 Peter"],
  ["second peter", "2 Peter"],
  ["first john", "1 John"],
  ["second john", "2 John"],
  ["third john", "3 John"],
  ["first timothy", "1 Timothy"],
  ["second timothy", "2 Timothy"],
  ["nehemiah.", "Nehemiah"],
  ["yochanan", "John"],
  ["1 yochanan", "1 John"],
  ["2 yochanan", "2 John"],
  ["3 yochanan", "3 John"],
  ["jacob", "James"],
  ["judah", "Jude"],
  ["hos", "Hosea"],
]);

function titleCase(value) {
  return value
    .toLowerCase()
    .replace(/\b([a-z])/g, (letter) => letter.toUpperCase())
    .replace(/\b([123])\b/g, "$1");
}

export function normalizeBookName(raw) {
  let name = String(raw ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\.$/, "")
    .trim();
  if (!name) return "";

  const ordinalPrefix = name.match(/^(1st|2nd|3rd)\s+(.+)$/i);
  if (ordinalPrefix) {
    const number = { "1st": "1", "2nd": "2", "3rd": "3" }[
      ordinalPrefix[1].toLowerCase()
    ];
    name = `${number} ${ordinalPrefix[2]}`;
  }

  // eBible editions sometimes prefix the definite article ("The Song Of
  // Solomon"). Try the raw, article-stripped, and title-cased keys.
  const candidates = [
    name.toLowerCase(),
    name.replace(/^the\s+/i, "").toLowerCase(),
  ];
  for (const key of candidates) {
    if (CANONICAL_BY_KEY.has(key)) return CANONICAL_BY_KEY.get(key);
    if (BOOK_ALIASES.has(key)) return BOOK_ALIASES.get(key);
  }

  name = titleCase(name);
  const titledKey = name.toLowerCase();
  if (CANONICAL_BY_KEY.has(titledKey)) return CANONICAL_BY_KEY.get(titledKey);
  if (BOOK_ALIASES.has(titledKey)) return BOOK_ALIASES.get(titledKey);

  const ordinal = name.match(/^(First|Second|Third)\s+(.+)$/i);
  if (ordinal) {
    const number = { first: "1", second: "2", third: "3" }[
      ordinal[1].toLowerCase()
    ];
    const candidate = `${number} ${ordinal[2]}`;
    const candidateKey = candidate.toLowerCase();
    if (CANONICAL_BY_KEY.has(candidateKey)) {
      return CANONICAL_BY_KEY.get(candidateKey);
    }
  }

  return name;
}

export function canonicalKey(book) {
  return normalizeBookName(book).toLowerCase();
}

export function isCanonicalBook(book) {
  return CANONICAL_BY_KEY.has(String(book ?? "").toLowerCase()) ||
    BOOK_ALIASES.has(String(book ?? "").trim().toLowerCase());
}

/**
 * Audit one translation. `db` is a better-sqlite3 database handle.
 */
export function auditTranslation(db, translationId) {
  const rows = db
    .prepare(
      `SELECT book, chapter, COUNT(*) AS verses
         FROM verses
        WHERE translation = ?
        GROUP BY book, chapter`,
    )
    .all(translationId);

  const presentBooks = new Map();
  const presentChapters = new Set();
  const extraBooks = new Set();

  for (const row of rows) {
    const canonical = normalizeBookName(row.book);
    const isCanonical = CANONICAL_BY_KEY.has(canonical.toLowerCase());
    if (!isCanonical) {
      extraBooks.add(canonical);
      continue;
    }
    presentBooks.set(
      canonical,
      (presentBooks.get(canonical) ?? 0) + row.verses,
    );
    presentChapters.add(`${canonical}|${row.chapter}`);
  }

  const missingBooks = CANONICAL_BOOKS.filter(
    (book) => !presentBooks.has(book),
  );
  const missingChapters = [];
  for (const book of CANONICAL_BOOKS) {
    const expected = CANONICAL_CHAPTERS[book];
    for (let chapter = 1; chapter <= expected; chapter += 1) {
      if (!presentChapters.has(`${book}|${chapter}`)) {
        missingChapters.push(`${book} ${chapter}`);
      }
    }
  }

  const spotFailures = [];
  for (const spot of SPOT_CHECKS) {
    const row = db
      .prepare(
        `SELECT text FROM verses
          WHERE translation = ? AND book = ? AND chapter = ? AND verse = ?`,
      )
      .get(translationId, spot.book, spot.chapter, spot.verse);
    if (!row || !String(row.text ?? "").trim()) {
      spotFailures.push(
        `${spot.book} ${spot.chapter}:${spot.verse}`,
      );
    }
  }

  const actualCount = rows.reduce((sum, row) => sum + row.verses, 0);
  const meta = db
    .prepare("SELECT verse_count FROM translations WHERE id = ?")
    .get(translationId);
  const metadataMatches = Number(meta?.verse_count ?? -1) === actualCount;
  const isComplete =
    missingBooks.length === 0 &&
    missingChapters.length === 0 &&
    spotFailures.length === 0;

  return {
    id: translationId,
    booksFound: presentBooks.size,
    missingBooks,
    missingChapters,
    spotFailures,
    extraBooks: [...extraBooks].sort(),
    verseCount: actualCount,
    metadataMatches,
    isComplete,
    pass: isComplete && metadataMatches,
  };
}

export function refreshTranslationCounts(db) {
  db.prepare(
    `UPDATE translations
        SET verse_count = (
          SELECT COUNT(*) FROM verses WHERE verses.translation = translations.id
        )`,
  ).run();
}

/**
 * Delete translations that do not contain the complete 66-book canon.
 * Returns the removed translations. Intended for the bundled database: every
 * edition shipped in the app must be a full Bible.
 */
export function pruneIncompleteTranslations(db) {
  const translations = db
    .prepare("SELECT id, name, short_name FROM translations ORDER BY id")
    .all();

  const audits = translations.map((translation) => ({
    translation,
    audit: auditTranslation(db, translation.id),
  }));
  // A stale verse_count is repaired by refreshTranslationCounts below; only a
  // translation that is genuinely missing books/chapters/spot verses is pruned.
  const incomplete = audits.filter(({ audit }) => !audit.isComplete);

  if (incomplete.length === 0) return [];

  const removeVerses = db.prepare("DELETE FROM verses WHERE translation = ?");
  const removeMeta = db.prepare("DELETE FROM translations WHERE id = ?");
  const run = db.transaction(() => {
    for (const { translation } of incomplete) {
      removeVerses.run(translation.id);
      removeMeta.run(translation.id);
    }
    refreshTranslationCounts(db);
  });
  run();

  return incomplete.map(({ translation, audit }) => ({
    id: translation.id,
    name: translation.name,
    shortName: translation.short_name,
    booksFound: audit.booksFound,
    missingBooks: audit.missingBooks,
  }));
}
