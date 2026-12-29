import { isAxiosError } from "axios";

import { apiClient } from "./client";

/**
 * Study (``/api/study``): a teacher. A subject is a course of small ideas;
 * each has a small lesson written in one go, so moving from step to step is
 * instant. Nothing streams: plain JSON calls, and the few that wait on the
 * model answer "still at it" and are asked again (``study/waiting.ts``).
 *
 * Mirrors ``backend/app/study/router.py``. Homework is in ``studySheets.ts``.
 */

export type Depth = "overview" | "solid" | "deep";
export type Level = "child" | "teen" | "adult";
export type SubjectStatus = "building" | "failed" | "active" | "complete";
export type BuildStage = "queued" | "sources" | "plan" | "saving" | "done" | "failed";

export interface Progress {
  total: number;
  done: number;
  learning: number;
  percent: number;
}

export interface Build {
  stage: BuildStage;
  progress: number;
  error: string | null;
}

/** What sort of thing the next lesson is, for its picture. */
export type Art = "" | "notes" | "bars" | "line" | "number" | "words" | "code";

export interface Subject {
  id: string;
  /** A course, or a sheet of homework on its own. */
  kind: "course" | "sheet";
  title: string;
  goal: string;
  prior: string;
  depth: Depth;
  level: Level;
  status: SubjectStatus;
  summary: string;
  use_web: boolean;
  archived: boolean;
  build: Build;
  progress: Progress;
  /** ``ready``: its lesson is written, so Start is instant. */
  next_concept: { id: string; title: string; started: boolean; ready: boolean; art: Art } | null;
  /** The applied task that comes next (a finished unit's, or the final one). */
  next_capstone: { scope: "unit" | "final"; unit_id: string | null; title: string } | null;
  /** Learned ideas whose review is due now. */
  due_count: number;
  /** When the next learned idea comes back. */
  back_at: string | null;
  sheet: { total: number; left: number } | null;
  capstone: Capstone | null;
  /** -1 slower, 1 faster: what they asked for, remembered. */
  pace: number;
  /** What they asked for more or less of. */
  likes: string[];
  /** The language a programming subject teaches, when its code can be run here. */
  code_lang?: string | null;
  /** Who gave this course, on a copy someone shared. */
  shared_from?: string | null;
  created_at: string;
  updated_at: string;
  last_studied_at: string | null;
}

/** Where a unit's (or the subject's) applied task is up to. */
export interface Capstone {
  status: "passed" | "open" | "closed";
  tries: number;
  outcome: Outcome;
  met: number;
  points: number;
  at: string;
}

/** Days studied: honest counts, nothing to protect. */
export interface StudyStats {
  today: boolean;
  /** Monday to Sunday of this week. */
  days: boolean[];
  week: number;
  streak: number;
  total: number;
}

export interface StudyHome {
  subjects: Subject[];
  due_total: number;
  stats: StudyStats;
  prefs: Prefs;
}

export type ConceptState = "new" | "learning" | "mastered" | "known";

export interface Concept {
  id: string;
  unit_id: string;
  position: number;
  title: string;
  summary: string;
  objectives: string[];
  nature: "fact" | "process" | "principle" | "skill";
  prereqs: string[];
  mastery: number;
  state: ConceptState;
  locked: boolean;
  origin: "planned" | "gap";
  reason: string;
  gap_for: string | null;
  steps_done: number;
  sources: number[];
  last_seen_at: string | null;
  mastered_at: string | null;
  /** When it next comes back for review (learned ideas only). */
  due_at: string | null;
  due: boolean;
  reviews: number;
  lapses: number;
  /** What you can do once it's learned, in a few words. */
  can: string;
  tool?: string;
}

export interface Unit {
  id: string;
  position: number;
  title: string;
  summary: string;
  capstone: Capstone | null;
  /** False: still only a heading, planned when it's its turn. */
  planned: boolean;
  concepts: Concept[];
}

