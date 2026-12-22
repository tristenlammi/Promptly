import type { Settings } from "@/protocol";
import type { JsonValue } from "./json";
import { mergePatch } from "./mergePatch";

/** The engine's defaults: what a field left out, or set to `null`, falls back to. */
export function defaultSettings(): Settings {
  return {
    theme: "system",
    agent_preview: true,
    agent_browser: true,
    team: [],
    hooks: [],
    permission_rules: { allow: [], ask: [], deny: [] },
    default_provider: null,
    default_model: null,
    default_effort: null,
    default_mode: "build",
    default_access: "auto_edit",
    worktree_by_default: false,
    editor: null,
    notifications: true,
    keep_awake: true,
    resume_work: true,
    orchestrate: true,
    orchestrator_edits: true,
    worktree_cleanup_days: 14,
    compact_at_tokens: 150000,
    keybindings: {},
    ui: {},
  };
}

/** Lays an RFC 7396 merge patch over the settings; fields removed go back to their default. */
export function applySettingsPatch(current: Settings, patch: JsonValue): Settings {
  const merged = mergePatch(current as unknown as JsonValue, patch);
  const obj = typeof merged === "object" && merged !== null && !Array.isArray(merged) ? merged : {};
  return { ...defaultSettings(), ...(obj as unknown as Partial<Settings>) };
}

const STORAGE_KEY = "pp.mock.settings";

export function loadStoredSettings(): Settings | null {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return null;
    return { ...defaultSettings(), ...(JSON.parse(raw) as Partial<Settings>) };
  } catch {
    return null;
  }
}

export function storeSettings(settings: Settings): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Storage full or blocked: the settings still hold for this page load.
  }
}
