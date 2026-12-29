import { useCallback, useEffect, useRef, useState } from "react";

/*
 * Hearing an instrument, in this browser only. The microphone opens when the
 * person asks for it, the sound is turned into "which note is that" as it
 * comes in, and it is never kept or sent anywhere: all that leaves here is how
 * many of the notes were heard.
 */

/** The pitch of a short piece of sound in Hz, or null when there is none
 *  (quiet, noise, several notes at once). Autocorrelation with the first
 *  clear peak taken, so it doesn't fall an octave. */
export function pitchOf(buf: Float32Array, rate: number): number | null {
  const n = buf.length;
  let power = 0;
  for (let i = 0; i < n; i++) power += buf[i] * buf[i];
  if (Math.sqrt(power / n) < 0.01) return null;
  const least = Math.floor(rate / 1400);
  const most = Math.min(Math.floor(rate / 60), Math.floor(n / 2));
  const score = new Float32Array(most + 1);
  for (let lag = least; lag <= most; lag++) {
    let both = 0;
    let size = 0;
    for (let i = 0; i < n - lag; i++) {
      both += buf[i] * buf[i + lag];
      size += buf[i] * buf[i] + buf[i + lag] * buf[i + lag];
    }
    score[lag] = size ? (2 * both) / size : 0;
  }
  // Past the shoulder around "no shift at all", the first peak nearly as good as the best.
  let from = least;
  while (from < most && score[from] > 0.5) from++;
  let best = 0;
  for (let lag = from; lag <= most; lag++) best = Math.max(best, score[lag]);
  if (best < 0.85) return null;
  for (let lag = from + 1; lag < most; lag++) {
    if (score[lag] >= best * 0.93 && score[lag] >= score[lag - 1] && score[lag] >= score[lag + 1]) {
      const [a, b, c] = [score[lag - 1], score[lag], score[lag + 1]];
      const bend = a - 2 * b + c;
      return rate / (lag + (bend ? (0.5 * (a - c)) / bend : 0));
    }
  }
  return null;
}

export const midiOf = (hz: number) => Math.round(69 + 12 * Math.log2(hz / 440));

/** Walks through the notes to play. The octave doesn't matter: a guitar, a
 *  recorder and a voice all have their own. A note must be held for a moment. */
export function follower(want: number[], hold = 3) {
  const name = (midi: number) => ((midi % 12) + 12) % 12;
  let at = 0;
  let held = 0;
  let last: number | null = null;
  /** The note just counted, for as long as it goes on sounding. */
  let ringing: number | null = null;
  return {
    get heard() {
      return at;
    },
    hear(midi: number | null): number {
      const now = midi === null ? null : name(midi);
      held = now === null ? 0 : now === last ? held + 1 : 1;
      last = now;
      if (now !== ringing) ringing = null;
      if (now !== null && ringing === null && held >= hold && at < want.length && now === name(want[at])) {
        at += 1;
        ringing = now;
      }
      return at;
    },
  };
}

export type Ear = "off" | "asking" | "on" | "refused" | "none";

/** Listens for the notes in order. ``heard`` is how many so far. */
export function useEar(want: number[], onDone: (heard: number) => void) {
  const [ear, setEar] = useState<Ear>("off");
  const [heard, setHeard] = useState(0);
  const close = useRef<(() => void) | null>(null);
  const done = useRef(onDone);
  done.current = onDone;

  const stop = useCallback(() => {
    close.current?.();
    close.current = null;
    setEar((e) => (e === "on" || e === "asking" ? "off" : e));
  }, []);
  useEffect(() => () => close.current?.(), []);

  const start = useCallback(async () => {
    if (close.current) return;
    if (!navigator.mediaDevices?.getUserMedia) return setEar("none");
    setEar("asking");
    let given = false;
    close.current = () => (given = true);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch {
      close.current = null;
      return setEar("refused");
    }
    if (given) return stream.getTracks().forEach((t) => t.stop());
    const audio = new AudioContext();
    const look = audio.createAnalyser();
    look.fftSize = 2048;
    audio.createMediaStreamSource(stream).connect(look); // to the analyser and no further
    const buf = new Float32Array(look.fftSize);
    const f = follower(want);
    setHeard(0);
    setEar("on");
    const timer = window.setInterval(() => {
      look.getFloatTimeDomainData(buf);
      const hz = pitchOf(buf, audio.sampleRate);
      const was = f.heard;
      const now = f.hear(hz === null ? null : midiOf(hz));
      if (now === was) return;
      setHeard(now);
      done.current(now);
      if (now >= want.length) stop();
    }, 45);
    close.current = () => {
      window.clearInterval(timer);
      stream.getTracks().forEach((t) => t.stop());
      void audio.close();
    };
  }, [want, stop]);

  return { ear, heard, start, stop };
}