export interface Source {
  n: number;
  kind: "web" | "file" | "note" | "link";
  title: string;
  url: string | null;
  file_id: string | null;
  note_id: string | null;
  /** False: it couldn't be read, and ``note`` says why. */
  read: boolean;
  note: string;
  pages: number | null;
}

export interface Misconception {
  id: string;
  concept_id: string;
  label: string;
  detail: string;
  resolved: boolean;
  last_seen_at: string;
}

export type Outcome = "correct" | "partial" | "wrong";

/** What a sitting came to: what they can do now, not points. */
export interface SittingSummary {
  reviewed: number;
  remembered: number;
  slipped: number;
  reopened: string[];
  /** A review sitting only. */
  left?: number;
  steps?: number;
  graded?: number;
  correct?: number;
  mastered?: string[];
  can?: string[];
  worked_on?: string[];
  back_at?: string | null;
  gaps_added?: string[];
  parked?: string[];
  next?: string | null;
  subject_complete?: boolean;
  capstones?: { scope: "unit" | "final"; title: string; outcome: Outcome }[];
}

export interface Session {
  id: string;
  subject_id: string;
  kind: "lesson" | "review" | "placement";
  status: "active" | "done";
  started_at: string;
  ended_at: string | null;
  /** How long they picked, and about how much of it is left. */
  minutes: number | null;
  minutes_left: number | null;
  spent: number;
  target_steps: number;
  focus_concept_id: string | null;
  summary: SittingSummary | null;
  steps?: Step[];
}

export interface SubjectFull extends Subject {
  units: Unit[];
  /** The last change to the plan, while it can be taken back. */
  can_undo: { wish: string; say: string } | null;
  sources: Source[];
  misconceptions: Misconception[];
  active_session: Session | null;
}

export type StepKind =
  | "explain"
  | "predict"
  | "mcq"
  | "order_steps"
  | "match_pairs"
  | "spot_error"
  | "worked_example"
  | "explain_back"
  | "scenario"
  | "teach_student"
  | "capstone"
  | "explore"
  | "write_code"
  | "number"
  | "bars"
  | "number_line"
  | "build_sentence"
  | "tap_notes"
  | "do_it";

/** An exact number as the server writes it: "3/4", "7", "-1/2". */
export type Exact = string;

/** A slider: a named number with a range, a step and where it starts. */
export interface Control {
  name: string;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  value: number;
}

/** Something the learner can work: drawn by the app from this data, never markup. */
export type Figure =
  | { type: "plot"; title: string; expr: string; params: Control[]; x: { min: number; max: number; label: string }; y: { min: number; max: number; label: string } }
  | {
      type: "scale";
      title: string;
      min: number;
      max: number;
      step: number;
      value: number;
      unit: string;
      marks: { value: number; label: string }[];
      readout?: { label: string; expr: string; unit: string; decimals: number };
    }
  | { type: "parts"; title: string; layout: "layers" | "rings" | "row" | "grid"; parts: { id: string; label: string; note: string }[] }
  | { type: "table"; title: string; inputs: Control[]; outputs: { label: string; expr: string; unit: string; decimals: number }[] };

/** What an explore step's answer is: slider values, a point on the scale, or a part. */
export type FigureAnswer = { values: Record<string, number> } | { value: number } | { part_id: string };

export interface CodeCheck {
  id: string;
  call: string;
  expect: unknown;
  label: string;
}

export interface Opt {
  id: string;
  text: string;
}

export type WStep =
  | { id: string; blank: false; text_md: string }
  | { id: string; blank: true; text_md: string; options: Opt[] };

export interface DiagramNode {
  id: string;
  label: string;
  note: string;
  parent?: string | null;
}

