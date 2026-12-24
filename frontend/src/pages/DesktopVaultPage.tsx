/**
 * Passwords inside Promptly for Windows. The app has the vault itself (one for
 * Promptly and for its browser) and lays it over this page; this page only
 * keeps the place and says how much room Promptly's own menus need. It sees
 * nothing of the vault. In a browser it leads to /passwords.
 */
import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";

import { desktopInfo, desktopVault, type VaultRoom } from "@/lib/desktop";

/** What Promptly draws over the page: the vault would lie on top of it. */
const OVER = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"]';

function somethingOver(slot: HTMLElement): boolean {
  const mine = slot.getBoundingClientRect();
  return [...document.querySelectorAll<HTMLElement>(OVER)].some((el) => {
    if (el.closest("[inert]") || el.contains(slot)) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.right > mine.left && r.left < mine.right && r.bottom > mine.top && r.top < mine.bottom;
  });
}

export function DesktopVaultPage() {
  const slot = useRef<HTMLDivElement>(null);
  const { hash } = useLocation();
  const first = useRef(hash);

  useEffect(() => {
    const el = slot.current;
    if (!el) return;
    let live = true;
    let last = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const place = () => {
      if (!live) return;
      const r = el.getBoundingClientRect();
      const room: VaultRoom | null = somethingOver(el) ? null : { left: r.left, top: r.top, bottom: Math.max(0, window.innerHeight - r.bottom), dark: document.documentElement.classList.contains("dark") };
      const said = JSON.stringify([room, window.devicePixelRatio]);
      if (said === last) return;
      last = said;
      void desktopVault(room, first.current);
      if (room) first.current = "";
    };
    // Once things have come to rest: the sidebar slides, and a menu fades.
    const soon = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        place();
      }, 60);
    };
    void desktopInfo().then((info) => {
      if (!live) return;
      if (!info?.vault) return window.location.replace(`/passwords${first.current}`);
      place();
    });
    const size = new ResizeObserver(soon);
    size.observe(el);
    size.observe(document.body);
    const tree = new MutationObserver(soon);
    tree.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["inert", "role", "class", "data-state"] });
    tree.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    window.addEventListener("resize", soon);
    return () => {
      live = false;
      clearTimeout(timer);
      size.disconnect();
      tree.disconnect();
      window.removeEventListener("resize", soon);
      void desktopVault(null);
    };
  }, []);

  return <div ref={slot} data-testid="desktop-vault" className="h-full w-full bg-[var(--bg)]" aria-label="Passwords" />;
}
