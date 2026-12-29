import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import type { ThreadRef } from "./api";
import { addressWith, openInAddress } from "./listFiles";
import type { Intent } from "./Reader";
import { idOf } from "./sections";

/**
 * Which email is open, and what the address has to do with it. Links from a notification,
 * Today, search or a task open one. Where the email covers the list (``steps``: a phone, the
 * full list) it's also a step in the browser's history: Back closes it, a reload keeps it.
 */
export function useAddress(steps: boolean) {
  const location = useLocation();
  const navigate = useNavigate();
  const [open, setOpen] = useState<ThreadRef | null>(() => openInAddress(location.search));
  const [intent, setIntent] = useState<Intent | null>(null);
  const stepsNow = useRef(steps);
  stepsNow.current = steps;

  // Where the effect below has sent the address and it hasn't arrived yet. Those arrivals
  // are ours: following them would put back an email you've already moved on from
  // (j, j in quick succession).
  const ours = useRef<string[]>([]);
  useEffect(() => {
    const at = openInAddress(location.search);
    const mine = ours.current.indexOf(at ? idOf(at) : "");
    if (mine >= 0) {
      ours.current = ours.current.slice(mine + 1);
      return;
    }
    ours.current = [];
    if (at) {
      setOpen((o) => (o && idOf(o) === idOf(at) ? o : at));
      const words = new URLSearchParams(location.hash.slice(1)).get("draft");
      const query = new URLSearchParams(location.search);
      if (words) setIntent({ kind: "words", text: words });
      else if (query.get("reply") === "1") setIntent({ kind: "reply" });
      else return;
      // Once: coming back to this address shouldn't start another answer.
      query.delete("reply");
      window.history.replaceState(window.history.state, "", `${location.pathname}?${query}`);
    } else if (stepsNow.current) {
      setOpen(null);
    }
  }, [location.search, location.hash, location.pathname]);

  // Nothing synced yet: the address you arrived with is followed, never overwritten.
  const synced = useRef<{ at: string | null; open: ThreadRef | null }>({ at: null, open });
  useEffect(() => {
    const was = synced.current;
    synced.current = { at: location.key, open };
    if (!steps) return;
    // The address moved by itself (Back, a link): the effect above follows it.
    if (was.at !== location.key && was.open === open) return;
    const at = openInAddress(location.search);
    if (at ? !!open && idOf(at) === idOf(open) : !open) return;
    const fromList = !!(location.state as { mailFromList?: boolean } | null)?.mailFromList;
    ours.current.push(open ? idOf(open) : "");
    if (open) navigate({ pathname: location.pathname, search: addressWith(location.search, open) }, at ? { replace: true, state: location.state } : { state: { mailFromList: true } });
    else if (fromList) navigate(-1);
    else navigate({ pathname: location.pathname, search: addressWith(location.search, null) }, { replace: true });
  }, [open, steps, location, navigate]);

  return { open, setOpen, intent, setIntent };
}