export type Diagram =
  | { type: "flow" | "cycle"; title: string; nodes: DiagramNode[]; edges: { from: string; to: string; label: string }[] }
  | { type: "tree"; title: string; nodes: (DiagramNode & { parent: string | null })[] }
  | { type: "timeline"; title: string; items: { label: string; when: string; note: string }[] }
  | { type: "compare"; title: string; columns: string[]; rows: { label: string; cells: string[] }[] }
  | { type: "bars"; title: string; unit: string; bars: { label: string; value: number }[] };

export type ExplainAngle = "plain" | "analogy" | "example" | "step_by_step" | "contrast";

/** What each kind shows before it is answered. */
export interface PublicByKind {
  explain: { title: string; body_md: string; key_points: string[]; diagram: Diagram | null; figure?: Figure; angle: ExplainAngle; sources: number[] };
  /** ``targets``: the point(s) a plot's curve must be brought through. */
  explore: { prompt_md: string; figure: Figure; targets?: { x: number; y: number }[]; sources: number[] };
  /** ``run`` is for the sandbox only (the checks and a known-good answer): never shown. */
  write_code: { prompt_md: string; lang: "javascript"; starter: string; run: { checks: CodeCheck[]; solution: string }; sources: number[] };
  predict: { setup_md: string; question_md: string; options: Opt[]; sources: number[] };
  mcq: { question_md: string; options: Opt[]; sources: number[] };
  order_steps: { prompt_md: string; items: Opt[]; sources: number[] };
  match_pairs: { prompt_md: string; left: Opt[]; right: Opt[]; sources: number[] };
  spot_error: { intro_md: string; lines: Opt[]; sources: number[] };
  worked_example: { problem_md: string; steps: WStep[]; sources: number[] };
  explain_back: { prompt_md: string; sources: number[] };
  scenario: { scenario_md: string; question_md: string; sources: number[] };
  teach_student: { student_name: string; opening_md: string; max_turns: number; sources: number[] };
  capstone: { task_md: string; scope: "unit" | "final"; title: string; concepts: { id: string; title: string }[]; sources: number[] };
  number: { question_md: string; unit: string; pad: "number" | "fraction" | "mixed"; sources: number[] };
  /** "shade": cut one bar and shade it. "add"/"take": two bars, cut alike, and type the answer. */
  bars: { question_md: string; mode: "shade" | "add" | "take"; pieces: number[]; bars?: { top: number; bottom: number }[]; sources: number[] };
  number_line: { question_md: string; from: Exact; to: Exact; step: Exact; marks: Exact[]; start: Exact; unit: string; sources: number[] };
  build_sentence: { prompt_md: string; tiles: Opt[]; lang: string; sources: number[] };
  /** Piano keys ``low`` to ``high`` (MIDI numbers). */
  tap_notes: { prompt_md: string; low: number; high: number; in_order: boolean; names: boolean; count: number; sources: number[] };
  /** Something to do away from the screen; with ``notes`` the browser can listen along. */
  do_it: { prompt_md: string; how: string[]; seconds: number | null; beat: number | null; notes: { midi: number; name: string }[] | null; sources: number[] };
}

/** The answer key, once answered. */
export interface RevealByKind {
  explain: Record<string, never>;
  explore: { solution: FigureAnswer; goal: Record<string, unknown>; figure: Figure; explain_md: string };
  write_code: { solution: string; explain_md: string; checks: { id: string; label: string }[] };
  predict: { correct_id: string; notes: Record<string, string>; misconceptions: Record<string, string>; explain_md: string };
  mcq: RevealByKind["predict"];
  order_steps: { order: string[]; explain_md: string };
  match_pairs: { pairs: Record<string, string>; explain_md: string };
  spot_error: { error_id: string; explain_md: string; correction: string; misconception: string };
  worked_example: { blanks: Record<string, string>; notes: Record<string, string> };
  explain_back: { rubric: string[]; model_answer_md: string };
  scenario: RevealByKind["explain_back"];
  teach_student: { misconception: string; rubric: string[]; model_answer_md: string };
  /** ``rubric_concepts[i]`` is the id of the idea rubric point ``i`` shows. */
  capstone: { rubric: string[]; rubric_concepts: string[]; model_answer_md: string };
  number: { answer: string; value: Exact; calc: string; explain_md: string };
  bars: { answer: string; value: Exact; explain_md: string; together?: number };
  number_line: { answer: string; value: Exact; explain_md: string };
  build_sentence: { answer: string; right: string[][]; explain_md: string };
  tap_notes: { answer: string; notes: number[]; explain_md: string };
  do_it: { explain_md: string };
}

