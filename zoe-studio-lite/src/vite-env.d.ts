/// <reference types="vite/client" />

/** App version injected at build time from package.json. */
declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  /** "true" compiles the permanent, unlocked Local Church build. */
  readonly VITE_CHURCH_EDITION?: string;
  /** Supabase project URL for the congregation live bridge. */
  readonly VITE_SUPABASE_URL?: string;
  /** Public anon/publishable key for the congregation live bridge. */
  readonly VITE_SUPABASE_ANON_KEY?: string;
  /** YouVersion Platform App Key for the Church Edition online Bible reader. */
  readonly VITE_YOUVERSION_APP_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
