import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Lightbulb, MessageCircle, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { studyError } from "@/api/study";
import { sheetsApi, type HomeworkSheet, type SheetQuestion } from "@/api/studySheets";
import { useDockAside, useOwnAsk } from "@/components/frame/dockState";
import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";

import { Teacher } from "../lesson/Teacher";
import { emptyDraft, fractionText } from "../steps/answers";
import { NumberEntry, type NumberDraft } from "../steps/Digits";
import { WordsBox } from "../steps/Words";
import { Thinking, Trouble } from "../ui/bits";
import { Md } from "../ui/Md";
import { useVoiceSupport } from "../ui/Voice";
import { sheetKey } from "./SheetPage";
import { questionSays, type QuestionSays } from "./says";
import "../study.css";

/*
 * One question of the homework, filling the screen like a lesson's step.
 * Their own words first; hints when asked for; how it's done only after two
 * real goes (the server says when), and then one like it to do alone.
 */

const blank = (): NumberDraft => {
  const { text, whole, top, bottom } = emptyDraft();
  return { text, whole, top, bottom };
};

export function QuestionPage() {
  useDockAside();
  useOwnAsk();
  const { sheetId = "", questionId = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const voice = useVoiceSupport();
  const back = `/study/sheet/${sheetId}`;
  const q = useQuery({ queryKey: sheetKey(sheetId), queryFn: () => sheetsApi.get(sheetId), staleTime: 60_000, retry: 1 });
  const s = q.data;
  const at = s?.questions.findIndex((x) => x.id === questionId) ?? -1;
  const it = s?.questions[at];

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"" | "open" | "send" | "hint" | "show" | "giveup" | "look">("");
  const [teacher, setTeacher] = useState(false);
  /** The nudge is put away: they are having another go. */
  const [again, setAgain] = useState(false);
  const [draft, setDraft] = useState<NumberDraft>(blank);
  const stage = useRef<HTMLDivElement>(null);
  const askButton = useRef<HTMLButtonElement>(null);
  const forward = useRef<HTMLButtonElement>(null);

  const put = useCallback(
    (v: HomeworkSheet) => {
      qc.setQueryData(sheetKey(sheetId), v);
      void qc.invalidateQueries({ queryKey: ["study", "subjects"] });
      return v;
    },
    [qc, sheetId]
  );
  const run = useCallback(
    async (what: typeof busy, call: () => Promise<HomeworkSheet>) => {
      setBusy(what);
      setError(null);
      try {
        put(await call());
        return true;
      } catch (e) {
        setError(studyError(e).message);
        return false;
      } finally {
        setBusy("");
      }
    },
    [put]
  );

  // A question nobody has looked at yet: its help is written now.
  const ready = it?.ready;
  const done = it?.done;
  const open = useCallback(() => void run("open", () => sheetsApi.open(sheetId, questionId)), [run, sheetId, questionId]);
  useEffect(() => {
    if (ready === false && !done) open();
  }, [ready, done, open]);
  // Another question, or its likeness: an empty box again.
  const alike = !!it?.similar && !it.similar.done;
  useEffect(() => {
    setDraft(blank());
    setAgain(false);
    setError(null);
    stage.current?.scrollTo?.({ top: 0 });
  }, [questionId, alike]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || !teacher) return;
      setTeacher(false);
      askButton.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [teacher]);

  const next = s?.questions.slice(at + 1).find((x) => !x.done) ?? s?.questions.find((x) => !x.done && x.id !== questionId);
  const total = s?.questions.length ?? 0;
  const did = s ? s.questions.filter((x) => x.done).length : 0;
  const top = (
    <header className="sl-top">
      <IconButton label="Back to the sheet. Your place is kept." icon={X} onClick={() => navigate(back)} data-testid="study-stop" />
      <div className="sl-line" role="progressbar" aria-label="How much of the sheet is done" aria-valuenow={did} aria-valuemin={0} aria-valuemax={total || 1}>
        <i style={{ width: `${total ? Math.max(3, (did / total) * 100) : 3}%` }} />
      </div>
      {it && <span className="sl-left">{at + 1} of {total}</span>}
      {it?.ready && (
        <button ref={askButton} type="button" className="ui-btn !px-3" data-variant="ghost" aria-expanded={teacher} aria-label="Ask your teacher" onClick={() => setTeacher(!teacher)} data-testid="study-ask">
          <MessageCircle className="h-5 w-5" aria-hidden />
          <span className="hidden min-[900px]:inline">Ask</span>
        </button>
      )}
    </header>
  );
  const shell = (body: React.ReactNode, side?: React.ReactNode) => (
    <div className="study sl">
      <div className="sl-main">
        {top}
        {body}
      </div>
      {side}
    </div>
  );
  if (!s || !it)
    return shell(
      <div className="grid flex-1 content-center justify-items-center">{q.isLoading ? <Thinking label="Getting your homework" /> : <Trouble text={q.error ? studyError(q.error).message : "That question isn't on the sheet any more."} onRetry={() => navigate(back)} />}</div>
    );
  if (!it.ready && !it.done)
    return shell(
      <>
        <div className="sl-stage">
          <div className="sl-card" data-come="">
            <p className="sl-from">Number {it.number}</p>
            <div className="sl-ask" data-long={it.text.length > 170 || undefined}>
              <Md text={it.text} />
            </div>
            {error ? <Trouble text={error} onRetry={open} /> : <p className="mt-6 text-center">{<Thinking label="Thinking about how to help" />}</p>}
          </div>
        </div>
      </>
    );

  const sim = it.similar && !it.similar.done ? it.similar : null;
  const over = !!it.done && !sim;
  const number = sim ? sim.kind === "number" : it.how === "number";
  const pad = (sim ? sim.public.pad : it.pad) ?? "number";
  const unit = (sim ? sim.public.unit : it.unit) ?? "";
  const says: QuestionSays | null = again && !over ? null : questionSays(it);
  const text = number ? (pad === "number" ? draft.text.trim() : fractionText(draft)) : draft.text.trim();
  const send = async () => {
    if (!text || busy) return;
    setAgain(false);
    if (await run("send", () => (sim ? sheetsApi.similar(sheetId, it.id, text) : sheetsApi.attempt(sheetId, it.id, text)))) requestAnimationFrame(() => forward.current?.focus({ preventScroll: true }));
  };
  const retry = () => {
    if (number) setDraft(blank());
    setAgain(true);
    requestAnimationFrame(() => stage.current?.querySelector<HTMLElement>("input:not([readonly]), textarea")?.focus({ preventScroll: true }));
  };
  const goOn = () => navigate(next ? `/study/sheet/${sheetId}/${next.id}` : back, { replace: true });
  const locked = over || !!says || busy === "send";
  const words = sim ? (sim.public.question_md ?? sim.public.prompt_md ?? "") : it.text;
  return shell(
    <>
      <div className="sl-stage" ref={stage}>
        <div key={`${it.id}${sim ? "s" : ""}`} className="sl-card" data-come="" data-pad={number ? "" : undefined} data-testid="study-question" tabIndex={-1}>
          <p className="sl-from">{sim ? "One like it, all yours" : `Number ${it.number}`}</p>
          <div className="sl-ask" data-long={words.length > 170 || undefined}>
            <Md text={words} />
          </div>
          {!sim && !it.tries.length && it.first && !over && <p className="sl-how">{it.first}</p>}
          {sim && it.shown && <Way q={it} small />}
          {over && it.shown && it.done === "shown" && <Way q={it} />}
          {over ? (
            <Said q={it} />
          ) : number ? (
            <NumberEntry
              key={`${it.id}${sim ? "s" : ""}`}
              kind={pad}
              unit={unit}
              value={draft}
              onChange={(v) => {
                setDraft(v);
                if (says) setAgain(true);
              }}
              onCheck={() => void send()}
              locked={busy === "send" || !!says}
              sending={busy === "send"}
            />
          ) : (
            <WordsBox value={draft.text} onChange={(t) => setDraft({ ...draft, text: t })} onSend={() => void send()} ready={!!text} sending={busy === "send"} locked={locked} canDictate={voice.speak} placeholder={sim ? "Now you." : "What do you think? Write how you'd start."} />
          )}
          {!over && !sim && it.hints.map((h, i) => <Hint key={i} text={h} />)}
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
              {error && (
                <p role="alert" className="mt-1 text-[var(--text-muted)]">
                  {error}
                </p>
              )}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
              {it.can_look && !sim && (
                <Button variant="ghost" className="-ml-2.5 mr-auto !px-2.5" loading={busy === "look"} onClick={() => void run("look", () => sheetsApi.look(sheetId, it.id))} data-testid="study-look">
                  {busy === "look" ? "Looking again" : "That doesn't look right"}
                </Button>
              )}
              {over ? (
                <Button ref={forward} variant="primary" size="lg" className="min-w-[160px]" onClick={goOn} data-testid="study-next">
                  {next ? `On to number ${next.number}` : "Back to the sheet"}
                </Button>
              ) : (
                <>
                  {sim ? (
                    <Button size="lg" loading={busy === "giveup"} onClick={() => void run("giveup", () => sheetsApi.similar(sheetId, it.id, "", true))}>
                      Show me
                    </Button>
                  ) : (
                    it.can_show && (
                      <Button size="lg" loading={busy === "show"} onClick={() => void run("show", () => sheetsApi.show(sheetId, it.id))} data-testid="study-show">
                        Show me how
                      </Button>
                    )
                  )}
                  <Button ref={forward} variant="primary" size="lg" onClick={retry} data-testid="study-again">
                    Try again
                  </Button>
                </>
              )}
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
              {!sim && it.hints_left > 0 ? (
                <Button variant="ghost" size="lg" loading={busy === "hint"} onClick={() => void run("hint", () => sheetsApi.hint(sheetId, it.id))} leftIcon={<Lightbulb className="h-[18px] w-[18px]" />} data-testid="study-hint">
                  {it.hints.length ? "Another hint" : "Hint"}
                </Button>
              ) : (
                <span />
              )}
              {it.can_show && !sim ? (
                <Button variant="ghost" size="lg" loading={busy === "show"} onClick={() => void run("show", () => sheetsApi.show(sheetId, it.id))}>
                  Show me how
                </Button>
              ) : sim ? (
                <Button variant="ghost" size="lg" loading={busy === "giveup"} onClick={() => void run("giveup", () => sheetsApi.similar(sheetId, it.id, "", true))}>
                  I don't know
                </Button>
              ) : (
                next && (
                  <Button variant="ghost" size="lg" onClick={goOn}>
                    Leave it for now
                  </Button>
                )
              )}
            </div>
          </div>
        </div>
      )}
    </>,
    teacher && (
      <Teacher
        key={it.id}
        asks={it.asks}
        onAsk={async (t) => {
          put(await sheetsApi.ask(sheetId, it.id, t));
        }}
        onClose={() => {
          setTeacher(false);
          askButton.current?.focus();
        }}
        canSpeak={voice.speak}
      />
    )
  );
}