export interface Grade {
  outcome: Outcome;
  feedback_md?: string;
  misconception?: string | null;
  detail?: Record<string, unknown>;
  gap_concept_id?: string | null;
}

export interface Turn {
  role: "learner" | "student";
  text: string;
  resolved?: boolean;
}

export interface Ask {
  role: "learner" | "teacher";
  text: string;
  mode?: string;
  /** Something the teacher offers to change; the learner taps it. */
  do?: Steer | "plan" | null;
  wish?: string;
}

/** Changing the lesson on the spot. */
export type Steer = "another_way" | "easier" | "harder" | "shorter";
export type Went = "easy" | "getting" | "hard";

/** A go that didn't close the step: what was off, and what was right and stays. */
export interface Try {
  answer: Record<string, unknown>;
  outcome: Outcome;
  nudge: string;
  kept: { first?: number; not?: string[]; pairs?: string[]; blanks?: string[]; notes?: number[]; pieces?: number; met?: number[] } | null;
}

export interface Step<K extends StepKind = StepKind> {
  id: string;
  session_id: string;
  subject_id: string;
  concept_id: string;
  position: number;
  kind: K;
  role: "" | "recall" | "test_out" | "placement" | "review" | "capstone";
  status: "pending" | "answered" | "skipped";
  graded: boolean;
  /** Its place in the small lesson. */
  use: "open" | "explain" | "way" | "check" | "hard";
  /** Made without the teacher, who couldn't be reached. */
  plain: boolean;
  public: PublicByKind[K];
  hints_shown: string[];
  hints_left: number;
  tries: Try[];
  confidence: 1 | 2 | 3 | null;
  answer: Record<string, unknown> | null;
  turns: Turn[];
  turns_left?: number;
  asks: Ask[];
  grade: Grade | null;
  /** Answered but counted for nothing: the question itself was no good. */
  void?: boolean;
  /** "That doesn't look right": where looking again is up to. */
  objection?: { state: "looking" | "done"; agreed: boolean | null; say: string } | null;
  /** The teacher couldn't mark it: a good answer to hold theirs next to. */
  self_check?: { points: string[]; model_answer_md: string } | null;
  /** The answer is saved: being marked, or (with why) it couldn't be. */
  marking?: { state: "marking" | "failed"; message: string | null } | null;
  /** Marked, and not gone on from yet: the result is still to be read. */
  unseen?: boolean;
  reveal: RevealByKind[K] | null;
  created_at: string;
  answered_at: string | null;
}

export type Change =
  | { type: "mastery"; concept_id: string; before: number; after: number }
  | { type: "mastered"; concept_id: string; title: string; by: "lesson" | "test_out" }
  | { type: "relearn"; concept_id: string; title: string }
  | { type: "gap_added"; concept_id: string; title: string; reason: string; for_concept_id: string }
  /** A review answer: the rating it earned (1 again … 4 easy) and when it comes back. */
  | { type: "review"; concept_id: string; rating: 1 | 2 | 3 | 4; next_days: number | null }
  | { type: "capstone"; scope: "unit" | "final"; unit_id: string | null; title: string; outcome: Outcome; status: "passed" | "open" | "closed"; reopened: string[] }
  | { type: "subject_complete" };

