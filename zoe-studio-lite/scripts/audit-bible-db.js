#!/usr/bin/env node
/**
 * Audit every translation in bible.db against the 66-book Protestant canon.
 *
 * Usage:
 *   node scripts/audit-bible-db.js [--db PATH] [--fix] [--strict]
 *
 * --fix     normalize known book-name variants in place (First -> 1,
 *           uppercase -> title case, Song of Songs -> Song of Solomon, ...)
 * --strict  exit non-zero when a translation that is otherwise a full Bible
 *           is missing a canonical book
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, "..");
const defaultDbPath = path.join(
  projectRoot,
  "src-tauri",
  "resources",
  "bible.db",
);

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

const CANONICAL_BY_KEY = new Map(
  CANONICAL_BOOKS.map((book) => [book.toLowerCase(), book]),
);

const BOOK_ALIASES = new Map([
  ["song", "Song of Solomon"],
  ["song of songs", "Song of Solomon"],
  ["song of solomon", "Song of Solomon"],
  ["psalm", "Psalms"],
  ["revelation of john", "Revelation"],
  ["the revelation", "Revelation"],
  ["acts of the apostles", "Acts"],
  ["the acts", "Acts"],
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
  ["revelations", "Revelation"],
  ["yochanan", "John"],
  ["1 yochanan", "1 John"],
  ["2 yochanan", "2 John"],
  ["3 yochanan", "3 John"],
  ["jacob", "James"],
  ["judah", "Jude"],
  ["hos", "Hosea"],
  ["deeds (act) of apostles", "Acts"],
  ["apocalypse (revelations) of john", "Revelation"],
]);

function titleCase(value) {
  return value
    .toLowerCase()
    .replace(/\b([a-z])/g, (letter) => letter.toUpperCase())
    .replace(/\b([123])\b/g, "$1");
}

function normalizeBookName(raw) {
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

  const key = name.toLowerCase();
  if (CANONICAL_BY_KEY.has(key)) return CANONICAL_BY_KEY.get(key);
  if (BOOK_ALIASES.has(key)) return BOOK_ALIASES.get(key);

  // "1 THESSALONIANS", "NEHEMIAH", ... -> title case, then retry.
  name = titleCase(name);
  const titledKey = name.toLowerCase();
  if (CANONICAL_BY_KEY.has(titledKey)) return CANONICAL_BY_KEY.get(titledKey);
  if (BOOK_ALIASES.has(titledKey)) return BOOK_ALIASES.get(titledKey);

  // "First Corinthians" / "SECOND SAMUEL" -> numeric prefix.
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

function parseArgs(argv) {
  const options = {
    dbPath: defaultDbPath,
    fix: false,
    strict: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--db") {
      options.dbPath = path.resolve(projectRoot, argv[index + 1]);
      index += 1;
    } else if (arg === "--fix") {
      options.fix = true;
    } else if (arg === "--strict") {
      options.strict = true;
    }
  }
  return options;
}

function normalizeTranslationBooks(db) {
  const translations = db
    .prepare("SELECT id FROM translations ORDER BY id")
    .all();
  let updates = 0;

  for (const { id } of translations) {
    const rows = db
      .prepare(
        "SELECT book, COUNT(*) AS verses FROM verses WHERE translation = ? GROUP BY book",
      )
      .all(id);
    for (const row of rows) {
      const normalized = normalizeBookName(row.book);
      if (!normalized || normalized === row.book) continue;

      const collision = db
        .prepare(
          "SELECT COUNT(*) AS count FROM verses WHERE translation = ? AND book = ?",
        )
        .get(id, normalized).count;
      if (collision > 0) {
        // A few sources contain both "First X" and "1 X". Keep the canonical
        // rows and remove the duplicate variant so the unique index holds.
        db.prepare("DELETE FROM verses WHERE translation = ? AND book = ?").run(
          id,
          row.book,
        );
      } else {
        db.prepare(
          "UPDATE verses SET book = ? WHERE translation = ? AND book = ?",
        ).run(normalized, id, row.book);
      }
      updates += 1;
    }
  }

  db.prepare(
    "UPDATE translations SET verse_count = (SELECT COUNT(*) FROM verses WHERE verses.translation = translations.id)",
  ).run();
  return updates;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const db = new Database(options.dbPath, { readonly: !options.fix });

  if (options.fix) {
    const updates = db.transaction(() => normalizeTranslationBooks(db))();
    console.log(`Normalized ${updates} book-name groups.`);
  }

  const translations = db
    .prepare("SELECT id, name, short_name FROM translations ORDER BY id")
    .all();

  let complete = 0;
  let partial = 0;
  let brokenFull = 0;

  console.log(`\nAudit: ${options.dbPath}`);
  console.log(`Translations: ${translations.length}\n`);

  for (const translation of translations) {
    const counts = db
      .prepare(
        "SELECT book, COUNT(*) AS verses FROM verses WHERE translation = ? GROUP BY book",
      )
      .all(translation.id);
    const present = new Map();
    for (const row of counts) {
      const normalized = normalizeBookName(row.book);
      present.set(normalized, (present.get(normalized) ?? 0) + row.verses);
    }
    const missing = CANONICAL_BOOKS.filter((book) => !present.has(book));
    const extra = [...present.keys()].filter(
      (book) => !CANONICAL_BY_KEY.has(book.toLowerCase()),
    );
    const canonicalCount = CANONICAL_BOOKS.length - missing.length;
    const label = `${translation.short_name ?? translation.id} (${translation.id})`;

    if (missing.length === 0) {
      complete += 1;
      console.log(
        `OK    ${label.padEnd(28)} 66/66 canonical` +
          (extra.length ? `  +${extra.length} extra` : ""),
      );
    } else {
      partial += 1;
      const isNearComplete = canonicalCount >= 60;
      if (isNearComplete) brokenFull += 1;
      console.log(
        `MISS  ${label.padEnd(28)} ${canonicalCount}/66 canonical  missing: ${missing.join(", ")}`,
      );
      if (extra.length) {
        console.log(`      extras: ${extra.join(", ")}`);
      }
    }
  }

  console.log(
    `\nSummary: ${complete} complete, ${partial} partial/incomplete` +
      (brokenFull ? `, ${brokenFull} near-complete translations need fixing` : ""),
  );

  if (options.strict && brokenFull > 0) {
    process.exitCode = 1;
  }
  db.close();
}

main();
