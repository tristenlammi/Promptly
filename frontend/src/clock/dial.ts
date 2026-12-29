/**
 * The sums behind the clock's face (``Dial.kt`` on the phone). Degrees go
 * clockwise from twelve; the face is 360 units wide whatever its size.
 */
export const SIZE = 360;
export const MIDDLE = SIZE / 2;
/** The face itself, and the first of the timers' arcs around it. */
export const FACE = 136;
export const RING = 148;
export const RING_STEP = 9;
/** As many arcs as fit around the face; the rest are in the list. */
export const RINGS = 3;
export const HOUR = 3_600_000;
const MOST = 12 * 360;

export function hands(now: number): { hour: number; minute: number; second: number } {
  const t = new Date(now);
  const second = (t.getSeconds() + t.getMilliseconds() / 1000) * 6;
  const minute = (t.getMinutes() + second / 360) * 6;
  return { hour: ((t.getHours() % 12) + minute / 360) * 30, minute, second };
}

/** How far round from the minute hand a timer's arc goes: it ends where the
 *  hand will be when it rings. ``hours``: whole times round before that. */
export function arc(leftMs: number): { sweep: number; hours: number } {
  const left = Math.max(0, leftMs);
  return { sweep: (left % HOUR) / 10_000, hours: Math.floor(left / HOUR) };
}

/** Where a finger is: degrees from twelve. */
export function angle(x: number, y: number, box: { left: number; top: number; width: number; height: number }): number {
  const dx = x - box.left - box.width / 2;
  const dy = y - box.top - box.height / 2;
  return ((Math.atan2(dy, dx) * 180) / Math.PI + 450) % 360;
}

export function onCircle(deg: number, r: number): [number, number] {
  const a = ((deg - 90) * Math.PI) / 180;
  return [MIDDLE + r * Math.cos(a), MIDDLE + r * Math.sin(a)];
}

/** Winding up a timer: ``turned`` degrees from the minute hand, further than
 *  once round for more than an hour. Back at the hand it's nothing, and
 *  letting go there sets nothing. */
export class Winding {
  turned: number;
  private last: number;

  constructor(minuteHand: number, finger: number) {
    this.last = finger;
    this.turned = (((finger - minuteHand) % 360) + 360) % 360;
    // Just behind the hand is a slip, not 59 minutes.
    if (this.turned > 350) this.turned = 0;
  }

  get minutes(): number {
    return Math.round(this.turned / 6);
  }

  to(finger: number): void {
    let d = finger - this.last;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    this.last = finger;
    this.turned = Math.min(MOST, Math.max(0, this.turned + d));
  }
}

/** One colour each, kept while it runs even as others come and go. */
const kept = new Map<string, number>();
export function spread(ids: string[], colours: number): Record<string, number> {
  for (const id of [...kept.keys()]) if (!ids.includes(id)) kept.delete(id);
  for (const id of ids) {
    if (kept.has(id)) continue;
    const used = Array.from({ length: colours }, (_x, i) => [...kept.values()].filter((v) => v === i).length);
    kept.set(id, used.indexOf(Math.min(...used)));
  }
  return Object.fromEntries(ids.map((id) => [id, kept.get(id) ?? 0]));
}
