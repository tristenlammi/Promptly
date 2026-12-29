// The phone's own Back closes what lies on top first: a sheet, then the opened login, and only
// then the page. Each layer is one entry in the history; closing it by hand takes that entry away
// again.
import { useEffect, useRef } from "react";

type Layer = { back: () => boolean | void };
const layers: Layer[] = [];
/** Steps back this file asked for, whose events aren't the person's. */
let ours = 0;
let waiting: (() => void)[] = [];

const push = () => history.pushState({ pw: layers.length }, "");

function onPop(e: PopStateEvent) {
  if (ours) {
    ours--;
    e.stopImmediatePropagation();
    if (!ours) {
      const run = waiting;
      waiting = [];
      run.forEach((f) => f());
    }
    return;
  }
  const top = layers[layers.length - 1];
  if (!top) return;
  e.stopImmediatePropagation();
  // "No": it has something to ask first, and stays open.
  if (top.back() === false) push();
  else layers.pop();
}

if (typeof window !== "undefined") window.addEventListener("popstate", onPop, true);

function open(back: Layer["back"]): () => void {
  const layer = { back };
  layers.push(layer);
  push();
  return () => {
    const at = layers.indexOf(layer);
    if (at < 0) return; // Back did it.
    const n = layers.length - at;
    layers.length = at;
    ours++;
    history.go(-n);
  };
}

/** Go somewhere once the entries of closed sheets are out of the way. */
export function whenSettled(f: () => void): void {
  if (ours) waiting.push(f);
  else f();
}

/** While `active`, Back calls `back`. Answer false to stay open. Only on a phone: on a computer
 *  Back leaves the page, as everywhere. */
export function useBackLayer(active: boolean, back: () => boolean | void): void {
  const now = useRef(back);
  now.current = back;
  useEffect(() => {
    if (!active || !matchMedia("(max-width: 899px)").matches) return;
    return open(() => now.current());
  }, [active]);
}

/** Something lies over the page, or its entry is still on the way out. */
export const layered = (): boolean => layers.length > 0 || ours > 0;
