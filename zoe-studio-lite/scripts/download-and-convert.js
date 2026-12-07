import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Transform } from "node:stream";
import {
  pruneIncompleteTranslations,
  refreshTranslationCounts,
} from "./bible-canon.js";

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");
const unzipper = require("unzipper");
const sax = require("sax");

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, "..");
const listPath = path.join(
  projectRoot,
  "src",
  "data",
  "ebible-translations.json",
);
const defaultDbPath = path.join(
  projectRoot,
  "src-tauri",
  "resources",
  "bible.db",
);

const FALLBACK_BOOK_NAMES = {
  GEN: "Genesis",
  EXO: "Exodus",
  LEV: "Leviticus",
  NUM: "Numbers",
  DEU: "Deuteronomy",
  JOS: "Joshua",
  JDG: "Judges",
  RUT: "Ruth",
  "1SA": "1 Samuel",
  "2SA": "2 Samuel",
  "1KI": "1 Kings",
  "2KI": "2 Kings",
  "1CH": "1 Chronicles",
  "2CH": "2 Chronicles",
  EZR: "Ezra",
  NEH: "Nehemiah",
  EST: "Esther",
  JOB: "Job",
  PSA: "Psalms",
  PRO: "Proverbs",
  ECC: "Ecclesiastes",
  SNG: "Song of Solomon",
  ISA: "Isaiah",
  JER: "Jeremiah",
  LAM: "Lamentations",
  EZK: "Ezekiel",
  DAN: "Daniel",
  HOS: "Hosea",
  JOL: "Joel",
  AMO: "Amos",
  OBA: "Obadiah",
  JON: "Jonah",
  MIC: "Micah",
  NAM: "Nahum",
  HAB: "Habakkuk",
  ZEP: "Zephaniah",
  HAG: "Haggai",
  ZEC: "Zechariah",
  MAL: "Malachi",
  MAT: "Matthew",
  MRK: "Mark",
  LUK: "Luke",
  JHN: "John",
  ACT: "Acts",
  ROM: "Romans",
  "1CO": "1 Corinthians",
  "2CO": "2 Corinthians",
  GAL: "Galatians",
  EPH: "Ephesians",
  PHP: "Philippians",
  COL: "Colossians",
  "1TH": "1 Thessalonians",
  "2TH": "2 Thessalonians",
  "1TI": "1 Timothy",
  "2TI": "2 Timothy",
  TIT: "Titus",
  PHM: "Philemon",
  HEB: "Hebrews",
  JAS: "James",
  "1PE": "1 Peter",
  "2PE": "2 Peter",
  "1JN": "1 John",
  "2JN": "2 John",
  "3JN": "3 John",
  JUD: "Jude",
  REV: "Revelation",
  TOB: "Tobit",
  JDT: "Judith",
  ESG: "Esther (Greek)",
  WIS: "Wisdom",
  SIR: "Sirach",
  BAR: "Baruch",
  LJE: "Letter of Jeremiah",
  S3Y: "Song of the Three",
  SUS: "Susanna",
  BEL: "Bel and the Dragon",
  "1MA": "1 Maccabees",
  "2MA": "2 Maccabees",
  "1ES": "1 Esdras",
  "2ES": "2 Esdras",
  MAN: "Prayer of Manasseh",
  "3MA": "3 Maccabees",
  "4MA": "4 Maccabees",
  DAG: "Daniel (Greek)",
  PS2: "Psalms 151",
};

const VERSES_SCHEMA = `
  CREATE TABLE verses (
    id INTEGER PRIMARY KEY,
    translation TEXT NOT NULL,
    book TEXT NOT NULL,
    chapter INTEGER NOT NULL,
    verse INTEGER NOT NULL,
    text TEXT NOT NULL
  );

  CREATE TABLE translations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    short_name TEXT,
    language TEXT,
    verse_count INTEGER NOT NULL DEFAULT 0,
    installed_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
`;

function parseArgs(argv) {
  const options = {
    dbPath: defaultDbPath,
    only: null,
    limit: null,
    keepZips: false,
    keepPartial: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--db") {
      options.dbPath = path.resolve(projectRoot, argv[index + 1]);
      index += 1;
    } else if (arg === "--only") {
      options.only = new Set(
        (argv[index + 1] ?? "")
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean),
      );
      index += 1;
    } else if (arg === "--limit") {
      options.limit = Number(argv[index + 1]);
      index += 1;
    } else if (arg === "--keep-zips") {
      options.keepZips = true;
    } else if (arg === "--keep-partial") {
      options.keepPartial = true;
    }
  }

  return options;
}

function decodeEntities(value) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
}

function titleCaseBook(value) {
  return String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .replace(/\b([a-z])/g, (letter) => letter.toUpperCase());
}

