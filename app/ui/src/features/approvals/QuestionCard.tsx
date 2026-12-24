import { Ban, CircleHelp } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Checkbox, Input, Kbd } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { Answer, Item, Question } from "@/protocol";
import { useOpenRequests, isKept, isOpenRequest } from "./openRequests";
import { markCardMounted, sendAnswers, useSending, useSettled } from "./send";

type QuestionKind = Extract<Item["kind"], { type: "question" }>;

/** The pick for one question: option labels chosen, and the "Other" text when it is chosen. */
interface Pick {
  labels: string[];
  other: boolean;
  text: string;
}
const EMPTY: Pick = { labels: [], other: false, text: "" };

function valuesOf(q: Question, p: Pick): string[] {
  if (q.options.length === 0) return p.text.trim() ? [p.text.trim()] : [];
  const out = [...p.labels];
  if (p.other && p.text.trim()) out.push(p.text.trim());
  return out;
}

function isTyping(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) && (t as HTMLInputElement).type !== "radio" && (t as HTMLInputElement).type !== "checkbox");
}

/** The agent asks. Open: pick or type, Enter sends. Answered: the questions with the answers. */
export function QuestionCard({ item }: { item: Item }) {
  if (item.kind.type !== "question") return null;
  return isOpenRequest(item) ? <OpenQuestion item={item} /> : <AnsweredQuestion item={item} />;
}

function AnsweredQuestion({ item }: { item: Item }) {
  const k = item.kind as QuestionKind;
  const answered = k.answers != null;
  return (
    <div data-request-id={k.request_id} className="rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm">
      <div className="mb-1 flex items-center gap-2 text-xs text-fg-subtle">
        {answered ? <CircleHelp className="size-3.5" /> : <Ban className="size-3.5" />}
        {answered ? "You answered" : isKept(k.request_id) ? "No longer asked" : "Stopped before you answered"}
      </div>
      <dl className="flex flex-col gap-1.5">
        {k.questions.map((q) => {
          const given = k.answers?.find((a) => a.question_id === q.id)?.values;
          return (
            <div key={q.id}>
              <dt className="text-fg-muted [overflow-wrap:anywhere]">{q.text}</dt>
              {given ? <dd className="font-medium [overflow-wrap:anywhere]">{given.length ? given.join(", ") : "No answer"}</dd> : null}
            </div>
          );
        })}
      </dl>
    </div>
  );
}

