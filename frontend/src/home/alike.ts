import { memo, type ComponentType } from "react";

/**
 * States arrive every two seconds, and an entity that didn't change is the
 * same object as before. So a tile is drawn again only when something it was
 * given really changed; a list counts as the same when what's in it is.
 */
export function alike<P extends object>(a: P, b: P): boolean {
  const keys = Object.keys(b) as (keyof P)[];
  if (keys.length !== Object.keys(a).length) return false;
  return keys.every((k) => {
    const [x, y] = [a[k], b[k]];
    if (Object.is(x, y)) return true;
    return Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((v, i) => Object.is(v, y[i]));
  });
}

export const still = <P extends object>(what: ComponentType<P>) => memo(what, alike) as unknown as ComponentType<P>;
