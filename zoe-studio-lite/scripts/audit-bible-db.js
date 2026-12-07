#!/usr/bin/env node
/**
 * Strict integrity audit for every translation in bible.db.
 *
 * Checks, for each translation:
 *   - all 66 canonical books are present
 *   - every canonical chapter (Genesis 1..50, Psalms 1..150, ...) has verses
 *   - Genesis 1:1, 1 Thessalonians 1:1, Song of Solomon 1:1 and
 *     Revelation 22:21 exist with non-empty text
 *   - translations.verse_count matches the actual row count
 *
 * Usage:
 *   node scripts/audit-bible-db.js [--db PATH] [--fix] [--prune] [--strict]
 *
 * --fix     normalize known book-name variants in place
 * --prune   delete translations that are not complete 66-book Bibles
 * --strict  exit non-zero when any translation fails a check
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import {
  auditTranslation,
  CANONICAL_BOOKS,
  normalizeBookName,
  pruneIncompleteTranslations,
  refreshTranslationCounts,
} from "./bible-canon.js";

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

function parseArgs(argv) {
  const options = {
    dbPath: defaultDbPath,
    fix: false,
    prune: false,
    strict: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--db") {
      options.dbPath = path.resolve(projectRoot, argv[index + 1]);
      index += 1;
    } else if (arg === "--fix") {
      options.fix = true;
    } else if (arg === "--prune") {
      options.prune = true;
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

  refreshTranslationCounts(db);
  return updates;
}

function shortList(items, limit = 6) {
  if (items.length === 0) return "-";
  if (items.length <= limit) return items.join(", ");
  return `${items.slice(0, limit).join(", ")} +${items.length - limit} more`;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const db = new Database(options.dbPath, {
    readonly: !options.fix && !options.prune,
  });

  if (options.fix) {
    const updates = db.transaction(() => normalizeTranslationBooks(db))();
    console.log(`Normalized ${updates} book-name groups.`);
  }

  if (options.prune) {
    const removed = db.transaction(() => pruneIncompleteTranslations(db))();
    if (removed.length === 0) {
      console.log("Prune: every translation is already a complete Bible.");
    } else {
      console.log(`Prune: removed ${removed.length} incomplete translations:`);
      for (const translation of removed) {
        console.log(
          `  - ${translation.shortName ?? translation.id} (${translation.id}): ` +
            `${translation.booksFound}/66 books, missing ` +
            shortList(translation.missingBooks),
        );
      }
      db.exec("VACUUM");
      console.log("Prune: vacuumed the database to reclaim disk space.");
    }
  }

  const translations = db
    .prepare(
      `SELECT id, name, COALESCE(short_name, id) AS short_name
         FROM translations
        ORDER BY id`,
    )
    .all();

  const audits = translations.map((translation) => ({
    translation,
    audit: auditTranslation(db, translation.id),
  }));

  const label = (translation) =>
    `${translation.short_name} (${translation.id})`;
  const nameWidth = Math.max(
    12,
    ...audits.map(({ translation }) => label(translation).length),
  );

  console.log(`\nAudit: ${options.dbPath}`);
  console.log(`Translations: ${translations.length}\n`);
  console.log(
    "Translation".padEnd(nameWidth) +
      "  Books   Missing Books        Chaps  Spots  Verses   Status",
  );
  console.log(
    "-".repeat(nameWidth) +
      "  ------  -------------------  -----  -----  -------  ------",
  );

  let passed = 0;
  let failed = 0;
  for (const { translation, audit } of audits) {
    if (audit.pass) {
      passed += 1;
    } else {
      failed += 1;
    }
    const missingChapters = audit.missingChapters.length
      ? `${audit.missingChapters.length}`
      : "-";
    const spots = `${4 - audit.spotFailures.length}/4`;
    console.log(
      label(translation).padEnd(nameWidth) +
        `  ${String(audit.booksFound).padStart(2)}/66  ` +
        `${String(audit.missingBooks.length || "-").padEnd(19)}  ` +
        `${missingChapters.padStart(5)}  ` +
        `${spots.padStart(5)}  ` +
        `${String(audit.verseCount).padStart(7)}  ` +
        `${audit.pass ? "PASS" : "FAIL"}`,
    );
  }

  const failures = audits.filter(({ audit }) => !audit.pass);
  if (failures.length) {
    console.log("\nFailure details:");
    for (const { translation, audit } of failures) {
      console.log(`\n${label(translation)}`);
      if (audit.missingBooks.length) {
        console.log(`  missing books: ${audit.missingBooks.join(", ")}`);
      }
      if (audit.missingChapters.length) {
        console.log(
          `  missing chapters: ${shortList(audit.missingChapters, 12)}`,
        );
      }
      if (audit.spotFailures.length) {
        console.log(`  failed spot checks: ${audit.spotFailures.join(", ")}`);
      }
      if (!audit.metadataMatches) {
        console.log("  translations.verse_count does not match actual rows");
      }
      if (audit.extraBooks.length) {
        console.log(`  extra books: ${shortList(audit.extraBooks, 12)}`);
      }
    }
  }

  console.log(
    `\nSummary: ${passed} PASS, ${failed} FAIL` +
      (failed ? " — incomplete editions must not ship in the app" : ""),
  );

  if (options.strict && failed > 0) {
    process.exitCode = 1;
  }
  db.close();
}

main();
