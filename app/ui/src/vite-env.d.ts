/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Where the engine's socket is, when neither the desktop shell nor `?engine=` says. */
  readonly VITE_ENGINE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