function Hint({ text }: { text: string }) {
  return (
    <div className="sl-tip" role="status">
      <Lightbulb aria-hidden />
      <Md text={text} className="min-w-0 flex-1" />
    </div>
  );
}

/** How it's done, line by line. */
function Way({ q, small }: { q: SheetQuestion; small?: boolean }) {
  if (!q.shown) return null;
  const lines = (
    <ol className="sp-way" data-testid="study-way">
      {q.shown.lines.map((l, i) => (
        <li key={i} style={{ animationDelay: `${i * 0.28}s` }}>
          <Md text={l} />
        </li>
      ))}
      {q.shown.answer && (
        <li className="font-semibold" style={{ animationDelay: `${q.shown.lines.length * 0.28}s` }}>
          <Md text={q.shown.answer} />
        </li>
      )}
    </ol>
  );
  if (!small) return lines;
  return (
    <details className="sp-how" open={!q.similar?.tries.length}>
      <summary>How number {q.number} went</summary>
      <div className="mb-2 text-[var(--text-muted)]">
        <Md text={q.text} />
      </div>
      {lines}
    </details>
  );
}

function Said({ q }: { q: SheetQuestion }) {
  const mine = q.done === "alone" ? q.tries.find((t) => t.outcome === "correct")?.text : q.done === "own" ? q.written : "";
  if (!mine) return null;
  return <p className="study-pop my-4 whitespace-pre-wrap text-center text-[26px] font-semibold">{mine}</p>;
}
