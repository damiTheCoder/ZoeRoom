/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "true" compiles the permanent, unlocked Local Church build. */
  readonly VITE_CHURCH_EDITION?: string;
  /** Supabase project URL for the congregation live bridge. */
  readonly VITE_SUPABASE_URL?: string;
  /** Public anon/publishable key for the congregation live bridge. */
  readonly VITE_SUPABASE_ANON_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
