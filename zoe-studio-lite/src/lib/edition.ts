/**
 * The Church Edition build is compiled with `VITE_CHURCH_EDITION=true`.
 * It has permanent access for a single local church: no trial, no hard lock,
 * and no Subscription tab in Settings.
 */
export const IS_CHURCH_EDITION =
  import.meta.env.VITE_CHURCH_EDITION === "true";