export interface NextReply {
  done: boolean;
  /** Still being written: ask again. */
  preparing?: boolean;
  step: Step | null;
  concept: Concept | null;
  session: Session;
  subject_status: SubjectStatus;
  /** The subject the step belongs to (a review can span subjects). */
  subject?: { id: string; title: string; level: Level };
  /** What the last answer brought about after its result was shown. */
  news?: Change[];
}

export interface ReportRow {
  id: string;
  title: string;
  summary: string;
  mastery: number;
  state: ConceptState;
  mastered_at: string | null;
  steps: number;
}

export interface Report {
  subject: Subject;
  finished: boolean;
  totals: { concepts: number; known_before: number; steps: number; lessons: number };
  units: { id: string; title: string; capstone: Capstone | null; solid: ReportRow[] }[];
  shaky: (ReportRow & { why: string })[];
  added: (ReportRow & { reason: string; for: string | null })[];
  capstone: Capstone | null;
  sources: { n: number; kind: Source["kind"]; title: string; url: string | null }[];
  next: { title: string; why: string }[];
}

export interface Remind {
  on: boolean;
  /** "HH:MM", in the person's own time zone. */
  time: string;
}

export interface AnswerReply {
  step: Step;
  changes: Change[];
  concept: Concept;
  progress: Progress;
  subject_status: SubjectStatus;
}

/** Who a course was given to, and who it couldn't be (with why). */
export interface ShareReply {
  given: { user_id: string; name: string }[];
  skipped: { user_id: string; name: string; reason: string }[];
}

export type AskMode = "question" | "simpler" | "analogy" | "example" | "deeper";

export type Minutes = 5 | 10 | 20;

export interface Prefs {
  level: Level;
  /** Nobody has said yet who is learning: ask once. */
  ask_level: boolean;
  minutes: Minutes;
  /** An admin has fixed the level for this account. */
  level_locked: boolean;
  levels: Level[];
  depths: Depth[];
  remind: Remind;
}

export interface VoiceSupport {
  /** Steps can be read aloud. */
  listen: boolean;
  /** Written answers can be dictated. */
  speak: boolean;
}

export interface NewSubject {
  title: string;
  goal?: string;
  prior?: string;
  depth?: Depth;
  level?: Level;
  use_web?: boolean;
  file_ids?: string[];
  note_ids?: string[];
  links?: string[];
  /** Words it comes from: "teach me this", from elsewhere. */
  about?: string;
}

export interface Material {
  file_ids?: string[];
  note_ids?: string[];
  links?: string[];
}

/** Calls that wait on the teacher. A real model can take most of a minute for one
 *  answer, and is asked again when its answer can't be used: the usual 30 seconds gave
 *  up on work that then finished with nobody listening. */
const SLOW = { timeout: 240_000 };

/** Marking and the next step: the server answers within about 20 seconds either way
 *  ("still at it" is an answer), and ``study/waiting.ts`` asks again. */
const POLL = { timeout: 60_000, params: { poll: 1 } };

