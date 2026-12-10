export type Translation = string;

/** MIME type used when a verse is dragged from the browser into the queue. */
export const VERSE_DRAG_MIME = "application/x-zoe-verse";

export type Verse = {
  id: string;
  book: string;
  chapter: number;
  verse: number;
  text: string;
  /** Legacy placeholder state; detections now arrive with text already set. */
  loading?: boolean;
};

export type DetectionSource =
  | "muse"
  | "qwen"
  | "sensevoice"
  | "paraphrase"
  | "streaming";

export type Detection = Verse & {
  confidence: number;
  detectedAt: string;
  source?: DetectionSource;
  kind?: string;
  matchedText?: string;
  reference?: string;
  raw?: string;
};

export type TranscriptChunk = {
  id: string;
  time: string;
  text: string;
  settled: boolean;
};

export type TranscriptHighlight = {
  id: string;
  text: string;
  kind: "direct" | "paraphrase";
  expiresAt: number;
};

export type ParsedReference = {
  book: string;
  chapter: number;
  verse?: number;
};

/**
 * The bundled eBible database uses the eBible translation id.  The King James
 * (Authorized) Version is the default until the installed library loads.
 */
export const SEED_TRANSLATION = "eng-kjv2006";

export const formatReference = (verse: Verse, translation?: Translation) => {
  const reference = `${verse.book.toUpperCase()} ${verse.chapter}:${verse.verse}`;
  return translation ? `${reference} (${translation})` : reference;
};

export const chapterLabel = (book: string, chapter: number) =>
  `${book} ${chapter}`;

const BOOK_ALIASES: Record<string, string> = {
  gen: "Genesis",
  genesis: "Genesis",
  ex: "Exodus",
  exod: "Exodus",
  exodus: "Exodus",
  ps: "Psalms",
  psa: "Psalms",
  psalm: "Psalms",
  psalms: "Psalms",
  jn: "John",
  jhn: "John",
  john: "John",
  mt: "Matthew",
  matt: "Matthew",
  matthew: "Matthew",
  mk: "Mark",
  mrk: "Mark",
  mark: "Mark",
  lk: "Luke",
  luk: "Luke",
  luke: "Luke",
  acts: "Acts",
  rom: "Romans",
  romans: "Romans",
  "1co": "1 Corinthians",
  "1 cor": "1 Corinthians",
  "1 corinthians": "1 Corinthians",
  "2co": "2 Corinthians",
  "2 cor": "2 Corinthians",
  "2 corinthians": "2 Corinthians",
  gal: "Galatians",
  eph: "Ephesians",
  php: "Philippians",
  phil: "Philippians",
  philippians: "Philippians",
  col: "Colossians",
  "1th": "1 Thessalonians",
  "1 th": "1 Thessalonians",
  "1 thes": "1 Thessalonians",
  "1 thess": "1 Thessalonians",
  "1 thessalonians": "1 Thessalonians",
  "2th": "2 Thessalonians",
  "2 th": "2 Thessalonians",
  "2 thes": "2 Thessalonians",
  "2 thess": "2 Thessalonians",
  "2 thessalonians": "2 Thessalonians",
  "1ti": "1 Timothy",
  "1 tim": "1 Timothy",
  "1 timothy": "1 Timothy",
  "2ti": "2 Timothy",
  "2 tim": "2 Timothy",
  "2 timothy": "2 Timothy",
  tit: "Titus",
  phm: "Philemon",
  phlm: "Philemon",
  phile: "Philemon",
  philem: "Philemon",
  philemon: "Philemon",
  heb: "Hebrews",
  jas: "James",
  james: "James",
  "1pe": "1 Peter",
  "1 pet": "1 Peter",
  "1 peter": "1 Peter",
  "2pe": "2 Peter",
  "2 pet": "2 Peter",
  "2 peter": "2 Peter",
  "1jn": "1 John",
  "1 jn": "1 John",
  "1 john": "1 John",
  "2jn": "2 John",
  "2 jn": "2 John",
  "2 john": "2 John",
  "3jn": "3 John",
  "3 jn": "3 John",
  "3 john": "3 John",
  jud: "Jude",
  jude: "Jude",
  rev: "Revelation",
  revelation: "Revelation",
  "song of sol": "Song of Solomon",
  "song of solomon": "Song of Solomon",
  "song of songs": "Song of Solomon",
  song: "Song of Solomon",
  songs: "Song of Solomon",
};

export const normalizeBook = (input: string) => {
  const key = input
    .trim()
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s+/g, " ");

  if (BOOK_ALIASES[key]) return BOOK_ALIASES[key];

  return input
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
};

export const parseReference = (input: string): ParsedReference | null => {
  const match = input
    .trim()
    .match(/^(.+?)\s+(\d{1,3})(?:\s*:\s*(\d{1,3}))?$/);

  if (!match) return null;

  const book = normalizeBook(match[1]);
  const chapter = Number(match[2]);
  const verse = match[3] ? Number(match[3]) : undefined;

  if (!book || !Number.isFinite(chapter)) return null;

  return { book, chapter, verse };
};
