import type { CodeCheck, Figure, Opt, PublicByKind, Step, StepKind, Try, WStep } from "@/api/study";

import type { RunResult } from "../code/runner";
import { figureAnswer, initialFigureState, stateFromAnswer, type FigureState } from "../figures/Figure";

/*
 * What the learner has entered on a step so far (a draft), whether it is
 * enough to send, and the exact object the server wants for each kind.
 * Pure, so the shapes are tested once here and not in every renderer.
 */

export interface Draft {
  optionId: string | null;
  lineId: string | null;
  order: string[];
  /** left id → right id */
  pairs: Record<string, string>;
  /** worked-example step id → option id */
  blanks: Record<string, string>;
  text: string;
  /** Where an explore step's figure is set. */
  fig: FigureState | null;
  /** A write-code step: the code, the last run, and the code that run was of. */
  code: string;
  run: RunResult | null;
  ranCode: string | null;
  /** The step's own answer failed its own checks: it proves nothing. */
  faulty: boolean;
  /** A fraction in its boxes. */
  whole: string;
  top: string;
  bottom: string;
  /** Fraction bars: how many pieces it is cut into, and which are shaded. */
  pieces: number | null;
  shaded: number[];
  /** Where the point stands on a number line, as an exact number. */
  point: string | null;
  /** Word tiles in the sentence, in order. */
  tiles: string[];
  /** Keys tapped (MIDI numbers). */
  notes: number[];
  /** Something done away from the screen: how it went, and how many notes were heard. */
  went: "easy" | "getting" | "hard" | null;
  heard: number | null;
}

export function emptyDraft(step?: Pick<Step, "kind" | "public">): Draft {
  const d: Draft = { optionId: null, lineId: null, order: [], pairs: {}, blanks: {}, text: "", fig: null, code: "", run: null, ranCode: null, faulty: false, whole: "", top: "", bottom: "", pieces: null, shaded: [], point: null, tiles: [], notes: [], went: null, heard: null };
  if (step?.kind === "order_steps") d.order = (step.public as { items: Opt[] }).items.map((i) => i.id);
  if (step?.kind === "explore") d.fig = initialFigureState((step.public as { figure: Figure }).figure);
  if (step?.kind === "write_code") d.code = (step.public as { starter: string }).starter;
  if (step?.kind === "bars") d.pieces = 1;
  return d;
}

/** The boxes of a fraction as it is written: "3/4", "1 3/4", or a whole number on its own. */
export function fractionText(d: Pick<Draft, "whole" | "top" | "bottom">): string {
  const f = d.top && d.bottom ? `${d.top}/${d.bottom}` : d.top;
  return [d.whole, f].filter(Boolean).join(" ");
}

const inBoxes = (step: Pick<Step, "kind" | "public">) => (step.kind === "bars" ? (step.public as PublicByKind["bars"]).mode !== "shade" : step.kind === "number" && (step.public as PublicByKind["number"]).pad !== "number");

export const CODE_MAX = 8000;

export const WRITTEN_MIN = 2;
export const WRITTEN_MAX = 4000;
/** A capstone answer draws several ideas together: more room. */
export const CAPSTONE_MAX = 8000;

const blankSteps = (steps: WStep[]) => steps.filter((s): s is Extract<WStep, { blank: true }> => s.blank);

