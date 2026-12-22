import { useEffect, useSyncExternalStore } from "react";
import { call } from "@/lib/engine";
import type { Item, VariantOption, VariantPicture } from "@/protocol";

/** A picture as the card holds it: on its way, here, or not to be had. */
export type LoadedPicture = { state: "loading" } | { state: "ready"; src: string } | { state: "error" };

/** Every picture asked for so far, by its id: going back to a size already seen asks for nothing. */
const pictures = new Map<string, LoadedPicture>();
const listeners = new Set<() => void>();
const LOADING: LoadedPicture = { state: "loading" };

function put(id: string, value: LoadedPicture) {
  pictures.set(id, value);
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Asks the engine for a picture, unless it is here or already on its way. One that failed is asked for again. */
function load(threadId: string, id: string) {
  const have = pictures.get(id);
  if (have && have.state !== "error") return;
  put(id, LOADING);
  call("team.variant_picture", { thread_id: threadId, picture_id: id }).then(
    (r) => put(id, { state: "ready", src: `data:${r.mime};base64,${r.data}` }),
    () => put(id, { state: "error" }),
  );
}

/** A version's picture, loaded once and kept for as long as the app runs. */
export function useVariantPicture(threadId: string, id: string): LoadedPicture {
  useEffect(() => load(threadId, id), [threadId, id]);
  return useSyncExternalStore(subscribe, () => pictures.get(id) ?? LOADING);
}

/** Forgets every loaded picture (for tests). */
export function forgetVariantPictures() {
  pictures.clear();
}

/** Sizes from small to large; one the app does not know sorts before them all. */
const SIZE_ORDER = ["phone", "tablet", "desktop", "wide"];
const sizeRank = (size: string) => SIZE_ORDER.indexOf(size);

export function sizeLabel(size: string): string {
  return size ? size[0]!.toUpperCase() + size.slice(1) : "Other";
}

/** The sizes and themes the options' pictures come in, sizes from small to large. */
export function pictureChoices(options: readonly VariantOption[]): { sizes: string[]; themes: string[] } {
  const all = options.flatMap((o) => o.pictures);
  const sizes = [...new Set(all.map((p) => p.size))].sort((a, b) => sizeRank(a) - sizeRank(b));
  const themes = [...new Set(all.map((p) => p.theme))].sort((a, b) => Number(a !== "light") - Number(b !== "light"));
  return { sizes, themes };
}

/** The picture of an option to show for a size and theme: that one, else the same size, else its first. */
export function pictureFor(option: VariantOption, size: string | undefined, theme: string | undefined): VariantPicture | undefined {
  const ps = option.pictures;
  return ps.find((p) => p.size === size && p.theme === theme) ?? ps.find((p) => p.size === size) ?? ps[0];
}

/** True for a set of versions that waits for the person: still open, nothing being made, and at least one to choose. */
export function variantsReadyToChoose(item: Item | undefined): boolean {
  if (item?.kind.type !== "variants" || item.kind.state.state !== "open") return false;
  const { options } = item.kind;
  return options.every((o) => o.state !== "working") && options.some((o) => o.state === "ready");
}
