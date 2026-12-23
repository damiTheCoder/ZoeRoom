/**
 * The Church Edition build is compiled with `VITE_CHURCH_EDITION=true`.
 * It has permanent access for a single local church: no trial, no hard lock,
 * and no Subscription tab in Settings.
 */
export const IS_CHURCH_EDITION =
  import.meta.env.VITE_CHURCH_EDITION === "true";

/**
 * Church Edition Bible source preference. "online" adds YouVersion versions to
 * the translation menu; "offline" uses only the installed SQLite translations.
 * The paid commercial edition always reads local SQLite.
 */
export type BibleSourcePreference = "online" | "offline";

export const CHURCH_BIBLE_SOURCE_KEY = "literoom:church-bible-source";
