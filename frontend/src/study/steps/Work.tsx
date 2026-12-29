import { Check, Circle, Play, RotateCcw } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "@/components/shared/Button";
import { cn } from "@/utils/cn";

import { isSound, passedAll, runCode } from "../code/runner";
import { Figure, initialFigureState } from "../figures/Figure";
import { Diagram } from "../ui/Diagram";
import { Md } from "../ui/Md";
import { CODE_MAX, isReady } from "./answers";
import { Ask, CheckButton, type StepProps } from "./parts";

/* Reading, something to move and watch, and code to write. */

export function ReadStep({ step }: StepProps<"explain">) {
  const p = step.public;
  return (
    <div className="sl-read">
      {p.title && <Ask text={p.title} />}
      <Md text={p.body_md} />
      {p.figure ? (
        <div className="mt-5">
          <Figure spec={p.figure} />
        </div>
      ) : (
        p.diagram && (
          <div className="mt-5">
            <Diagram spec={p.diagram} />
          </div>
        )
      )}
    </div>
  );
}

const HOW: Record<string, string> = {
  plot: "Move the sliders. The curve follows.",
  scale: "Drag the point to where it belongs.",
  parts: "Tap the part you think it is.",
  table: "Change the numbers and watch what they do.",
};

export function ExploreStep({ step, draft, setDraft, locked, sending, onCheck }: StepProps<"explore">) {
  const p = step.public;
  const r = step.reveal;
  // Once answered the figure comes back whole (a parts figure's notes with it).
  const spec = r?.figure ?? p.figure;
  const state = draft.fig ?? initialFigureState(spec);
  const right = step.grade?.outcome === "correct";
  return (
    <>
      <Ask text={p.prompt_md} how={r ? undefined : HOW[spec.type]} />
      <Figure
        spec={spec}
        state={state}
        onChange={(fig) => setDraft({ ...draft, fig })}
        locked={locked}
        pick
        targets={p.targets}
        solution={r && !right ? ((step.grade?.detail as { solution?: typeof r.solution } | undefined)?.solution ?? r.solution) : undefined}
      />
      {!r && <CheckButton ready={isReady(step, draft)} sending={sending} onClick={() => onCheck()} />}
    </>
  );
}

