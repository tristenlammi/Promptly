import type { CSSProperties } from "react";
import type { DiffLine } from "./parsePatch";

/** One coloured token of a line (from shiki: `htmlStyle` carries `--shiki-light` / `--shiki-dark`). */
export interface Tok {
  content: string;
  htmlStyle?: unknown;
}

/** A run of a line's text with one colour and one word mark. */
export interface Piece {
  text: string;
  style?: CSSProperties;
  changed: boolean;
}

/**
 * Cuts a line into pieces at both the syntax tokens' edges and the word marks' edges, so a word
 * can be marked and coloured at once. Tokens that do not spell the line are ignored (plain text).
 */
export function linePieces(text: string, tokens: Tok[] | undefined, segments: DiffLine["segments"]): Piece[] {
  const toks = tokens && tokens.map((t) => t.content).join("") === text ? tokens : undefined;
  const segs = segments && segments.map((s) => s.text).join("") === text ? segments : undefined;
  if (!toks && !segs) return [{ text, changed: false }];
  if (!segs) return toks!.map((t) => ({ text: t.content, style: t.htmlStyle as CSSProperties | undefined, changed: false }));
  if (!toks) return segs.map((s) => ({ text: s.text, changed: s.changed }));
  const out: Piece[] = [];
  let ti = 0;
  let si = 0;
  let tOff = 0;
  let sOff = 0;
  while (ti < toks.length && si < segs.length) {
    const t = toks[ti]!;
    const s = segs[si]!;
    const tLeft = t.content.length - tOff;
    const sLeft = s.text.length - sOff;
    const n = Math.min(tLeft, sLeft);
    if (n > 0) {
      const piece = t.content.slice(tOff, tOff + n);
      const style = t.htmlStyle as CSSProperties | undefined;
      const prev = out[out.length - 1];
      if (prev && prev.style === style && prev.changed === s.changed) prev.text += piece;
      else out.push({ text: piece, style, changed: s.changed });
    }
    tOff += n;
    sOff += n;
    if (tOff >= t.content.length) {
      ti++;
      tOff = 0;
    }
    if (sOff >= s.text.length) {
      si++;
      sOff = 0;
    }
  }
  return out;
}
