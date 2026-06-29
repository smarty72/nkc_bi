/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Komma-gescheiden directie-allowlist voor latere server-side auth. */
  readonly VITE_BI_DIRECTIE_ALLOWLIST?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
