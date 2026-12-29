/*
 * Small sounds, made here and only ever after a tap: a soft pluck for a note,
 * a quiet knock for the beat. Nothing is loaded from anywhere.
 */

let context: AudioContext | null = null;

function audio(): AudioContext | null {
  try {
    context ??= new AudioContext();
    if (context.state === "suspended") void context.resume();
    return context;
  } catch {
    return null;
  }
}

export const hertz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

export function pluck(midi: number, wait = 0, volume = 0.16): void {
  const a = audio();
  if (!a) return;
  const t = a.currentTime + wait;
  const tone = a.createOscillator();
  const gain = a.createGain();
  const soft = a.createBiquadFilter();
  tone.type = "triangle";
  tone.frequency.value = hertz(midi);
  soft.type = "lowpass";
  soft.frequency.setValueAtTime(3200, t);
  soft.frequency.exponentialRampToValueAtTime(500, t + 0.8);
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(volume, t + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 1.3);
  tone.connect(soft).connect(gain).connect(a.destination);
  tone.start(t);
  tone.stop(t + 1.4);
}

export function knock(strong: boolean): void {
  const a = audio();
  if (!a) return;
  const t = a.currentTime;
  const tone = a.createOscillator();
  const gain = a.createGain();
  tone.type = "sine";
  tone.frequency.setValueAtTime(strong ? 880 : 620, t);
  gain.gain.setValueAtTime(strong ? 0.14 : 0.08, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
  tone.connect(gain).connect(a.destination);
  tone.start(t);
  tone.stop(t + 0.08);
}

/** The light tick under a finger when something falls into place. */
export function tick(e?: { pointerType?: string }): void {
  if (!e || e.pointerType !== "mouse") navigator.vibrate?.(5);
}

const NAMES = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
export const noteName = (midi: number) => NAMES[((midi % 12) + 12) % 12];
export const isBlack = (midi: number) => [1, 3, 6, 8, 10].includes(((midi % 12) + 12) % 12);
