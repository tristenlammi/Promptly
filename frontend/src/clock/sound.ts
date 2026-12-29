/** The clock's own sounds in the page, the same files as on the phone
 *  (made by ``android/gen_clock_sounds.py``). */

/** What an alarm can sound like. The key is saved with the alarm. */
export const SOUNDS: { key: string; name: string; file: string }[] = [
  { key: "", name: "Chimes", file: "clock_alarm" },
  { key: "dawn", name: "Dawn", file: "clock_dawn" },
  { key: "marimba", name: "Marimba", file: "clock_marimba" },
  { key: "drops", name: "Drops", file: "clock_drops" },
  { key: "bells", name: "Bells", file: "clock_bells" },
  { key: "birds", name: "Birds", file: "clock_birds" },
];
export const soundOf = (key: string) => SOUNDS.find((s) => s.key === key) ?? SOUNDS[0];

let ctx: AudioContext | null = null;
let timer: Promise<AudioBuffer> | null = null;
let ringing = 0;

function context(): AudioContext {
  ctx ??= new (window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
  return ctx;
}

/** Fetched while there's a connection, and allowed to play while the person
 *  is pressing something: a browser refuses a sound that comes by itself. */
export function getReady(): void {
  try {
    const c = context();
    void c.resume().then(() => (ringing ? undefined : c.suspend())).catch(() => undefined);
    timer ??= fetch("/sounds/clock_timer.wav").then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error("no sound")))).then((b) => c.decodeAudioData(b));
    timer.catch(() => (timer = null));
  } catch {
    /* no sound in this browser: the words are still there */
  }
}

/** Rings, softly at first, until what it gives back is called. */
export function ring(): () => void {
  let over = false;
  let source: AudioBufferSourceNode | null = null;
  ringing++;
  getReady();
  const c = ctx;
  // Loaded anew since it was started: the first touch lets it be heard.
  const allow = () => void c?.resume();
  window.addEventListener("pointerdown", allow, true);
  void timer
    ?.then(async (sound) => {
      if (over || !c) return;
      const loud = c.createGain();
      loud.gain.setValueAtTime(0.25, c.currentTime);
      loud.gain.linearRampToValueAtTime(0.9, c.currentTime + 12);
      loud.connect(c.destination);
      source = c.createBufferSource();
      source.buffer = sound;
      source.loop = true;
      source.connect(loud);
      source.start();
      await c.resume();
    })
    .catch(() => undefined);
  navigator.vibrate?.([300, 150, 300]);
  return () => {
    over = true;
    window.removeEventListener("pointerdown", allow, true);
    source?.stop();
    if (--ringing === 0) void c?.suspend().catch(() => undefined);
  };
}

let playing: HTMLAudioElement | null = null;
/** Once, to choose by. */
export function tryOut(key: string): void {
  quiet();
  playing = new Audio(`/sounds/${soundOf(key).file}.wav`);
  playing.volume = 0.6;
  void playing.play().catch(() => undefined);
}
export function quiet(): void {
  playing?.pause();
  playing = null;
}
