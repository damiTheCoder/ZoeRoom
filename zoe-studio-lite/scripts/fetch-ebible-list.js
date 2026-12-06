import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CSV_URL = "https://ebible.org/Scriptures/translations.csv";
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, "..");
const outputPath = path.join(
  projectRoot,
  "src",
  "data",
  "ebible-translations.json",
);

// These public-domain editions must remain in the bundled library even if
// eBible's CSV flags change.
const REQUIRED_TRANSLATIONS = new Set([
  "engwebp", // World English Bible
  "eng-rv", // Revised Version
  "engylt", // Young's Literal Translation
  "engDBY", // Darby Translation
  "eng-asv", // American Standard Version
]);

const SHORT_NAMES = {
  "eng-kjv2006": "KJV",
  "eng-kjv": "KJVA",
  "eng-asv": "ASV",
  engasvbt: "ASVBT",
  engBBE: "BBE",
  engDBY: "DARBY",
  engylt: "YLT",
  engwebp: "WEB",
  "eng-web": "WEB-CL",
  engwebu: "WEBU",
  engwebpb: "WEBBE",
  engwebbe: "WEBBE-DC",
  "eng-web-c": "WEBC",
  engoebus: "OEB",
  engoebcw: "OEB-CW",
  engbsb: "BSB",
  enggnv: "GNV",
  engjps: "JPS",
  "eng-rv": "RV",
  engDRA: "DRA",
  engwmb: "WMB",
  engwmbb: "WMBBE",
  engwebster: "WEBSTER",
  engtnt: "TNT",
  "eng-Brenton": "BRENTON",
  "eng-lxx2012": "LXX",
  "eng-uk-lxx2012": "LXX-UK",
  engmet: "MET",
  engmsb: "MSB",
  engnoy: "NOYES",
  engoke: "ONKELOS",
  engourb: "OURB",
  engULB: "ULB",
  engfbv: "FBV",
  "eng-glw": "GLW",
  engemtv: "EMTV",
  engf35: "F35",
  englee: "LEESER",
  englsv: "LSV",
  engnet: "NET",
  engojb: "OJB",
  engPEV: "PEV",
  "eng-t4t": "T4T",
  engtcent: "TCENT",
  engwyc2017: "WYC17",
  engwyc2018: "WYC18",
  engWycliffe: "WYC",
  engkjvcpb: "KJVCPB",
  engmb: "MB",
};

function decodeEntities(value) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];

    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }

  if (field || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  if (rows.length === 0) return [];

  const header = rows
    .shift()
    .map((name) => name.replace(/^\uFEFF/, "").trim());

  return rows
    .filter((values) => values.length > 1)
    .map((values) =>
      Object.fromEntries(header.map((name, index) => [name, values[index] ?? ""])),
    );
}

function shortNameFor(translationId) {
  if (SHORT_NAMES[translationId]) return SHORT_NAMES[translationId];
  const base = translationId
    .replace(/^eng[-_]?/i, "")
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase();
  return (base || translationId).slice(0, 12);
}

async function main() {
  console.log(`Fetching ${CSV_URL} ...`);
  const response = await fetch(CSV_URL, {
    headers: { "User-Agent": "ZoeStudioLite/0.1" },
    signal: AbortSignal.timeout(60000),
  });

  if (!response.ok) {
    throw new Error(`eBible list returned HTTP ${response.status}`);
  }

  const csv = await response.text();
  const rows = parseCsv(csv);
  const translations = [];
  const seen = new Set();

  for (const row of rows) {
    const translationId = (row.translationId ?? "").trim();
    const language = (row.languageNameInEnglish || row.languageName || "")
      .trim()
      .toLowerCase();
    const redistributable =
      (row.Redistributable ?? "").trim().toLowerCase() === "true";
    const downloadable =
      (row.downloadable ?? "").trim().toLowerCase() === "true";

    if (!translationId || language !== "english") continue;
    const required = REQUIRED_TRANSLATIONS.has(translationId);
    if (!required && (!redistributable || !downloadable)) continue;
    if (seen.has(translationId)) continue;

    seen.add(translationId);
    const name = decodeEntities(
      row.title || row.shortTitle || translationId,
    ).trim();

    translations.push({
      translationId,
      name,
      shortName: shortNameFor(translationId),
      language: "English",
      copyright: decodeEntities(row.Copyright ?? "").trim(),
      redistributable,
      usfxUrl: `https://ebible.org/Scriptures/${translationId}_usfx.zip`,
    });
  }

  translations.sort(
    (a, b) =>
      a.shortName.localeCompare(b.shortName) ||
      a.name.localeCompare(b.name),
  );

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(translations, null, 2)}\n`);

  const publicDomain = translations.filter((translation) =>
    /public domain/i.test(translation.copyright),
  ).length;

  console.log(
    `Saved ${translations.length} English redistributable translations ` +
      `(${publicDomain} public domain) to ${path.relative(projectRoot, outputPath)}`,
  );
  for (const translation of translations.slice(0, 12)) {
    console.log(`  ${translation.shortName.padEnd(12)} ${translation.name}`);
  }
  if (translations.length > 12) {
    console.log(`  … and ${translations.length - 12} more`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
