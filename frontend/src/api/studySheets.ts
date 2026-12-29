import { apiClient } from "./client";
import type { Outcome } from "./study";

/**
 * Homework (``/api/study/sheets``) and the weekly line for somebody at home
 * (``/api/study/family``). Every call about a sheet answers with the whole
 * sheet as it now stands.
 *
 * Mirrors ``backend/app/study/sheets_api.py`` and ``family.py``.
 */

export type Pad = "number" | "fraction" | "mixed";
export type SheetMode = "" | "with_me" | "check" | "teach";

export interface SheetTry {
  text: string;
  outcome: Outcome;
  nudge: string;
  /** Whether it counted as a real go at it. */
  real: boolean;
}

export interface SheetQuestion {
  id: string;
  number: string;
  text: string;
  /** What was already written on the paper. */
  written: string;
  /** It couldn't be read well: check the words. */
  unclear: boolean;
  /** "alone": worked out; "shown": seen how, then a similar one; "own": right on the paper already. */
  done: "" | "alone" | "shown" | "own";
  /** Its help is written. */
  ready: boolean;
  /** Made without the teacher, who couldn't be reached. */
  plain: boolean;
  how: "number" | "words";
  pad: Pad;
  unit: string;
  /** A first question to get going, before any answer. */
  first: string;
  hints: string[];
  hints_left: number;
  tries: SheetTry[];
  can_show: boolean;
  /** Real goes left before the answer can be shown. */
  goes_left: number;
  shown: { lines: string[]; answer: string } | null;
  similar: SimilarQuestion | null;
  checked: { outcome: Outcome | "unsure"; say: string } | null;
  asks: { role: "learner" | "teacher"; text: string }[];
  /** What came of "that doesn't look right" about the last go; ``right`` null: it couldn't be settled. */
  look: { right: boolean | null; say: string } | null;
  can_look: boolean;
}

export interface SimilarQuestion {
  kind: "number" | "explain_back";
  /** "explain_back": answered in words. */
  public: { question_md?: string; prompt_md?: string; unit?: string; pad?: Pad };
  tries: { text: string; outcome: Outcome; nudge: string }[];
  done: boolean;
  right: boolean;
  reveal: { answer?: string; explain_md?: string; model_answer_md?: string } | null;
}

export interface HomeworkSheet {
  id: string;
  title: string;
  level: "child" | "teen" | "adult";
  /** The photo is being read. */
  reading: boolean;
  error: string | null;
  mode: SheetMode;
  /** File ids. */
  photos: string[];
  questions: SheetQuestion[];
  left: number;
  finished: boolean;
  /** The short course made from it, if they asked for one. */
  course: string | null;
}

export interface Family {
  /** Who lives here and could see it. */
  can: { id: string; name: string }[];
  shared_with: string[];
  /** Exactly what they see, or would. */
  line: string;
  /** Lines of those who let this person see theirs. */
  from: { id: string; name: string; line: string }[];
}

const SLOW = { timeout: 240_000 };
const at = (id: string, rest = "") => `/study/sheets/${id}${rest}`;
const post = async (url: string, body?: unknown) => (await apiClient.post<HomeworkSheet>(url, body, SLOW)).data;

export const sheetsApi = {
  create: (body: { file_ids?: string[]; text?: string }) => post("/study/sheets", body),
  get: async (id: string) => (await apiClient.get<HomeworkSheet>(at(id))).data,
  edit: async (id: string, body: { mode?: Exclude<SheetMode, "">; questions?: { id?: string; text: string; written?: string }[] }) =>
    (await apiClient.patch<HomeworkSheet>(at(id), body)).data,
  photo: (id: string, fileIds: string[]) => post(at(id, "/photo"), { file_ids: fileIds }),
  check: (id: string) => post(at(id, "/check")),
  teach: async (id: string) => (await apiClient.post<{ subject_id: string }>(at(id, "/teach"), undefined, SLOW)).data,
  open: (id: string, q: string) => post(at(id, `/questions/${q}/open`)),
  attempt: (id: string, q: string, text: string) => post(at(id, `/questions/${q}/try`), { text }),
  look: (id: string, q: string) => post(at(id, `/questions/${q}/look`)),
  hint: (id: string, q: string) => post(at(id, `/questions/${q}/hint`)),
  show: (id: string, q: string) => post(at(id, `/questions/${q}/show`)),
  similar: (id: string, q: string, text: string, giveUp = false) => post(at(id, `/questions/${q}/similar`), { text, give_up: giveUp }),
  ask: (id: string, q: string, text: string) => post(at(id, `/questions/${q}/ask`), { text }),
};

export const familyApi = {
  get: async () => (await apiClient.get<Family>("/study/family")).data,
  set: async (userIds: string[]) => (await apiClient.put<Family>("/study/family", { user_ids: userIds })).data,
};