function normalizeText(value) {
  return value
    .replace(/\u00b6/g, " ")
    .replace(/\u00a0/g, " ")
    .replace(/[\t\r\n]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .trim();
}

function leadingNumber(value) {
  const match = String(value ?? "").match(/\d+/);
  return match ? Number(match[0]) : 0;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function downloadFile(url, destination) {
  let lastError = null;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { "User-Agent": "ZoeStudioLite/0.1" },
        signal: AbortSignal.timeout(180000),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      await fs.promises.writeFile(destination, buffer);
      return buffer.length;
    } catch (error) {
      lastError = error;
      if (attempt < 3) {
        console.warn(
          `  retry ${attempt}/3 after ${error.message ?? error}`,
        );
        await sleep(1500 * attempt);
      }
    }
  }

  throw new Error(
    `Could not download ${url}: ${lastError?.message ?? lastError}`,
  );
}

async function readBookNames(directory) {
  const entry = directory.files.find((file) =>
    /BookNames\.xml$/i.test(file.path),
  );
  if (!entry) return {};

  const xml = (await entry.buffer()).toString("utf8");
  const names = {};
  const pattern = /<book\s+[^>]*code="([^"]+)"[^>]*short="([^"]+)"/g;
  for (const match of xml.matchAll(pattern)) {
    names[match[1].toUpperCase()] = decodeEntities(match[2]).trim();
  }
  return names;
}

function findUsfxEntry(directory, translationId) {
  const preferred = directory.files.find((file) =>
    file.path.toLowerCase().endsWith("_usfx.xml"),
  );
  if (preferred) return preferred;

  return directory.files.find(
    (file) =>
      /\.xml$/i.test(file.path) &&
      !/BookNames|metadata|Vernacular|Parms/i.test(file.path),
  );
}

function createBomStripper() {
  let first = true;
  return new Transform({
    transform(chunk, _encoding, callback) {
      let output = chunk;
      if (first) {
        first = false;
        if (
          output.length >= 3 &&
          output[0] === 0xef &&
          output[1] === 0xbb &&
          output[2] === 0xbf
        ) {
          output = output.subarray(3);
        }
      }
      callback(null, output);
    },
  });
}

async function parseUsfxStream(stream, bookNames, onVerse) {
  const parser = sax.createStream(true, {
    lowercase: false,
    trim: false,
    normalize: false,
    position: false,
  });

  let currentBook = null;
  let currentChapter = 0;
  let inVerse = false;
  let verseNumber = 0;
  let skipDepth = 0;
  let parts = [];
  let verseCount = 0;

  const flush = () => {
    if (!inVerse) return;
    const text = normalizeText(parts.join(" "));
    if (text && currentBook && currentChapter > 0 && verseNumber > 0) {
      onVerse(currentBook, currentChapter, verseNumber, text);
      verseCount += 1;
    }
    inVerse = false;
    parts = [];
  };

  parser.on("opentag", (node) => {
    const name = node.name;

    if (name === "f" || name === "x" || name === "note") {
      skipDepth += 1;
      return;
    }
    if (skipDepth > 0) return;

    if (name === "book") {
      flush();
      const code = String(node.attributes.id ?? "").toUpperCase();
      // Use the canonical code table first. Some BookNames.xml files contain
      // "First Corinthians", "Thessalonians" or all-caps labels, which split
      // the same canonical book into multiple rows.
      currentBook =
        FALLBACK_BOOK_NAMES[code] ||
        titleCaseBook(bookNames[code] || code) ||
        null;
    } else if (name === "c") {
      flush();
      currentChapter = leadingNumber(node.attributes.id);
    } else if (name === "v") {
      flush();
      inVerse = true;
      verseNumber = leadingNumber(node.attributes.id);
      parts = [];
    } else if (name === "ve") {
      flush();
    }
  });

  parser.on("closetag", (name) => {
    if (name === "f" || name === "x" || name === "note") {
      if (skipDepth > 0) skipDepth -= 1;
    }
    // Do not flush on </v>: standard USFX opens a verse with <v .../> and
    // closes it with a separate <ve/>.  Flushing here would end self-closing
    // verses before their text arrives.
  });

  parser.on("text", (text) => {
    if (inVerse && skipDepth === 0) {
      parts.push(text);
    }
  });

  await new Promise((resolve, reject) => {
    parser.on("end", resolve);
    parser.on("error", reject);
    stream.pipe(createBomStripper()).pipe(parser);
  });

  flush();
  return verseCount;
}

async function convertTranslation(translation, db, insertVerse, insertMeta, tempDir) {
  const zipPath = path.join(tempDir, `${translation.translationId}_usfx.zip`);
  const size = await downloadFile(translation.usfxUrl, zipPath);
  console.log(
    `  downloaded ${(size / 1024 / 1024).toFixed(1)} MB`,
  );

  const directory = await unzipper.Open.file(zipPath);
  const bookNames = await readBookNames(directory);
  const entry = findUsfxEntry(directory, translation.translationId);
  if (!entry) {
    throw new Error("No USFX XML file found in the archive");
  }

  db.exec("BEGIN");
  try {
    const verseCount = await parseUsfxStream(
      entry.stream(),
      bookNames,
      (book, chapter, verse, text) => {
        insertVerse.run(
          translation.translationId,
          book,
          chapter,
          verse,
          text,
        );
      },
    );

    insertMeta.run(
      translation.translationId,
      translation.name,
      translation.shortName,
      "English",
      verseCount,
      new Date().toISOString(),
    );
    db.exec("COMMIT");
    return verseCount;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    if (!process.env.ZOE_KEEP_ZIPS) {
      fs.rmSync(zipPath, { force: true });
    }
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const translations = JSON.parse(fs.readFileSync(listPath, "utf8"));

  let selected = translations;
  if (options.only) {
    selected = selected.filter((translation) =>
      options.only.has(translation.translationId),
    );
  }
  if (Number.isFinite(options.limit) && options.limit > 0) {
    selected = selected.slice(0, options.limit);
  }

  if (selected.length === 0) {
    throw new Error("No translations selected");
  }

  fs.mkdirSync(path.dirname(options.dbPath), { recursive: true });
  fs.rmSync(options.dbPath, { force: true });

  const db = new Database(options.dbPath);
  db.pragma("journal_mode = DELETE");
  db.pragma("synchronous = OFF");
  db.exec(VERSES_SCHEMA);

  const insertVerse = db.prepare(`
    INSERT INTO verses (translation, book, chapter, verse, text)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insertMeta = db.prepare(`
    INSERT OR REPLACE INTO translations
      (id, name, short_name, language, verse_count, installed_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "zoe-ebible-"));
  let completed = 0;
  let failed = 0;
  let totalVerses = 0;

  for (let index = 0; index < selected.length; index += 1) {
    const translation = selected[index];
    const label = `${translation.shortName} (${translation.translationId})`;
    console.log(
      `[${index + 1}/${selected.length}] Downloading ${label} ...`,
    );

    try {
      const verseCount = await convertTranslation(
        translation,
        db,
        insertVerse,
        insertMeta,
        tempDir,
      );
      completed += 1;
      totalVerses += verseCount;
      console.log(
        `[${index + 1}/${selected.length}] ${translation.shortName}: ${verseCount.toLocaleString()} verses`,
      );
    } catch (error) {
      failed += 1;
      console.warn(
        `[${index + 1}/${selected.length}] ${translation.shortName} failed: ${
          error.message ?? error
        }`,
      );
    }
  }

  fs.rmSync(tempDir, { recursive: true, force: true });

  // A few apocryphal books contain repeated USFM verse identifiers.  Keep the
  // first row for each reference so the unique index and the app's queries are
  // stable, then refresh the metadata counts.
  console.log("Removing duplicate verse rows ...");
  db.exec(`
    DROP TABLE IF EXISTS keep_verse_ids;
    CREATE TABLE keep_verse_ids (id INTEGER PRIMARY KEY);
    INSERT INTO keep_verse_ids (id)
      SELECT MIN(id) FROM verses GROUP BY translation, book, chapter, verse;
    DELETE FROM verses WHERE id NOT IN (SELECT id FROM keep_verse_ids);
    DROP TABLE keep_verse_ids;
    UPDATE translations SET verse_count = (
      SELECT COUNT(*) FROM verses WHERE verses.translation = translations.id
    );
  `);

  // Only full 66-book Bibles belong in the shipped database. eBible also
  // distributes partial editions (OT-only, NT-only, Torah-only, ...); keeping
  // them makes the translation picker advertise books the edition cannot show.
  if (options.keepPartial) {
    console.log("Keeping partial translations (--keep-partial).");
  } else {
    const removed = db.transaction(() => pruneIncompleteTranslations(db))();
    if (removed.length === 0) {
      console.log("All translations contain the complete 66-book canon.");
    } else {
      console.log(
        `Removed ${removed.length} incomplete translations: ` +
          removed
            .map(
              (translation) =>
                `${translation.shortName ?? translation.id} ` +
                `(${translation.booksFound}/66)`,
            )
            .join(", "),
      );
    }
    refreshTranslationCounts(db);
    db.exec("VACUUM");
    db.pragma("optimize");
  }

  console.log("Creating indexes ...");
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_verses_reference
      ON verses (translation, book, chapter, verse);
    CREATE INDEX IF NOT EXISTS idx_verses_lookup
      ON verses (book, chapter, verse);
    CREATE INDEX IF NOT EXISTS idx_translations_name
      ON translations (short_name, name);
  `);
  db.pragma("optimize");

  const finalCount = db
    .prepare("SELECT COUNT(*) AS count FROM verses")
    .get().count;
  db.close();

  const stats = fs.statSync(options.dbPath);
  console.log("");
  console.log(
    `Done. ${completed} translations, ${finalCount.toLocaleString()} verses` +
      (failed > 0 ? ` (${failed} failed)` : ""),
  );
  console.log(
    `Database: ${path.relative(projectRoot, options.dbPath)} (${(
      stats.size /
      1024 /
      1024
    ).toFixed(1)} MB)`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