/** Enough has been entered to check the answer. */
export function isReady(step: Pick<Step, "kind" | "public" | "turns">, d: Draft): boolean {
  switch (step.kind) {
    case "explain":
      return true;
    case "predict":
    case "mcq":
      return d.optionId !== null;
    case "spot_error":
      return d.lineId !== null;
    case "order_steps": {
      const items = (step.public as { items: Opt[] }).items;
      return d.order.length === items.length && new Set(d.order).size === items.length;
    }
    case "match_pairs": {
      const p = step.public as { left: Opt[]; right: Opt[] };
      const rights = Object.values(d.pairs);
      return p.left.every((l) => d.pairs[l.id]) && new Set(rights).size === rights.length && rights.length === p.left.length;
    }
    case "worked_example":
      return blankSteps((step.public as { steps: WStep[] }).steps).every((s) => d.blanks[s.id]);
    case "explain_back":
    case "scenario": {
      const n = d.text.trim().length;
      return n >= WRITTEN_MIN && n <= WRITTEN_MAX;
    }
    case "capstone": {
      const n = d.text.trim().length;
      return n >= WRITTEN_MIN && n <= CAPSTONE_MAX;
    }
    case "teach_student":
      return step.turns.some((t) => t.role === "learner");
    case "explore": {
      // A figure nobody has touched isn't an answer.
      const fig = (step.public as { figure: Figure }).figure;
      return !!d.fig && (fig.type === "parts" ? d.fig.partId !== null : d.fig.touched);
    }
    case "write_code":
      // Handed in only after a run of exactly this code.
      return d.code.trim().length > 0 && d.code.length <= CODE_MAX && !!d.run && !d.run.unavailable && d.ranCode === d.code;
    case "number":
    case "bars":
      if (step.kind === "bars" && !inBoxes(step)) return (d.pieces ?? 1) > 1 && d.shaded.length > 0;
      if (!inBoxes(step)) return /\d/.test(d.text);
      // A whole number alone is an answer; a half-filled fraction isn't.
      return d.bottom ? /[1-9]/.test(d.bottom) && d.top !== "" : (d.top !== "") !== (d.whole !== "");
    case "number_line":
      return d.point !== null;
    case "build_sentence":
      return d.tiles.length > 0;
    case "tap_notes": {
      const p = step.public as PublicByKind["tap_notes"];
      return d.notes.length >= (p.in_order ? p.count : 1);
    }
    case "do_it":
      return d.went !== null;
  }
}

/** The ``answer`` object for ``POST /steps/{id}/answer``. */
export function buildAnswer(step: Pick<Step, "kind" | "public">, d: Draft): Record<string, unknown> {
  switch (step.kind) {
    case "explain":
    case "teach_student":
      return {};
    case "predict":
    case "mcq":
      return { option_id: d.optionId };
    case "spot_error":
      return { line_id: d.lineId };
    case "order_steps":
      return { order: [...d.order] };
    case "match_pairs": {
      const left = (step.public as { left: Opt[] }).left;
      return { pairs: Object.fromEntries(left.filter((l) => d.pairs[l.id]).map((l) => [l.id, d.pairs[l.id]])) };
    }
    case "worked_example": {
      const ids = blankSteps((step.public as { steps: WStep[] }).steps).map((s) => s.id);
      return { blanks: Object.fromEntries(ids.filter((id) => d.blanks[id]).map((id) => [id, d.blanks[id]])) };
    }
    case "explain_back":
    case "scenario":
      return { text: d.text.trim().slice(0, WRITTEN_MAX) };
    case "capstone":
      return { text: d.text.trim().slice(0, CAPSTONE_MAX) };
    case "explore": {
      const fig = (step.public as { figure: Figure }).figure;
      return { ...figureAnswer(fig, d.fig ?? initialFigureState(fig)) };
    }
    case "write_code": {
      const checks = (step.public as { run: { checks: CodeCheck[] } }).run.checks;
      return {
        code: d.code,
        results: Object.fromEntries(checks.map((c) => [c.id, d.run?.results[c.id] === true])),
        output: (d.run?.output ?? "").slice(0, 2000),
        error: (d.run?.error ?? "").slice(0, 500),
        ...(d.faulty ? { faulty: true } : {}),
      };
    }
    case "number":
      return { text: inBoxes(step) ? fractionText(d) : d.text.trim() };
    case "bars":
      return inBoxes(step) ? { text: fractionText(d), ...((d.pieces ?? 1) > 1 ? { pieces: d.pieces } : {}) } : { pieces: d.pieces, shaded: d.shaded.length };
    case "number_line":
      return { value: d.point };
    case "build_sentence":
      return { order: [...d.tiles] };
    case "tap_notes":
      return { notes: [...d.notes] };
    case "do_it":
      return { went: d.went, ...(d.heard !== null ? { heard: d.heard } : {}) };
  }
}

export const DONT_KNOW = { dont_know: true } as const;

/** "I don't know" is offered on every graded kind except the student chat. */
export const canSayDontKnow = (kind: StepKind) => kind !== "explain" && kind !== "teach_student" && kind !== "do_it";

/** Kinds the server marks by itself, at once; the rest wait on the teacher. */
export const isInstant = (kind: StepKind) => !["explain_back", "scenario", "teach_student", "capstone"].includes(kind);

/** Tapping an answer is the answer: no button after it. */
export const isTap = (kind: StepKind) => kind === "mcq" || kind === "predict" || kind === "spot_error";

