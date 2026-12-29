import { useEffect, useState } from "react";

/** On a phone: the on-screen keyboard is up. It needs the room, and a bar
 *  between it and what is being typed is in the way. */
export function useTyping(phone: boolean): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!phone) return setTyping(false);
    const tall: Record<string, number> = {};
    const look = () => {
      const h = window.visualViewport?.height ?? window.innerHeight;
      const turned = String(window.innerWidth);
      tall[turned] = Math.max(tall[turned] ?? 0, h, window.innerHeight);
      const el = document.activeElement as HTMLElement | null;
      const field = !!el && (el.isContentEditable || /^(TEXTAREA|SELECT)$/.test(el.tagName) || (el.tagName === "INPUT" && !/^(button|checkbox|radio|range|file|submit)$/.test((el as HTMLInputElement).type)));
      setTyping(field && tall[turned] - h > 120);
    };
    look();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", look);
    window.addEventListener("resize", look);
    window.addEventListener("focusin", look);
    window.addEventListener("focusout", look);
    return () => {
      vv?.removeEventListener("resize", look);
      window.removeEventListener("resize", look);
      window.removeEventListener("focusin", look);
      window.removeEventListener("focusout", look);
    };
  }, [phone]);
  return typing;
}
