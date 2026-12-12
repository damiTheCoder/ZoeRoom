/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "true" compiles the permanent, unlocked Local Church build. */
  readonly VITE_CHURCH_EDITION?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
