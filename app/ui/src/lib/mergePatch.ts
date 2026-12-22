import type { Settings } from "@/protocol";

/** Any JSON value (the protocol's own JSON type, as used by `Settings.ui`). */
export type JsonValue = Settings["ui"];

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * JSON merge patch (RFC 7396): objects merge key by key, `null` removes a key, anything else
 * replaces. Returns a new value; the inputs are not changed.
 */
export function mergePatch<T>(target: T, patch: unknown): T {
  if (!isObject(patch)) return patch as T;
  const out: Record<string, unknown> = isObject(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = mergePatch(out[k], v);
  }
  return out as T;
}

/**
 * Two patches put together into one that does what sending the first and then the second
 * would. Unlike `mergePatch`, a `null` is kept: in a patch it means "remove this", and a
 * patch that is still waiting to be sent has to go on saying so.
 */
export function mergePatches(first: unknown, second: unknown): unknown {
  if (!isObject(second)) return second;
  const out: Record<string, unknown> = isObject(first) ? { ...first } : {};
  for (const [k, v] of Object.entries(second)) {
    out[k] = v === null ? null : mergePatches(out[k], v);
  }
  return out;
}
