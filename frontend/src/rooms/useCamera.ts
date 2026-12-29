/**
 * The camera, one tap from the message box. On a phone with the Promptly app
 * it's the app's own (the phone's real one, ``nativeCamera.ts``); anywhere
 * else, or if that can't be reached, the page's. Never a button that does
 * nothing.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { roomsApi } from "@/api/rooms";

import { forgetNativeCamera, hasNativeCamera, onNoCameraApp, openNativeCamera, sentFromCamera } from "./nativeCamera";
import { useRoomsStore } from "./store";

export function useCamera(roomId: string, meId: string, replyId: string | null, onAnswered: () => void) {
  const [open, setOpen] = useState(false);
  // The app's camera is out of this page's sight: when the page is in front
  // again, fetch what's new at once (the photo it sent); if that answered the
  // message you were replying to, the reply has done its job.
  const out = useRef<{ at: number; replyId: string | null; roomId: string } | null>(null);
  const start = useCallback(() => {
    if (!hasNativeCamera()) return setOpen(true);
    void openNativeCamera(roomId, replyId).then((ok) => {
      if (ok) out.current = { at: Date.now(), replyId, roomId };
      else setOpen(true);
    });
  }, [roomId, replyId]);

  useEffect(() => {
    let timers: number[] = [];
    const look = () => {
      const was = out.current;
      if (!was || document.visibilityState !== "visible") return;
      void roomsApi
        .messages(was.roomId, { limit: 10 })
        .then((page) => {
          const store = useRoomsStore.getState();
          for (const m of page.messages) store.upsertMessage(m);
          if (out.current !== was) return;
          if (sentFromCamera(page.messages.filter((m) => m.author_id === meId), was)) {
            out.current = null;
            if (was.replyId) onAnswered();
          }
        })
        .catch(() => undefined);
    };
    const back = () => {
      if (document.visibilityState !== "visible" || !out.current) return;
      timers.forEach((t) => window.clearTimeout(t));
      // Now, and again shortly: a long video is still on its way when you come back.
      timers = [0, 2500, 8000, 20_000, 45_000].map((ms) => window.setTimeout(look, ms));
      // Past that it wasn't sent from there: it mustn't clear a later reply.
      timers.push(window.setTimeout(() => (out.current = null), 60_000));
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [meId, onAnswered]);

  useEffect(
    () =>
      onNoCameraApp(() => {
        forgetNativeCamera();
        setOpen(true);
      }),
    [],
  );
  return { open, start, close: () => setOpen(false) };
}
