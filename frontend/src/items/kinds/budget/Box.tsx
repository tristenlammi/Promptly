import { Camera, Mic, X } from "lucide-react";
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";

import { ask as askPanel } from "@/components/ask/state";
import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { Composer } from "@/components/shared/Composer";
import { IconButton } from "@/components/shared/IconButton";
import { useDictation } from "@/hooks/useDictation";

import { budgetApi } from "./api";
import type { H } from "./common";
import { KindIcon, kindsFor } from "./kinds";
import { money } from "./logic";
import { isQuestion, learnedKinds, readLine, type Line } from "./say";
import { sayDay } from "./Spending";

const SAY = ["Lunch 14.50", "Can we afford tyres at 480?", "What did we spend on food?"];

/** The one box: what you spent, a question, your voice or a receipt. A plain
 *  line is read here as you type; a question is answered by the budget's own
 *  sums, and only what they can't tell goes to the Ask panel. */
export const Box = forwardRef<{ focus: () => void }, { item: H; today: string; onAdd: (l: Line, chosen: string | null) => void; onPhoto: (f: File) => void }>(function Box({ item, today, onAdd, onPhoto }, ref) {
  const { data } = item;
  const cur = data.settings.currency || "AUD";
  const [text, setText] = useState("");
  const [picking, setPicking] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [short, setShort] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<{ q: string; answer: string; more: string } | null>(null);
  const [hint, setHint] = useState(0);
  const field = useRef<{ focus: () => void }>(null);
  const file = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => field.current?.focus() }), []);

  const known = useMemo(() => new Set(data.categories.map((c) => c.id)), [data.categories]);
  const line = useMemo(() => readLine(text, today, learnedKinds(data), known), [data, known, text, today]);
  const asks = isQuestion(text);
  const kindId = chosen ?? line?.kind ?? null;
  const kind = data.categories.find((c) => c.id === kindId) ?? null;

  useEffect(() => {
    const t = window.setInterval(() => !document.hidden && setHint((i) => (i + 1) % SAY.length), 5000);
    return () => window.clearInterval(t);
  }, []);
  // On a phone the keyboard shouldn't jump up; what was heard is only shown.
  const mic = useDictation({ autoStop: true, onFinal: (said) => write(said.replace(/[.!]\s*$/, "")) });

  function write(v: string) {
    setText(v);
    setShort(false);
    if (v) setReply(null);
    if (!v) {
      setChosen(null);
      setPicking(false);
    }
  }
  const send = async () => {
    if (line) {
      onAdd(line, chosen);
      write("");
      return;
    }
    const q = text.trim();
    if (!asks) {
      setShort(true); // "lunch": how much?
      return;
    }
    setBusy(true);
    try {
      const a = await budgetApi.ask(item.fileId, q);
      write("");
      if (a.answer) setReply({ q, answer: a.answer, more: a.more });
      else askPanel({ text: q, send: true });
    } catch {
      setReply({ q, answer: item.connected ? "I couldn't work that out just now." : "Questions need a connection. What you spend can be added without one.", more: "" });
    } finally {
      setBusy(false);
    }
  };

  const top =
    mic.status !== "idle" ? (
      <div className="bu-hear" role="status">
        {mic.isRecording && (
          <span aria-hidden>
            {Array.from({ length: 5 }, (_, i) => (
              <i key={i} />
            ))}
          </span>
        )}
        {mic.isRecording ? "Listening" : "Writing it down"}
      </div>
    ) : reply ? (
      <div className="bu-reply" role="status">
        <div className="min-w-0 flex-1">
          <small>{reply.q}</small>
          <b>{reply.answer}</b>
          {reply.more && <p>{reply.more}</p>}
          <Button variant="ghost" size="sm" className="-ml-2.5 mt-1" onClick={() => askPanel({ text: reply.q, send: false })}>
            Talk it through
          </Button>
        </div>
        <IconButton label="Close the answer" icon={X} onClick={() => setReply(null)} />
      </div>
    ) : line ? (
      <div className="motion-rise-in">
        <div className="bu-pre">
          <div className="min-w-0 flex-1" aria-live="polite">
            <b>
              {line.name}, {money(Math.abs(line.amount_cents), cur)}
            </b>
            <small>{line.amount_cents > 0 ? `Money in, ${sayDay(line.date, today).toLowerCase()}` : sayDay(line.date, today)}</small>
          </div>
          <Chip active={picking} onClick={() => setPicking(!picking)} icon={<KindIcon cat={kind} className="h-4 w-4" />}>
            {kind?.name ?? "What kind?"}
          </Chip>
        </div>
        {picking && (
          <div className="bu-kinds">
            {kindsFor(data, line.amount_cents > 0).map((c) => (
              <Chip
                key={c.id}
                active={c.id === kindId}
                icon={<KindIcon cat={c} className="h-4 w-4" />}
                onClick={() => {
                  setChosen(c.id);
                  setPicking(false);
                  field.current?.focus();
                }}
              >
                {c.name}
              </Chip>
            ))}
          </div>
        )}
      </div>
    ) : short ? (
      <p className="bu-pre" role="status">
        How much was it?
      </p>
    ) : mic.error ? (
      <p className="bu-pre !font-normal text-[var(--text-muted)]" role="alert">
        {mic.error}
      </p>
    ) : undefined;

  const listening = mic.status !== "idle";
  return (
    <>
      <Composer
        ref={field}
        className="bu-box"
        value={text}
        onChange={write}
        onSend={() => void send()}
        busy={busy}
        label="What did you spend? Or ask about your money"
        placeholder={SAY[hint]}
        sendLabel={asks ? "Ask" : "Add"}
        top={top}
        after={
          !text && (
            <>
              {mic.supported && <IconButton label={listening ? "That's it" : "Say it"} icon={Mic} active={listening} disabled={mic.status === "transcribing"} onClick={mic.toggle} />}
              <IconButton label="Photo of a receipt" icon={Camera} onClick={() => file.current?.click()} />
            </>
          )
        }
      />
      <input
        ref={file}
        type="file"
        accept="image/*"
        hidden
        aria-label="Photo of a receipt"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onPhoto(f);
        }}
      />
    </>
  );
});
