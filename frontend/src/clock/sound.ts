/** The clock's own sounds in the page, the same files as on the phone
 *  (made by ``android/gen_clock_sounds.py``). */

/** What an alarm can sound like. The key is saved with the alarm. */
export const SOUNDS: { key: string; name: string; file: string }[] = [
  { key: "", name: "Marimba", file: "clock_marimba" },
  { key: "kalimba", name: "Kalimba", file: "clock_kalimba" },
  { key: "harp", name: "Harp", file: "clock_harp" },
  { key: "piano", name: "Piano", file: "clock_piano" },
  { key: "handpan", name: "Handpan", file: "clock_handpan" },
];
export const soundOf = (key: string) => SOUNDS.find((s) => s.key === key) ?? SOUNDS[0];

let ctx: AudioContext | null = null;
let timer: Promise<AudioBuffer> | null = null;
let soft: Promise<AudioBuffer> | null = null;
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
    const load = (name: string) => fetch(`/sounds/${name}.wav`).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error("no sound")))).then((b) => c.decodeAudioData(b));
    timer ??= load("clock_timer");
    timer.catch(() => (timer = null));
    soft ??= load("clock_soft");
    soft.catch(() => (soft = null));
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

/** Once, short, with a buzz: a rest is over. */
export function softly(): void {
  navigator.vibrate?.([350, 150, 350]);
  getReady();
  const c = ctx;
  ringing++;
  const over = () => {
    if (--ringing === 0) void c?.suspend().catch(() => undefined);
  };
  if (!soft || !c) return over();
  soft
    .then(async (sound) => {
      const loud = c.createGain();
      loud.gain.value = 0.6;
      loud.connect(c.destination);
      const source = c.createBufferSource();
      source.buffer = sound;
      source.connect(loud);
      source.onended = over;
      await c.resume();
      source.start();
    })
    .catch(over);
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
