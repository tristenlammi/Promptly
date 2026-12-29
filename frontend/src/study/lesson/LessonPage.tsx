import { useQueryClient } from "@tanstack/react-query";
import { Check, Lightbulb, MessageCircle, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { studyApi, studyError, type AnswerReply, type Ask, type Session, type Steer, type Step } from "@/api/study";
import { useDockAside, useOwnAsk } from "@/components/frame/dockState";
import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { IconButton } from "@/components/shared/IconButton";
import { ToggleRow } from "@/components/shared/Toggle";
import { toast } from "@/store/toastStore";

import { buildAnswer, canSayDontKnow, DONT_KNOW, draftFromAnswer, emptyDraft, isReady, isWritten, secondGo, type Draft } from "../steps/answers";
import type { StepProps } from "../steps/parts";
import { speechFor } from "../steps/speech";
import { StepBody } from "../steps/StepBody";
import { Thinking } from "../ui/bits";
import { Md } from "../ui/Md";
import { ReadAloud, readListenPref, useVoiceSupport, writeListenPref } from "../ui/Voice";
import { awaitMarking, lookAgain, nextStep, sendAnswer } from "../waiting";
import { Finish } from "./Finish";
import { closedWords, nudgeWords, type Says } from "./says";
import { Teacher } from "./Teacher";
import "../study.css";

/*
 * The lesson: one step fills the screen, the teacher waits behind one button.
 * Ask the server for the step to show, take the answer, say what it was, go
 * on. Everything answered is on the server; the page can close at any moment
 * and open again on another device at the same place.
 */

type Phase = "loading" | "open" | "sending" | "closed" | "moving" | "done" | "error";

/** Words being written stay on this device until they're sent. */
const DRAFT = "promptly.study.words";
function keepWords(stepId: string, text: string | null) {
  try {
    if (text) window.localStorage.setItem(DRAFT, JSON.stringify({ stepId, text }));
    else window.localStorage.removeItem(DRAFT);
  } catch {
    // Storage blocked: only for now, then.
  }
}
function wordsFor(stepId: string): string {
  try {
    const got = JSON.parse(window.localStorage.getItem(DRAFT) ?? "null") as { stepId?: string; text?: string } | null;
    return got?.stepId === stepId && typeof got.text === "string" ? got.text : "";
  } catch {
    return "";
  }
}

const rest = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function LessonPage() {
  useDockAside();
  useOwnAsk();
  const params = useParams();
  const sessionId = params.sessionId ?? "";
  const navigate = useNavigate();
  const qc = useQueryClient();
  const voice = useVoiceSupport();
  const [listen, setListen] = useState(readListenPref);

  const [phase, setPhase] = useState<Phase>("loading");
  const [session, setSession] = useState<Session | null>(null);
  const [of, setOf] = useState<{ id: string; title: string } | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [draft, setDraftState] = useState<Draft>(emptyDraft());
  /** The nudge lies open under the step. */
  const [nudge, setNudge] = useState(false);
  /** A word about the lesson itself, above the step. */
  const [kicker, setKicker] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** The next step isn't written yet. */
  const [writing, setWriting] = useState(false);
  const [slow, setSlow] = useState(false);
  const [hinting, setHinting] = useState(false);
  const [looking, setLooking] = useState(false);
  const [guessed, setGuessed] = useState(false);
  const [turning, setTurning] = useState(false);
  const [turnError, setTurnError] = useState<string | null>(null);
  const [teacher, setTeacher] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const alive = useRef(true);
  const isAlive = useCallback(() => alive.current, []);
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const askButton = useRef<HTMLButtonElement>(null);
  const now = useRef<Step | null>(null);
  now.current = step;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // Marking that takes a while: say that it is safe to go.
  useEffect(() => {
    setSlow(false);
    if (phase !== "sending" && !writing) return;
    const t = window.setTimeout(() => setSlow(true), 10_000);
    return () => window.clearTimeout(t);
  }, [phase, writing]);

  const home = params.subjectId ? `/study/${params.subjectId}` : "/study";

  const setDraft = useCallback((d: Draft) => {
    setDraftState(d);
    setNudge(false);
    setError(null);
    const s = now.current;
    if (s && isWritten(s.kind)) keepWords(s.id, d.text);
  }, []);

  /** Show a step as it stands: new, tried once, being read, or answered. */
  const show = useCallback((s: Step, fresh: boolean) => {
    setStep(s);
    setError(null);
    setTurnError(null);
    setGuessed(false);
    setNote(null);
    const last = s.tries[s.tries.length - 1];
    if (s.status === "answered" || s.marking) setDraftState(draftFromAnswer(s));
    else {
      const d = last ? secondGo(s, last) : emptyDraft(s);
      const words = isWritten(s.kind) ? wordsFor(s.id) : "";
      setDraftState(words ? { ...d, text: words } : d);
    }
    setNudge(!!last && s.status === "pending" && !s.marking);
    if (fresh) {
      stage.current?.scrollTo?.({ top: 0 });
      // A new step: a screen reader starts at its question.
      requestAnimationFrame(() => {
        if (!card.current?.contains(document.activeElement)) card.current?.focus({ preventScroll: true });
      });
    }
  }, []);

  const settle = useCallback(
    async (marking: Promise<AnswerReply>) => {
      setPhase("sending");
      setNudge(false);
      setError(null);
      try {
        const out = await marking;
        if (!alive.current) return;
        const s = out.step;
        if (s.marking?.state === "failed") {
          show(s, false);
          setError(s.self_check ? null : s.marking.message);
          setPhase("open");
          return;
        }
        keepWords(s.id, null);
        show(s, false);
        void qc.invalidateQueries({ queryKey: ["study"] });
        if (s.status === "pending") return setPhase("open"); // another go
        if (s.kind === "explain") return void advanceRef.current();
        setPhase("closed");
        requestAnimationFrame(() => next.current?.focus({ preventScroll: true }));
      } catch (e) {
        if (!alive.current) return;
        setError(studyError(e).message);
        setPhase("open");
      }
    },
    [qc, show]
  );

  const advance = useCallback(
    async (first = false, words = "") => {
      setPhase(first ? "loading" : "moving");
      setNudge(false);
      setError(null);
      setWriting(false);
      try {
        const [out] = await Promise.all([nextStep(sessionId, isAlive, () => setWriting(true)), rest(first ? 0 : 190)]);
        if (!alive.current) return;
        setWriting(false);
        setSession(out.session);
        setOf(out.subject ?? null);
        if (out.done || !out.step) {
          setStep(null);
          setTeacher(false);
          setPhase("done");
          void qc.invalidateQueries({ queryKey: ["study"] });
          return;
        }
        const gap = out.news?.find((c) => c.type === "gap_added");
        setKicker(words || (gap && "title" in gap ? `First a small step that helps: ${gap.title}` : ""));
        show(out.step, true);
        if (out.step.marking?.state === "marking") return void settle(awaitMarking(out.step.id, isAlive));
        if (out.step.marking && !out.step.self_check) setError(out.step.marking.message);
        setPhase("open");
      } catch (e) {
        if (!alive.current) return;
        setWriting(false);
        setError(studyError(e).message);
        // Still on the last step: its Next can be pressed again.
        setPhase(now.current ? (now.current.status === "answered" ? "closed" : "open") : "error");
      }
    },
    [sessionId, isAlive, qc, settle, show]
  );
  const advanceRef = useRef(advance);
  advanceRef.current = advance;

  const load = useCallback(async () => {
    setPhase("loading");
    setError(null);
    try {
      const { session: se, subject } = await studyApi.session(sessionId);
      if (!alive.current) return;
      setSession(se);
      setOf(subject);
      if (se.status === "done") return setPhase("done");
      const steps = se.steps ?? [];
      const last = steps.filter((s) => s.status === "answered").at(-1);
      if (last && !steps.some((s) => s.status === "pending") && (last.unseen || last.marking) && last.kind !== "explain") {
        // Read while the page was away: what it came to comes before the next step.
        show(last, true);
        return void settle(awaitMarking(last.id, isAlive));
      }
      await advanceRef.current(true);
    } catch (e) {
      if (!alive.current) return;
      setError(studyError(e).message);
      setPhase("error");
    }
  }, [sessionId, isAlive, settle, show]);
  useEffect(() => {
    setStep(null);
    void load();
  }, [load]);

  const send = (answer: Record<string, unknown>) => step && phase === "open" && void settle(sendAnswer(step.id, answer, null, isAlive));
  const check: StepProps["onCheck"] = (d) => {
    const mine = d ?? draft;
    if (!step || phase !== "open") return;
    if (d) setDraftState(d);
    if (isReady(step, mine)) send(buildAnswer(step, mine));
  };

  const hint = async () => {
    if (!step || hinting) return;
    setHinting(true);
    try {
      const out = await studyApi.hint(step.id);
      if (alive.current) setStep((s) => (s && s.id === step.id ? { ...s, hints_shown: [...s.hints_shown, out.hint], hints_left: out.hints_left } : s));
    } catch (e) {
      setError(studyError(e).message);
    } finally {
      setHinting(false);
    }
  };
  const turn = async (text: string) => {
    if (!step || turning || !text) return;
    setTurning(true);
    setTurnError(null);
    try {
      const out = await studyApi.turn(step.id, text);
      if (alive.current) setStep(out);
    } catch (e) {
      setTurnError(studyError(e).message);
    } finally {
      setTurning(false);
    }
  };
  const object = async () => {
    if (!step || looking) return;
    setLooking(true);
    setError(null);
    try {
      const out = await lookAgain(step.id, isAlive);
      if (!alive.current) return;
      setStep(out.step);
      if (out.step.status === "answered") {
        setPhase("closed");
        void qc.invalidateQueries({ queryKey: ["study"] });
        requestAnimationFrame(() => next.current?.focus({ preventScroll: true }));
      }
    } catch (e) {
      setError(studyError(e).message);
    } finally {
      setLooking(false);
    }
  };
  const guess = async () => {
    if (!step) return;
    setGuessed(true);
    try {
      const out = await studyApi.guessed(step.id);
      if (alive.current) setStep(out.step);
    } catch (e) {
      setGuessed(false);
      setError(studyError(e).message);
    }
  };
  const steer = async (what: Steer) => {
    if (!step) return;
    try {
      const out = await studyApi.steer(step.id, what);
      if (!alive.current) return;
      void qc.invalidateQueries({ queryKey: ["study"] });
      if (!out.moved) return teacher ? setNote(out.say) : setKicker(out.say);
      closeTeacher();
      await advance(false, out.say);
    } catch (e) {
      const m = studyError(e).message;
      if (teacher) setNote(m);
      else setError(m);
    }
  };
  const plan = async (wish: string) => {
    if (!step) return;
    try {
      setNote((await studyApi.changePlan(step.subject_id, wish)).say);
      void qc.invalidateQueries({ queryKey: ["study"] });
    } catch (e) {
      setNote(studyError(e).message);
    }
  };
  const closeTeacher = () => {
    setTeacher(false);
    askButton.current?.focus({ preventScroll: true });
  };
  const more = async () => {
    if (!session || starting) return;
    setStarting(true);
    try {
      const se = await studyApi.startSession(session.subject_id, {});
      navigate(`/study/${session.subject_id}/learn/${se.id}`, { replace: true });
    } catch (e) {
      toast.error(studyError(e).message);
    } finally {
      setStarting(false);
    }
  };

  // Number keys pick a choice, as the first thing on a keyboard; Escape closes the teacher.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && teacher && !e.defaultPrevented) return closeTeacher();
      const t = e.target as HTMLElement | null;
      if (t?.closest?.("input, textarea, [contenteditable], [role=dialog]") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (!step || phase !== "open" || !/^[1-9]$/.test(e.key)) return;
      const p = step.public as { options?: { id: string }[]; lines?: { id: string }[] };
      const not = step.tries.at(-1)?.kept?.not ?? [];
      const id = (step.kind === "spot_error" ? p.lines : step.kind === "mcq" || step.kind === "predict" ? p.options : undefined)?.[Number(e.key) - 1]?.id;
      if (!id || not.includes(id)) return;
      e.preventDefault();
      check(step.kind === "spot_error" ? { ...draft, lineId: id } : { ...draft, optionId: id });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // How far along: never backwards.
  const far = useRef(0);
  const share = !session ? 0 : session.minutes ? session.spent / (session.minutes * 60) : session.target_steps ? session.spent / Math.max(1, session.target_steps * 45) : 0;
  far.current = Math.max(far.current, Math.min(0.96, share), step ? 0.03 : 0);
  const along = phase === "done" ? 1 : far.current;
  const left = session?.minutes_left;

  const top = (
    <header className="sl-top">
      <IconButton label="Stop here. Your place is kept." icon={X} onClick={() => navigate(home)} data-testid="study-stop" />
      <div className="sl-line" role="progressbar" aria-label="How far through" aria-valuenow={Math.round(along * 100)} aria-valuemin={0} aria-valuemax={100}>
        <i style={{ width: `${along * 100}%` }} />
      </div>
      {phase !== "done" && left != null && <span className="sl-left">{left <= 1 ? "Nearly there" : `${left} min left`}</span>}
      {step && phase !== "done" && voice.listen && <ReadAloud text={speechFor(step)} speakKey={step.id} auto={listen} />}
      {step && phase !== "done" && (
        <button ref={askButton} type="button" className="ui-btn !px-3" data-variant="ghost" aria-expanded={teacher} aria-label="Ask your teacher" onClick={() => (teacher ? closeTeacher() : setTeacher(true))} data-testid="study-ask">
          <MessageCircle className="h-5 w-5" aria-hidden />
          <span className="hidden min-[900px]:inline">Ask</span>
        </button>
      )}
    </header>
  );
  const shell = (body: ReactNode, side?: ReactNode) => (
    <div className="study sl">
      <div className="sl-main">
        {top}
        {body}
      </div>
      {side}
    </div>
  );

  if (phase === "done" && session) return shell(<Finish session={session} onDone={() => navigate("/study")} onMore={session.kind === "lesson" ? () => void more() : undefined} starting={starting} />);
  if (phase === "error" && !step)
    return shell(
      <div className="grid flex-1 content-center justify-items-center gap-4 px-6 text-center">
        <p role="alert" className="max-w-sm text-[17px]">
          {error ?? "This lesson couldn't be opened."}
        </p>
        <div className="flex gap-2">
          <Button onClick={() => navigate(home)}>Back</Button>
          <Button variant="primary" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      </div>
    );
  if (!step || writing)
    return shell(
      <div className="grid flex-1 content-center justify-items-center gap-3 px-6 text-center" role="status">
        <Thinking label={writing ? "Writing your next step" : "Getting your lesson"} />
        {slow && <p className="study-in max-w-xs text-[15px] text-[var(--text-muted)]">This one takes a little longer. You can close it: your place is kept, and it goes on being written.</p>}
      </div>
    );

  const missed = step.status === "pending" ? (step.tries.at(-1) ?? null) : null;
  const says: Says | null = phase === "closed" ? closedWords(step) : nudge ? nudgeWords(step) : null;
  const reading = step.kind === "explain";
  const selfCheck = phase === "open" && !!step.self_check;
  const canGuess = phase === "closed" && step.grade?.outcome === "correct" && !step.tries.length && step.confidence === null && !["do_it", "teach_student", "capstone"].includes(step.kind) && !step.void;
  const missedIt = phase === "closed" ? !!step.grade && step.grade.outcome !== "correct" && !step.void : nudge;
  const canObject = missedIt && !step.objection && !["do_it", "teach_student", "capstone", "predict"].includes(step.kind) && !step.answer?.dont_know;
  const pads = step.kind === "number" || step.kind === "bars";
  const again = step.role === "review" || step.role === "recall";
  const from = kicker || (step.plain ? "The teacher can't be reached, so this one is made without it." : again ? (of && session && of.id !== session.subject_id ? `From ${of.title}` : "From before") : step.role === "test_out" ? "Show what you know" : "");

  return shell(
    <>
      <div className="sl-stage" ref={stage}>
        <div ref={card} key={step.id} className="sl-card" tabIndex={-1} data-testid="study-step" data-kind={step.kind} data-pad={pads ? "" : undefined} data-wide={step.kind === "write_code" ? "" : undefined} data-come={phase === "moving" ? undefined : ""} data-go={phase === "moving" ? "" : undefined}>
          {from && <p className="sl-from">{from}</p>}
          <StepBody step={step} draft={draft} setDraft={setDraft} locked={phase !== "open" || selfCheck} sending={phase === "sending"} onCheck={check} missed={missed} canDictate={voice.speak} onTurn={(t) => void turn(t)} turning={turning} turnError={turnError} />
          {phase !== "closed" && !nudge && missed?.nudge && <Tip text={missed.nudge} />}
          {phase !== "closed" && step.hints_shown.map((h, i) => <Tip key={i} text={h} />)}
          {phase === "sending" && slow && <p className="study-in mt-4 text-[15px] text-[var(--text-muted)]">Still reading. You can close this: your answer is saved.</p>}
        </div>
      </div>
      {says ? (
        <div className="sl-foot" data-says="" data-testid="study-says">
          <div>
            <div className="sl-says" role="status">
              <h3>
                {says.yes && <Check className="h-5 w-5" strokeWidth={2.6} aria-hidden />}
                {says.title}
              </h3>
              {says.text && <Md text={says.text} />}
              {phase !== "closed" && step.objection?.state === "done" && <Md text={step.objection.say} className="mt-2" />}
              {guessed && <p className="study-in mt-1 text-[var(--text-muted)]">Thanks for saying. It'll come back sooner.</p>}
              {error && (
                <p role="alert" className="mt-1 text-[var(--text-muted)]">
                  {error}
                </p>
              )}
            </div>
            <div className="sl-row mt-3">
              <span className="flex flex-wrap">
                {canGuess && !guessed && (
                  <Button variant="ghost" onClick={() => void guess()}>
                    I guessed
                  </Button>
                )}
                {canObject && (
                  <Button variant="ghost" onClick={() => void object()} loading={looking} className="-ml-2.5 !px-2.5">
                    {looking ? "Looking again" : "That doesn't look right"}
                  </Button>
                )}
              </span>
              <span className="ml-auto flex gap-2">
                {phase === "closed" ? (
                  <Button ref={next} variant="primary" size="lg" className="min-w-[132px]" onClick={() => void advance()} data-testid="study-next">
                    Next
                  </Button>
                ) : (
                  <>
                    <Button size="lg" onClick={() => send(DONT_KNOW)}>
                      Show me
                    </Button>
                    <Button
                      variant="primary"
                      size="lg"
                      onClick={() => {
                        setNudge(false);
                        requestAnimationFrame(() => card.current?.querySelector<HTMLElement>("input:not([readonly]), textarea, .sc-opt:not(:disabled), .sf-point")?.focus({ preventScroll: true }));
                      }}
                      data-testid="study-again"
                    >
                      Try again
                    </Button>
                  </>
                )}
              </span>
            </div>
          </div>
        </div>
      ) : selfCheck ? (
        <div className="sl-foot" data-says="">
          <div>
            <div className="sl-says" role="status">
              <h3>Have a look yourself</h3>
              <p>The teacher can't read your answer just now. Hold it next to this one. How did it go?</p>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2">
              {(["easy", "getting", "hard"] as const).map((w) => (
                <Button key={w} size="lg" className="!px-2" onClick={() => void settle(studyApi.selfMark(step.id, w))}>
                  {w === "easy" ? "I had it" : w === "getting" ? "Partly" : "Not yet"}
                </Button>
              ))}
            </div>
            <div className="mt-1 flex justify-center">
              <Button variant="ghost" onClick={() => send(buildAnswer(step, draft))}>
                Ask the teacher again
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="sl-foot">
          <div>
            {error && (
              <p role="alert" className="mb-2 text-[15px] text-[var(--text-muted)]" data-testid="study-error">
                {error}
              </p>
            )}
            <div className="sl-row">
              {reading ? (
                <>
                  <Button variant="ghost" size="lg" disabled={phase !== "open"} onClick={() => void steer("another_way")}>
                    Another way
                  </Button>
                  <Button variant="primary" size="lg" className="min-w-[132px]" loading={phase === "sending"} disabled={phase === "moving"} onClick={() => send({})} data-testid="study-next">
                    Got it
                  </Button>
                </>
              ) : (
                phase === "open" && (
                  <>
                    {step.hints_left > 0 ? (
                      <Button variant="ghost" size="lg" onClick={() => void hint()} loading={hinting} leftIcon={<Lightbulb className="h-[18px] w-[18px]" />} data-testid="study-hint">
                        {step.hints_shown.length ? "Another hint" : "Hint"}
                      </Button>
                    ) : (
                      <span />
                    )}
                    {canSayDontKnow(step.kind) && (
                      <Button variant="ghost" size="lg" onClick={() => send(DONT_KNOW)}>
                        {missed ? "Show me" : "I don't know"}
                      </Button>
                    )}
                  </>
                )
              )}
            </div>
          </div>
        </div>
      )}
    </>,
    teacher && (
      <Teacher<Ask>
        key={step.id}
        asks={step.asks}
        onAsk={async (text) => {
          const { id } = step;
          const out = await studyApi.ask(id, "question", text);
          setStep((s) => (s && s.id === id ? { ...s, asks: out.asks } : s));
        }}
        offer={(a) => a.do && <Offer what={a.do} go={() => (a.do === "plan" ? plan(a.wish ?? "") : steer(a.do as Steer))} />}
        onClose={closeTeacher}
        note={note}
        canSpeak={voice.speak}
        chips={
          <>
            <Chip onClick={() => void steer("another_way")}>Say it another way</Chip>
            <Chip onClick={() => void steer("harder")}>This is too easy</Chip>
            <Chip onClick={() => void steer("easier")}>Slow down</Chip>
          </>
        }
        foot={
          voice.listen && (
            <ToggleRow
              title="Read every step to me"
              checked={listen}
              onChange={(on) => {
                setListen(on);
                writeListenPref(on);
              }}
            />
          )
        }
      />
    )
  );
}

const OFFER: Record<Steer | "plan", string> = {
  another_way: "Say it another way",
  easier: "Slow down",
  harder: "Give me the hard one",
  shorter: "Make this the last one",
  plan: "Change my plan like that",
};

/** What the teacher offers to do; nothing changes until it's tapped. */
function Offer({ what, go }: { what: Steer | "plan"; go: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      loading={busy}
      onClick={async () => {
        setBusy(true);
        await go();
        setBusy(false);
      }}
    >
      {OFFER[what]}
    </Button>
  );
}

export function Tip({ text }: { text: string }) {
  return (
    <div className="sl-tip" role="status">
      <Lightbulb aria-hidden />
      <Md text={text} className="min-w-0 flex-1" />
    </div>
  );
}