function OpenQuestion({ item }: { item: Item }) {
  const k = item.kind as QuestionKind;
  const { busy, error } = useSending(k.request_id);
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [current, setCurrent] = useState(0);
  const root = useRef<HTMLElement>(null);
  const otherFields = useRef<Record<string, HTMLInputElement | null>>({});
  const open = useOpenRequests(item.thread_id);
  const settled = useSettled(() => (Math.abs(Date.now() - item.created_at) < 5_000 ? performance.now() : 0));
  const sole = open.length === 1 && open[0]?.id === item.id;

  const complete = useMemo(() => k.questions.every((q) => valuesOf(q, picks[q.id] ?? EMPTY).length > 0), [k.questions, picks]);

  const update = (q: Question, fn: (p: Pick) => Pick) => setPicks((all) => ({ ...all, [q.id]: fn(all[q.id] ?? EMPTY) }));

  const choose = (q: Question, label: string, on: boolean) =>
    update(q, (p) => {
      if (q.multi_select) return { ...p, labels: on ? [...p.labels, label] : p.labels.filter((x) => x !== label) };
      return { labels: on ? [label] : [], other: false, text: p.text };
    });
  const chooseOther = (q: Question, on: boolean) =>
    update(q, (p) => (q.multi_select ? { ...p, other: on } : { labels: [], other: on, text: p.text }));

  const submit = () => {
    if (!complete || busy || !settled()) return;
    const answers: Answer[] = k.questions.map((q) => ({ question_id: q.id, values: valuesOf(q, picks[q.id] ?? EMPTY) }));
    void sendAnswers(item, k.request_id, answers);
  };

  useEffect(() => markCardMounted(k.request_id), [k.request_id]);

  useEffect(() => {
    if (Math.abs(Date.now() - item.created_at) > 15_000) return;
    const a = document.activeElement;
    if (isTyping(a)) return;
    root.current?.focus();
  }, [item.created_at]);

  // Number keys pick an option of the question being answered; Enter sends. They work while
  // focus is inside the card, or anywhere when this is the only open request and nobody types.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || busy) return;
      const inside = !!root.current?.contains(e.target as Node);
      if (!inside && !(sole && !isTyping(e.target))) return;
      const typing = isTyping(e.target);
      if (e.key === "Enter" && !e.shiftKey) {
        if (e.target instanceof HTMLButtonElement) return;
        if (!complete) return;
        e.preventDefault();
        submit();
        return;
      }
      if (typing || !/^[1-9]$/.test(e.key)) return;
      const q = k.questions[current] ?? k.questions[0];
      if (!q || q.options.length === 0) return;
      const n = Number(e.key) - 1;
      const p = picks[q.id] ?? EMPTY;
      if (n < q.options.length) {
        const label = q.options[n]!.label;
        choose(q, label, q.multi_select ? !p.labels.includes(label) : true);
      } else if (n === q.options.length) {
        chooseOther(q, q.multi_select ? !p.other : true);
        requestAnimationFrame(() => otherFields.current[q.id]?.focus());
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <section
      ref={root}
      tabIndex={-1}
      data-request-id={k.request_id}
      data-open-request
      aria-label="The agent has a question"
      className="rounded-lg border border-border border-l-[3px] border-l-info bg-surface shadow-sm outline-none"
    >
      <header className="flex items-center gap-2 px-3 pt-2.5 text-sm">
        <CircleHelp className="size-4 shrink-0 text-info-text" />
        <h3 className="font-medium">{k.questions.length > 1 && isKept(k.request_id) ? `${k.questions.length} questions for you` : "The agent has a question"}</h3>
        <span className="ml-auto shrink-0 text-xs text-info-text">Waiting for you</span>
      </header>
      <div className="flex flex-col gap-4 px-3 py-3">
        {k.questions.map((q, qi) => {
          const p = picks[q.id] ?? EMPTY;
          const multi = q.multi_select;
          return (
            <fieldset
              key={q.id}
              className="flex min-w-0 flex-col gap-1.5"
              onFocusCapture={() => setCurrent(qi)}
              onClick={() => setCurrent(qi)}
            >
              {q.header ? <div className="text-2xs font-medium uppercase tracking-wide text-fg-subtle">{q.header}</div> : null}
              <legend className="p-0 text-sm font-medium [overflow-wrap:anywhere]">{q.text}</legend>
              {q.options.length === 0 ? (
                <Input
                  aria-label={q.text}
                  placeholder="Type your answer"
                  value={p.text}
                  disabled={busy}
                  onChange={(e) => update(q, (x) => ({ ...x, text: e.target.value }))}
                />
              ) : (
                <div className="flex flex-col gap-1" role={multi ? "group" : "radiogroup"} aria-label={q.text}>
                  {q.options.map((o, oi) => (
                    <Option
                      key={o.label}
                      n={oi + 1}
                      multi={multi}
                      name={`${k.request_id}-${q.id}`}
                      label={o.label}
                      description={o.description}
                      checked={p.labels.includes(o.label)}
                      disabled={busy}
                      showKey={qi === current}
                      onChange={(on) => choose(q, o.label, on)}
                    />
                  ))}
                  <Option
                    n={q.options.length + 1}
                    multi={multi}
                    name={`${k.request_id}-${q.id}`}
                    label="Other"
                    checked={p.other}
                    disabled={busy}
                    showKey={qi === current}
                    onChange={(on) => chooseOther(q, on)}
                  />
                  {p.other ? (
                    <Input
                      ref={(el) => {
                        otherFields.current[q.id] = el;
                      }}
                      aria-label={`Other answer for: ${q.text}`}
                      placeholder="Type your own answer"
                      className="ml-6 w-auto"
                      value={p.text}
                      disabled={busy}
                      onChange={(e) => update(q, (x) => ({ ...x, text: e.target.value }))}
                    />
                  ) : null}
                </div>
              )}
            </fieldset>
          );
        })}
      </div>
      <div className="flex flex-col gap-2 border-t border-border-subtle px-3 py-2">
        <div className="flex items-center gap-2">
          <Button variant="primary" loading={busy} disabled={!complete} onClick={submit}>
            Send answers
            {complete && !busy ? <Kbd className="opacity-80">Enter</Kbd> : null}
          </Button>
          {isKept(k.request_id) ? (
            <Button disabled={busy} title="The agent takes the choice that is easiest to change later" onClick={() => (settled() ? void sendAnswers(item, k.request_id, []) : undefined)}>
              You decide
            </Button>
          ) : null}
          {!complete ? <span className="text-xs text-fg-subtle">Answer every question to send.</span> : null}
        </div>
        {error ? (
          <p role="alert" className="rounded-md border border-danger-border bg-danger-soft px-2 py-1 text-xs text-danger-text">
            {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}

function Option(props: {
  n: number;
  multi: boolean;
  name: string;
  label: string;
  description?: string | null | undefined;
  checked: boolean;
  disabled: boolean;
  showKey: boolean;
  onChange: (on: boolean) => void;
}) {
  const { n, multi, name, label, description, checked, disabled, showKey, onChange } = props;
  const key = n <= 9 && showKey ? <Kbd className="mt-0.5 shrink-0">{String(n)}</Kbd> : <span className="w-[18px] shrink-0" />;
  if (multi) {
    return (
      <div className="flex items-start gap-2">
        {key}
        <Checkbox checked={checked} onChange={onChange} label={label} description={description} disabled={disabled} />
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2">
      {key}
      <label className={cn("flex min-w-0 cursor-pointer items-start gap-2 text-sm", disabled && "opacity-50")}>
        <input
          type="radio"
          name={name}
          checked={checked}
          disabled={disabled}
          onChange={() => onChange(true)}
          className="focus-ring mt-[3px] size-3.5 shrink-0 accent-[var(--accent)]"
        />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {label}
          {description ? <span className="block text-xs text-fg-subtle">{description}</span> : null}
        </span>
      </label>
    </div>
  );
}
