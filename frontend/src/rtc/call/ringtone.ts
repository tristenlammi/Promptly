/**
 * Call tones, synthesized (no audio files):
 *
 *  - the ringtone for a call ringing you: four soft, low, bell-like notes
 *    that ring into each other, then a long pause, starting quietly and
 *    coming up over the first few rings, with a vibration on phones;
 *  - the ringback while your call rings the others: the familiar long
 *    low tone, two seconds on, four off;
 *  - the hold tone while the other person has put the call on hold (their
 *    phone took a call): two soft short beeps every four seconds.
 *
 * One tone at a time per tab. When several Promptly tabs are open, only
 * one rings out loud (a Web Lock picks it, preferring a tab you can see);
 * the others show the incoming call quietly.
 */

type Tone = "ring" | "ringback" | "hold";

let ctx: AudioContext | null = null;
let playing: { tone: Tone; stop: () => void } | null = null;

function context(): AudioContext | null {
  try {
    if (!ctx || ctx.state === "closed") ctx = new AudioContext({ latencyHint: "playback" });
    if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    return ctx;
  } catch {
    return null;
  }
}

/** The tab may only make sound after you've clicked something in it. */
export function tonesAllowed(): boolean {
  const c = context();
  return !!c && c.state === "running";
}

function note(c: AudioContext, out: AudioNode, freq: number, at: number, len: number, peak: number, type: OscillatorType = "sine"): void {
  const osc = c.createOscillator();
  osc.type = type;
  osc.frequency.value = freq;
  const env = c.createGain();
  env.gain.setValueAtTime(0, at);
  env.gain.linearRampToValueAtTime(peak, at + 0.02);
  env.gain.setValueAtTime(peak, at + Math.max(0.03, len - 0.08));
  env.gain.exponentialRampToValueAtTime(0.0008, at + len);
  osc.connect(env).connect(out);
  osc.start(at);
  osc.stop(at + len + 0.05);
}

/** One cycle of a tone, starting at ``t0``; returns its length in seconds. */
function cycle(c: AudioContext, out: AudioNode, tone: Tone, t0: number): number {
  if (tone === "ringback") {
    note(c, out, 440, t0, 2, 0.12);
    note(c, out, 480, t0, 2, 0.12);
    return 6;
  }
  if (tone === "hold") {
    note(c, out, 620, t0, 0.14, 0.07);
    note(c, out, 620, t0 + 0.3, 0.14, 0.07);
    return 4;
  }
  // G4 D5 B4 G5, unhurried, each left to ring out; then a pause.
  const phrase: [number, number, number][] = [
    [392.0, 0, 0.16],
    [587.33, 0.3, 0.14],
    [493.88, 0.6, 0.14],
    [783.99, 1.05, 0.1],
  ];
  for (const [f, dt, peak] of phrase) bell(c, out, f, t0 + dt, peak);
  return 4.2;
}

/** A struck, mellow note (a marimba more than a beep): pure tones only, a
 *  quick soft start and a long fade, with a faint high partial that's gone
 *  almost at once. */
function bell(c: AudioContext, out: AudioNode, freq: number, at: number, peak: number): void {
  const partials: [number, number, number][] = [
    [1, peak, 1.5],
    [2, peak * 0.22, 0.7],
    [4, peak * 0.1, 0.22],
  ];
  for (const [mult, gain, len] of partials) {
    const osc = c.createOscillator();
    osc.type = "sine";
    osc.frequency.value = freq * mult;
    const env = c.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(gain, at + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0005, at + len);
    osc.connect(env).connect(out);
    osc.start(at);
    osc.stop(at + len + 0.05);
  }
}

function start(tone: Tone, volume: number): () => void {
  const c = context();
  if (!c) return () => undefined;
  const out = c.createGain();
  const level = Math.max(0, Math.min(1.5, volume));
  out.gain.value = level;
  out.connect(c.destination);
  let next = c.currentTime + 0.05;
  if (tone === "ring") {
    // Not all at once: quiet first, full by the third ring.
    out.gain.setValueAtTime(level * 0.45, next);
    out.gain.linearRampToValueAtTime(level, next + 9);
  }
  let stopped = false;
  const schedule = () => {
    // Keep a cycle or two queued ahead.
    while (!stopped && next < c.currentTime + 9) next += cycle(c, out, tone, next);
  };
  schedule();
  const timer = window.setInterval(schedule, 1000);
  const buzz = tone === "ring" && typeof navigator.vibrate === "function";
  const vib = buzz ? window.setInterval(() => navigator.vibrate?.([400, 200, 400]), 4200) : 0;
  if (buzz) navigator.vibrate?.([400, 200, 400]);
  return () => {
    stopped = true;
    window.clearInterval(timer);
    if (vib) window.clearInterval(vib);
    if (buzz) navigator.vibrate?.(0);
    const now = c.currentTime;
    out.gain.cancelScheduledValues(now);
    out.gain.setValueAtTime(out.gain.value, now);
    out.gain.linearRampToValueAtTime(0, now + 0.08);
    window.setTimeout(() => out.disconnect(), 200);
  };
}

/** Play a tone until the returned function is called. With ``exclusive``,
 *  only one Promptly tab plays it (see above). */
export function playTone(tone: Tone, opts: { volume?: number; exclusive?: string } = {}): () => void {
  stopTone();
  const volume = opts.volume ?? 1;
  let stop: (() => void) | null = null;
  let done = false;
  let release: (() => void) | null = null;
  const begin = () => {
    if (done) return;
    stop = start(tone, volume);
  };
  const finish = () => {
    if (done) return;
    done = true;
    stop?.();
    release?.();
    if (playing?.stop === finish) playing = null;
  };
  playing = { tone, stop: finish };
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (opts.exclusive && locks?.request) {
    // A tab you can see asks first; a hidden one waits a moment.
    const ask = () => {
      if (done) return;
      void locks
        .request(`promptly-tone:${opts.exclusive}`, { ifAvailable: true }, (lock) => {
          if (!lock || done) return undefined;
          begin();
          return new Promise<void>((resolve) => {
            release = resolve;
          });
        })
        .catch(() => begin());
    };
    if (document.visibilityState === "visible") ask();
    else window.setTimeout(ask, 400);
  } else {
    begin();
  }
  return finish;
}

export function stopTone(): void {
  playing?.stop();
  playing = null;
}
