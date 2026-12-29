/**
 * A tile grows into its page, and the page shrinks back into its tile.
 *
 * The board remembers nothing itself: a tile says which it is with
 * ``data-tile`` and where it leads with ``data-to``, a dock icon with
 * ``data-dock``. Whichever was pressed last is where the page comes from. The
 * way back (the button, the dock, the browser's own Back) looks for the same
 * tile, else for one that leads to this page, else for its icon in the dock.
 */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

let pressed: { key: string; at: number } | null = null;
let from: string | null = null;

/** Called for every press on the board. */
export function rememberTile(target: EventTarget | null): void {
  const key = (target as HTMLElement | null)?.closest?.<HTMLElement>("[data-tile]")?.dataset.tile;
  if (key) pressed = { key, at: performance.now() };
}

/** The first part of an address, or the two that make an app: "/apps/tasks". */
export function rootOf(path: string): string {
  const parts = path.split(/[?#]/)[0].split("/").filter(Boolean);
  if (parts[0] === "files" && parts[1] === "photos") return "/photos";
  return `/${parts.slice(0, parts[0] === "apps" ? 2 : 1).join("/")}`;
}

const inView = (r: DOMRect) => r.width > 0 && r.bottom > 40 && r.top < window.innerHeight - 40;

function tileBox(board: HTMLElement, path: string, key: string | null): Box | null {
  const tiles = [...board.querySelectorAll<HTMLElement>("[data-tile]")];
  const root = rootOf(path);
  const tile = (key && tiles.find((t) => t.dataset.tile === key)) || tiles.find((t) => t.dataset.to && rootOf(t.dataset.to) === root);
  const r = tile?.getBoundingClientRect();
  return r && inView(r) ? r : null;
}

function dockBox(path: string): Box {
  const icon = document.querySelector<HTMLElement>(`[data-dock="${CSS.escape(rootOf(path))}"] .dk-face`);
  const r = icon?.getBoundingClientRect();
  if (r?.width) return r;
  return { left: window.innerWidth / 2 - 90, top: window.innerHeight - 80, width: 180, height: 60 };
}

/** Where the page for ``path`` comes out of. */
export function comesFrom(board: HTMLElement | null, path: string): Box {
  const fresh = pressed && performance.now() - pressed.at < 1500 ? pressed.key : null;
  pressed = null;
  from = fresh;
  return (board && fresh && tileBox(board, path, fresh)) || dockBox(path);
}

/** Where it goes back into. */
export function goesTo(board: HTMLElement | null, path: string): Box {
  const box = board && tileBox(board, path, from);
  return box || dockBox(path);
}

const small = (page: Box, box: Box) =>
  `translate(${box.left - page.left}px, ${box.top - page.top}px) scale(${box.width / page.width}, ${box.height / page.height})`;

export function growFrom(page: HTMLElement, box: Box): Animation {
  const to = page.getBoundingClientRect();
  page.style.transformOrigin = "0 0";
  return page.animate(
    [
      { transform: small(to, box), opacity: 0.25 },
      { opacity: 1, offset: 0.45 },
      { transform: "none", opacity: 1 },
    ],
    { duration: 380, easing: "cubic-bezier(.2,.85,.2,1)" },
  );
}

export function shrinkInto(page: HTMLElement, box: Box): Animation {
  const at = page.getBoundingClientRect();
  page.style.transformOrigin = "0 0";
  return page.animate(
    [
      { transform: "none", opacity: 1 },
      { opacity: 0.9, offset: 0.5 },
      { transform: small(at, box), opacity: 0 },
    ],
    { duration: 280, easing: "cubic-bezier(.3,.7,.2,1)", fill: "forwards" },
  );
}