export const studyApi = {
  async prefs(): Promise<Prefs> {
    return (await apiClient.get<Prefs>("/study/prefs")).data;
  },
  async setPrefs(body: { level?: Level; minutes?: Minutes; remind?: Remind }): Promise<Prefs> {
    return (await apiClient.put<Prefs>("/study/prefs", body)).data;
  },
  async voice(): Promise<VoiceSupport> {
    return (await apiClient.get<VoiceSupport>("/study/voice")).data;
  },
  async subjects(): Promise<Subject[]> {
    return (await apiClient.get<{ subjects: Subject[] }>("/study/subjects")).data.subjects;
  },
  async home(): Promise<StudyHome> {
    return (await apiClient.get<StudyHome>("/study/subjects")).data;
  },
  /** A review sitting over what is due: one subject's, or everything's. */
  async startReview(subjectId?: string): Promise<Session> {
    return (await apiClient.post<{ session: Session }>("/study/reviews", subjectId ? { subject_id: subjectId } : {}, SLOW)).data.session;
  },
  async report(id: string): Promise<Report> {
    return (await apiClient.get<Report>(`/study/subjects/${id}/report`)).data;
  },
  async suggestNext(id: string): Promise<{ title: string; why: string }[]> {
    return (await apiClient.post<{ next: { title: string; why: string }[] }>(`/study/subjects/${id}/report/suggest`, undefined, SLOW)).data.next;
  },
  async create(body: NewSubject): Promise<Subject> {
    return (await apiClient.post<Subject>("/study/subjects", body)).data;
  },
  async build(id: string): Promise<{ status: SubjectStatus } & Build> {
    return (await apiClient.get<{ status: SubjectStatus } & Build>(`/study/subjects/${id}/build`)).data;
  },
  async retry(id: string): Promise<Subject> {
    return (await apiClient.post<Subject>(`/study/subjects/${id}/retry`)).data;
  },
  async subject(id: string): Promise<SubjectFull> {
    return (await apiClient.get<SubjectFull>(`/study/subjects/${id}`)).data;
  },
  async patch(id: string, body: { title?: string; archived?: boolean; level?: Level; pace?: "slower" | "right" | "faster" }): Promise<SubjectFull> {
    return (await apiClient.patch<SubjectFull>(`/study/subjects/${id}`, body)).data;
  },
  /** Give a copy of the course (never your progress) to other people. */
  async share(id: string, userIds: string[]): Promise<ShareReply> {
    return (await apiClient.post<ShareReply>(`/study/subjects/${id}/share`, { user_ids: userIds })).data;
  },
  async remove(id: string): Promise<void> {
    await apiClient.delete(`/study/subjects/${id}`);
  },
  /** Files, notes or links to teach from; what can't be read says so in ``sources``. */
  async addMaterial(id: string, body: Material): Promise<{ added: Source[]; subject: SubjectFull }> {
    return (await apiClient.post<{ added: Source[]; subject: SubjectFull }>(`/study/subjects/${id}/material`, body, SLOW)).data;
  },
  async removeMaterial(id: string, n: number): Promise<SubjectFull> {
    return (await apiClient.delete<SubjectFull>(`/study/subjects/${id}/material/${n}`)).data;
  },
  /** "More blues, less theory": the plan changes, and can be put back. */
  async changePlan(id: string, wish: string): Promise<{ say: string; changed: boolean; subject: SubjectFull }> {
    return (await apiClient.post<{ say: string; changed: boolean; subject: SubjectFull }>(`/study/subjects/${id}/plan`, { wish }, SLOW)).data;
  },
  async undoPlan(id: string): Promise<SubjectFull> {
    return (await apiClient.post<SubjectFull>(`/study/subjects/${id}/plan/undo`)).data;
  },
  async startSession(id: string, body: { concept_id?: string; test_out?: boolean; minutes?: Minutes } = {}): Promise<Session> {
    return (await apiClient.post<{ session: Session }>(`/study/subjects/${id}/sessions`, body, SLOW)).data.session;
  },
  /** One ask for the next step; it may say ``preparing``. Pages use ``nextStep``. */
  async next(sessionId: string): Promise<NextReply> {
    return (await apiClient.post<NextReply>(`/study/sessions/${sessionId}/next`, undefined, POLL)).data;
  },
  async session(sessionId: string): Promise<{ session: Session; subject: { id: string; title: string; level: Level } }> {
    return (await apiClient.get<{ session: Session; subject: { id: string; title: string; level: Level } }>(`/study/sessions/${sessionId}`)).data;
  },
  /** Keep the lesson as a page in Notes. */
  async keep(sessionId: string): Promise<{ note_id: string }> {
    return (await apiClient.post<{ note_id: string }>(`/study/sessions/${sessionId}/note`)).data;
  },
  async end(sessionId: string): Promise<Session> {
    return (await apiClient.post<{ session: Session }>(`/study/sessions/${sessionId}/end`)).data.session;
  },
  /** Saves the answer; the step may come back still ``marking``. Pages use ``sendAnswer``. */
  async answer(stepId: string, answer: Record<string, unknown>, confidence?: 1 | 2 | 3 | null): Promise<AnswerReply> {
    const body: Record<string, unknown> = { answer };
    if (confidence) body.confidence = confidence;
    return (await apiClient.post<AnswerReply>(`/study/steps/${stepId}/answer`, body, POLL)).data;
  },
  async marking(stepId: string): Promise<AnswerReply> {
    return (await apiClient.get<AnswerReply>(`/study/steps/${stepId}/marking`, POLL)).data;
  },
  async selfMark(stepId: string, went: Went): Promise<AnswerReply> {
    return (await apiClient.post<AnswerReply>(`/study/steps/${stepId}/self`, { went })).data;
  },
  async guessed(stepId: string): Promise<AnswerReply> {
    return (await apiClient.post<AnswerReply>(`/study/steps/${stepId}/guessed`)).data;
  },
  /** "That doesn't look right". Ask again while ``objection.state`` is ``looking``. */
  async objection(stepId: string, why = ""): Promise<AnswerReply> {
    return (await apiClient.post<AnswerReply>(`/study/steps/${stepId}/objection`, { why }, POLL)).data;
  },
  async steer(stepId: string, what: Steer): Promise<{ moved: boolean; say: string }> {
    return (await apiClient.post<{ moved: boolean; say: string }>(`/study/steps/${stepId}/steer`, { do: what })).data;
  },
  async hint(stepId: string): Promise<{ hint: string; hints_left: number }> {
    return (await apiClient.post<{ hint: string; hints_left: number }>(`/study/steps/${stepId}/hint`, undefined, SLOW)).data;
  },
  async turn(stepId: string, text: string): Promise<Step> {
    return (await apiClient.post<{ step: Step }>(`/study/steps/${stepId}/turn`, { text }, SLOW)).data.step;
  },
  async ask(stepId: string, mode: AskMode, question?: string): Promise<{ answer_md: string; do: Ask["do"]; wish: string; asks: Ask[] }> {
    const body: Record<string, unknown> = { mode };
    if (question) body.question = question;
    return (await apiClient.post<{ answer_md: string; do: Ask["do"]; wish: string; asks: Ask[] }>(`/study/steps/${stepId}/ask`, body, SLOW)).data;
  },
};