export function CodeStep({ step, draft, setDraft, locked, sending, onCheck }: StepProps<"write_code">) {
  const p = step.public;
  const r = step.reveal;
  const checks = p.run.checks;
  const [running, setRunning] = useState(false);
  // Whether this step's own answer passes its own checks (found out once, when a run fails).
  const sound = useRef<boolean | null>(null);
  const latest = useRef(draft);
  latest.current = draft;
  const area = useRef<HTMLTextAreaElement>(null);

  const run = async () => {
    if (running || locked) return;
    const code = latest.current.code;
    setRunning(true);
    const result = await runCode(code, checks);
    let faulty = false;
    if (!result.unavailable && !passedAll(result, checks)) {
      if (sound.current === null) sound.current = await isSound(p.run.solution, checks);
      faulty = sound.current === false;
    }
    setRunning(false);
    setDraft({ ...latest.current, run: result, ranCode: code, faulty });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      e.stopPropagation();
      void run();
      return;
    }
    // Tab indents (Escape first to tab out of the box, as code editors do).
    if (e.key === "Tab" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const el = e.currentTarget;
      if (el.dataset.escaped === "1") return;
      e.preventDefault();
      const { selectionStart: a, selectionEnd: b, value } = el;
      setDraft({ ...draft, code: `${value.slice(0, a)}  ${value.slice(b)}` });
      requestAnimationFrame(() => {
        if (area.current) area.current.selectionStart = area.current.selectionEnd = a + 2;
      });
    } else if (e.key === "Escape") {
      e.currentTarget.dataset.escaped = "1";
    } else {
      delete e.currentTarget.dataset.escaped;
    }
  };

  const res = draft.run;
  const stale = !!res && draft.ranCode !== draft.code;
  const labels = Object.fromEntries((r?.checks ?? []).map((c) => [c.id, c.label]));
  const ready = isReady(step, draft);
  return (
    <>
      <Ask text={p.prompt_md} />
      <label htmlFor={`code-${step.id}`} className="sr-only">
        Your code, in JavaScript
      </label>
      <textarea
        ref={area}
        id={`code-${step.id}`}
        data-testid="code-editor"
        value={draft.code}
        onChange={(e) => setDraft({ ...draft, code: e.target.value.slice(0, CODE_MAX) })}
        onKeyDown={onKeyDown}
        readOnly={locked}
        rows={Math.min(22, Math.max(6, draft.code.split("\n").length + 1))}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        aria-describedby={`code-help-${step.id}`}
        className="block w-full resize-y rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-mono text-[15px] leading-relaxed text-[var(--text)] [tab-size:2] focus:border-[var(--highlight)] focus:outline-none"
      />
      <p id={`code-help-${step.id}`} className="mt-1.5 text-sm text-[var(--text-muted)]">
        It runs here in your browser, shut off from everything else. Escape, then Tab, leaves the box.
      </p>
      {!locked && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button onClick={() => void run()} loading={running} disabled={!draft.code.trim()} data-testid="code-run" leftIcon={<Play className="h-4 w-4 fill-current" />}>
            {res ? "Run again" : "Run"}
          </Button>
          {draft.code !== p.starter && (
            <Button variant="ghost" onClick={() => setDraft({ ...draft, code: p.starter })} leftIcon={<RotateCcw className="h-4 w-4" />}>
              Start again
            </Button>
          )}
        </div>
      )}
      {res && (
        <section aria-label="What happened when it ran" aria-live="polite" data-testid="code-result" className={cn("study-in mt-5 grid gap-4", stale && "opacity-50")}>
          {res.unavailable ? (
            <p role="alert">{res.error} You can say you don't know, and carry on.</p>
          ) : (
            <>
              {res.error && (
                <p className="rounded-xl bg-[var(--surface-2)] px-4 py-3 font-mono text-[14px]" data-testid="code-error">
                  {res.line ? `Line ${res.line}: ` : ""}
                  {res.error}
                </p>
              )}
              <ul className="sx-points" aria-label="Checks">
                {checks.map((c) => {
                  const ok = res.results[c.id] === true;
                  return (
                    <li key={c.id} data-miss={ok ? undefined : ""} data-testid={`code-check-${c.id}`} data-pass={ok}>
                      {ok ? <Check aria-hidden /> : <Circle aria-hidden />}
                      <span className="min-w-0">
                        <span className="sr-only">{ok ? "Works: " : "Not yet: "}</span>
                        {labels[c.id] ?? (c.label || c.call)}
                        {!ok && !res.error && (
                          <span className="mt-0.5 block font-mono text-[13px] text-[var(--text-muted)]">
                            {c.call} should give {JSON.stringify(c.expect)}
                            {res.got[c.id] !== undefined ? `, and gave ${res.got[c.id]}` : ""}
                          </span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {res.output && (
                <div>
                  <p className="sl-from">What it printed</p>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-xl bg-[var(--surface-2)] p-3 font-mono text-[13px]">{res.output}</pre>
                </div>
              )}
              {draft.faulty && !locked && (
                <p className="text-[var(--text-muted)]" data-testid="code-faulty">
                  This one has a mistake in it: its own answer doesn't pass these checks. Hand it in and it won't count.
                </p>
              )}
            </>
          )}
        </section>
      )}
      {!r && <CheckButton ready={ready} sending={sending} onClick={() => onCheck()} label={stale ? "Run it again first" : "Hand it in"} />}
      {r && (
        <details className="mt-5">
          <summary className="flex min-h-[44px] cursor-pointer items-center font-semibold">One way to write it</summary>
          <pre className="overflow-auto rounded-xl bg-[var(--surface-2)] p-4 font-mono text-[14px] leading-relaxed" data-testid="code-solution">
            {r.solution}
          </pre>
        </details>
      )}
    </>
  );
}
