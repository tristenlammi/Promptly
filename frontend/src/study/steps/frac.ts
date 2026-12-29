/*
 * Exact fractions for what is drawn: bars, pieces and number lines. Marking is
 * the server's (backend/app/study/numbers.py); nothing here says right or wrong.
 */

export interface Frac {
  n: number;
  d: number;
}

export const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : Math.abs(a));

export function frac(n: number, d = 1): Frac {
  const g = gcd(n, d) || 1;
  const s = d < 0 ? -1 : 1;
  return { n: (s * n) / g, d: (s * d) / g };
}

/** "3/4", "7", "-1/2": as the server writes an exact number. */
export function exact(s: string): Frac {
  const [n, d = "1"] = s.split("/");
  return frac(Number(n), Number(d));
}

export const add = (a: Frac, b: Frac) => frac(a.n * b.d + b.n * a.d, a.d * b.d);
export const sub = (a: Frac, b: Frac) => frac(a.n * b.d - b.n * a.d, a.d * b.d);
export const times = (a: Frac, k: number) => frac(a.n * k, a.d);
export const same = (a: Frac, b: Frac) => a.n * b.d === b.n * a.d;
export const num = (a: Frac) => a.n / a.d;
export const put = (a: Frac) => (a.d === 1 ? String(a.n) : `${a.n}/${a.d}`);

/** Whether pieces of 1/k fall exactly on this fraction. */
export const fits = (a: Frac, k: number) => k % a.d === 0;

/** What a learner typed, to draw it: "3/4", "1 3/4", "0,5". Null if it can't be drawn. */
export function typed(text: string): Frac | null {
  const t = text.trim().replace(",", ".");
  let m = /^(-?\d{1,6})$/.exec(t);
  if (m) return frac(Number(m[1]));
  m = /^(?:(\d{1,3})\s+)?(\d{1,4})\s*\/\s*(\d{1,4})$/.exec(t);
  if (m && Number(m[3]) > 0) return frac(Number(m[1] ?? 0) * Number(m[3]) + Number(m[2]), Number(m[3]));
  m = /^(-?\d{1,5})\.(\d{1,3})$/.exec(t);
  if (m) {
    const k = 10 ** m[2].length;
    return frac(Number(m[1]) * k + (m[1].startsWith("-") ? -1 : 1) * Number(m[2]), k);
  }
  return null;
}

export interface Mixed {
  neg: boolean;
  whole: number;
  top: number;
  bottom: number;
}

/** How a mark on a number line is written. Halves of tens stay decimals only if asked. */
export function mixed(a: Frac): Mixed {
  const n = Math.abs(a.n);
  return { neg: a.n < 0, whole: Math.floor(n / a.d), top: n % a.d, bottom: a.d };
}

/** A decimal when the line counts in tenths or hundredths, a fraction otherwise. */
export const isDecimalStep = (step: Frac) => step.d > 1 && [10, 100, 1000].includes(step.d);

export function decimal(a: Frac): string {
  return String(Number(num(a).toFixed(3)));
}

/** A fraction said out loud: "3 over 4", "1 and 3 over 4". */
export function said(a: Frac): string {
  const m = mixed(a);
  const f = m.top ? `${m.top} over ${m.bottom}` : "";
  return `${m.neg ? "minus " : ""}${m.whole && f ? `${m.whole} and ${f}` : f || String(m.whole)}`;
}
