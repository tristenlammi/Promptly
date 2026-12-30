import { useCallback, useEffect, useRef, useState } from "react";

import { bookingApi, type BookingRun } from "@/api/booking";

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((ok) => {
    const t = window.setTimeout(ok, ms);
    signal.addEventListener("abort", () => (window.clearTimeout(t), ok()), { once: true });
  });
const inSight = (signal: AbortSignal) =>
  new Promise<void>((ok) => {
    const look = () => {
      if (document.visibilityState !== "visible" && !signal.aborted) return;
      document.removeEventListener("visibilitychange", look);
      ok();
    };
    document.addEventListener("visibilitychange", look);
    signal.addEventListener("abort", look, { once: true });
    look();
  });

/** A booking as it is now. It asks for what is newer for as long as the booking
 *  goes on and the page is in sight: put away, the phone gets a push instead. */
export function useBooking(id: string) {
  const [run, setRun] = useState<BookingRun | null>(null);
  const [gone, setGone] = useState(false);
  const newest = useRef(-1);
  const [round, setRound] = useState(0);

  const put = useCallback((next: BookingRun) => {
    // An answer that took long can be older than what came of a press.
    if (next.version < newest.current) return;
    newest.current = next.version;
    setRun(next);
  }, []);

  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      let tries = 0;
      while (!stop.signal.aborted) {
        await inSight(stop.signal);
        if (stop.signal.aborted) return;
        try {
          const next = await bookingApi.get(id, newest.current < 0 ? undefined : newest.current, stop.signal);
          if (stop.signal.aborted) return;
          tries = 0;
          put(next);
          if (next.ended_at) return;
        } catch (e) {
          if (stop.signal.aborted) return;
          if ((e as { response?: { status?: number } }).response?.status === 404) return setGone(true);
          await pause(Math.min(15_000, 1000 * 2 ** tries++), stop.signal);
        }
      }
    })();
    return () => stop.abort();
  }, [id, put, round]);

  /** After "Start again" there is something to follow once more. */
  const follow = useCallback(() => setRound((n) => n + 1), []);
  return { run, gone, put, follow };
}

/** The page as it is at the computer, picture after picture, for as long as this
 *  is mounted and in sight. Nobody looking means that none is made. */
export function useWatch(id: string) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    const stop = new AbortController();
    let last = "";
    void (async () => {
      let [n, tries] = [0, 0];
      while (!stop.signal.aborted) {
        await inSight(stop.signal);
        if (stop.signal.aborted) return;
        try {
          const got = await bookingApi.watch(id, n, stop.signal);
          tries = 0;
          if (!got || stop.signal.aborted) continue;
          n = got.n;
          const next = URL.createObjectURL(got.image);
          // Ready before it takes the other's place: nothing flickers.
          const img = new Image();
          img.src = next;
          await img.decode().catch(() => {});
          if (stop.signal.aborted) return URL.revokeObjectURL(next);
          setSrc(next);
          if (last) URL.revokeObjectURL(last);
          last = next;
        } catch (e) {
          if (stop.signal.aborted || (e as { response?: { status?: number } }).response?.status === 404) return;
          await pause(Math.min(15_000, 1000 * 2 ** tries++), stop.signal);
        }
      }
    })();
    return () => {
      stop.abort();
      if (last) URL.revokeObjectURL(last);
    };
  }, [id]);
  return src;
}