/** Study's own error: ``{detail: {code, message}}``. Anything else gets a plain sentence. */
export function studyError(err: unknown): { code: string; message: string; status: number } {
  if (isAxiosError(err)) {
    const status = err.response?.status ?? 0;
    const detail = (err.response?.data as { detail?: unknown } | undefined)?.detail;
    // The shared send limit (chat's "sending messages too quickly"), in Study's words.
    if (status === 429 && (typeof detail !== "string" || /too quickly/i.test(detail)) && !(detail && typeof detail === "object"))
      return { code: "rate", message: "You're going faster than the teacher can keep up. Give it a minute, then carry on: nothing is lost.", status };
    if (detail && typeof detail === "object" && !Array.isArray(detail)) {
      const d = detail as { code?: unknown; message?: unknown };
      if (typeof d.message === "string") return { code: typeof d.code === "string" ? d.code : "error", message: d.message, status };
    }
    // 502 and up in words that aren't Study's own: whatever stands in front of Promptly
    // (the proxy, a tunnel) saying Promptly gave no answer, in words meant for an engineer.
    if (status >= 502) return { code: "server", message: "Promptly didn't answer just then. Nothing is lost: try again in a moment.", status };
    if (typeof detail === "string") return { code: "error", message: detail, status };
    if (status === 0) return { code: "offline", message: "Can't reach Promptly. Check your connection and try again.", status };
    if (status === 422) return { code: "bad", message: "That couldn't be sent. Try again.", status };
  }
  return { code: "error", message: "Something went wrong. Try again.", status: 0 };
}
