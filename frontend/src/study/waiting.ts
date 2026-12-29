import { studyApi, studyError, type AnswerReply, type NextReply } from "@/api/study";

/*
 * Waiting on the teacher. Marking and writing a step happen on the server
 * whoever is listening, so the page asks in short requests: no proxy's time
 * limit is ever reached, and a connection that drops or a server that
 * restarts only means asking again.
 */

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** No answer at all from Promptly, as opposed to an answer saying what is wrong. */
const unreachable = (e: unknown) => ["server", "offline"].includes(studyError(e).code);

/** How long to keep trying to reach a server that has gone away, and how often. */
const PATIENCE = 180_000;
const RETRY = 3_000;
/** At least this long between asks, whatever the server does. */
const PAUSE = 400;

async function patiently<T>(ask: () => Promise<T>, alive: () => boolean, patience = PATIENCE): Promise<T> {
  const until = Date.now() + patience;
  for (;;) {
    try {
      return await ask();
    } catch (e) {
      if (!unreachable(e) || !alive() || Date.now() >= until) throw e;
      await sleep(RETRY);
    }
  }
}

/** The result for an answer already saved, however long the teacher takes. */
export async function awaitMarking(stepId: string, alive: () => boolean, first?: AnswerReply): Promise<AnswerReply> {
  let out = first ?? (await patiently(() => studyApi.marking(stepId), alive));
  while (out.step.marking?.state === "marking" && alive()) {
    await sleep(PAUSE);
    out = await patiently(() => studyApi.marking(stepId), alive);
  }
  return out;
}

/** Send an answer and wait for the result. An answer the server has is never
 *  sent twice: if the reply was lost, what became of it is asked for instead. */
export async function sendAnswer(stepId: string, answer: Record<string, unknown>, confidence: 1 | 2 | 3 | null, alive: () => boolean): Promise<AnswerReply> {
  let out: AnswerReply;
  try {
    out = await studyApi.answer(stepId, answer, confidence);
  } catch (e) {
    if (studyError(e).code !== "answered" && !unreachable(e)) throw e;
    out = await patiently(() => studyApi.marking(stepId), alive, 30_000);
    if (out.step.status === "pending" && !out.step.marking) throw e; // it never arrived
  }
  return awaitMarking(stepId, alive, out);
}

/** The next step, however long it takes to write. ``onWait``: it isn't written yet. */
export async function nextStep(sessionId: string, alive: () => boolean, onWait?: () => void): Promise<NextReply> {
  let out = await studyApi.next(sessionId);
  while (out.preparing && alive()) {
    onWait?.();
    await sleep(PAUSE);
    out = await patiently(() => studyApi.next(sessionId), alive);
  }
  return out;
}

/** "That doesn't look right": asked again until it has been looked at. */
export async function lookAgain(stepId: string, alive: () => boolean): Promise<AnswerReply> {
  let out = await studyApi.objection(stepId);
  while (out.step.objection?.state === "looking" && alive()) {
    await sleep(PAUSE);
    out = await patiently(() => studyApi.objection(stepId), alive);
  }
  return out;
}