/** What stays for the second go: everything that was right, and written words whole. */
export function secondGo(step: Pick<Step, "kind" | "public">, t: Try): Draft {
  const was = draftFromAnswer({ ...step, answer: t.answer });
  const kept = t.kept ?? {};
  const d = emptyDraft(step);
  switch (step.kind) {
    case "match_pairs":
      return { ...d, pairs: Object.fromEntries((kept.pairs ?? []).filter((l) => was.pairs[l]).map((l) => [l, was.pairs[l]])) };
    case "worked_example":
      return { ...d, blanks: Object.fromEntries((kept.blanks ?? []).filter((b) => was.blanks[b]).map((b) => [b, was.blanks[b]])) };
    case "build_sentence":
      return { ...d, tiles: was.tiles.slice(0, kept.first ?? 0) };
    case "tap_notes":
      return { ...d, notes: kept.notes ?? was.notes.slice(0, kept.first ?? 0) };
    case "bars":
      return { ...d, pieces: was.pieces ?? 1 };
    case "mcq":
    case "predict":
    case "spot_error":
    case "number":
      return d;
    default:
      // Order, a figure, a number line, words and code: carry on from where it was.
      return was;
  }
}

/** A draft rebuilt from what was sent, to show an answered step again. */
export function draftFromAnswer(step: Pick<Step, "kind" | "public" | "answer">): Draft {
  const d = emptyDraft(step);
  const a = (step.answer ?? {}) as Record<string, unknown>;
  if (typeof a.option_id === "string") d.optionId = a.option_id;
  if (typeof a.line_id === "string") d.lineId = a.line_id;
  if (Array.isArray(a.order)) d.order = a.order.filter((x): x is string => typeof x === "string");
  if (a.pairs && typeof a.pairs === "object") d.pairs = { ...(a.pairs as Record<string, string>) };
  if (a.blanks && typeof a.blanks === "object") d.blanks = { ...(a.blanks as Record<string, string>) };
  if (typeof a.text === "string") d.text = a.text;
  if (step.kind === "explore") d.fig = stateFromAnswer((step.public as { figure: Figure }).figure, step.answer);
  if (step.kind === "write_code") {
    if (typeof a.code === "string") d.code = a.code;
    if (a.results && typeof a.results === "object") {
      d.run = { results: a.results as Record<string, boolean>, got: {}, output: typeof a.output === "string" ? a.output : "", error: typeof a.error === "string" ? a.error : "" };
      d.ranCode = d.code;
    }
    d.faulty = a.faulty === true;
  }
  if (inBoxes(step)) {
    const m = /^(?:(-?\d+)\s+)?(-?\d+)(?:\/(\d+))?$/.exec(d.text.trim());
    if (m) [d.whole, d.top, d.bottom] = [m[1] ?? "", m[2] ?? "", m[3] ?? ""];
  }
  if (typeof a.pieces === "number") d.pieces = a.pieces;
  if (typeof a.shaded === "number") d.shaded = Array.from({ length: a.shaded }, (_, i) => i);
  if (step.kind === "number_line" && typeof a.value === "string") d.point = a.value;
  if (step.kind === "build_sentence") d.tiles = d.order;
  if (Array.isArray(a.notes)) d.notes = a.notes.filter((x): x is number => typeof x === "number");
  if (a.went === "easy" || a.went === "getting" || a.went === "hard") d.went = a.went;
  if (typeof a.heard === "number") d.heard = a.heard;
  return d;
}

/** Move the item at ``from`` to ``to`` (order-the-steps: buttons and drag). */
export function moveItem(order: string[], from: number, to: number): string[] {
  if (from === to || from < 0 || to < 0 || from >= order.length || to >= order.length) return order;
  const next = [...order];
  const [x] = next.splice(from, 1);
  next.splice(to, 0, x);
  return next;
}

/** Pair ``left`` with ``right``; a right side already used elsewhere moves here. */
export function setPair(pairs: Record<string, string>, left: string, right: string): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [l, r] of Object.entries(pairs)) if (l !== left && r !== right) next[l] = r;
  next[left] = right;
  return next;
}

export function clearPair(pairs: Record<string, string>, left: string): Record<string, string> {
  const next = { ...pairs };
  delete next[left];
  return next;
}

/** The kinds answered in writing: these can be dictated. */
export const isWritten = (kind: StepKind) => kind === "explain_back" || kind === "scenario" || kind === "capstone";
