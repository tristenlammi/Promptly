import { ArrowRight, Loader2, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useAvailableModels } from "@/hooks/useProviders";
import { useEditorModel } from "@/lib/editorModel";
import { noModelWords } from "@/lib/noModel";
import { apiErrorMessage } from "@/utils/apiError";

import { quietDate } from "../board";
import { notesApi, type Answer } from "../api";
import { useNotes } from "../store";
import { displayTitle, type Note } from "../types";

/**
 * A question to your own notes. Only this button (or Enter on a question)
 * lets a model read them: the few that fit, and the answer says which.
 */
export function AskNotes({ question, asked, onAsk, onOpen }: { question: string; /** Which question was sent. */ asked: { q: string; n: number } | null; onAsk: () => void; onOpen: (id: string) => void }) {
  // Which models there are: Notes may be the first page opened.
  const waiting = useAvailableModels().isLoading;
  const { providerId, modelId } = useEditorModel();
  const [state, setState] = useState<{ q: string; answer?: Answer; error?: string } | null>(null);
  const run = useRef<AbortController | null>(null);
  const on = asked?.q === question;

  useEffect(() => {
    if (!on) return;
    if (waiting) return setState({ q: question });
    if (!providerId || !modelId) return setState({ q: question, error: noModelWords() });
    const c = new AbortController();
    run.current = c;
    setState({ q: question });
    notesApi
      .ask(question, { provider_id: providerId, model_id: modelId }, c.signal)
      .then((answer) => !c.signal.aborted && setState({ q: question, answer }))
      .catch((e) => !c.signal.aborted && setState({ q: question, error: navigator.onLine === false ? "You're offline. Connect to ask your notes." : apiErrorMessage(e, "That didn't work just now. Try again.") }));
    return () => c.abort();
  }, [on, asked, question, providerId, modelId, waiting]);

  if (!on || state?.q !== question)
    return (
      <button type="button" onClick={onAsk} className="note-ask-row">
        <Sparkles className="h-5 w-5 shrink-0 text-[var(--text-muted)]" aria-hidden />
        <span className="min-w-0 flex-1 truncate">
          Ask your notes <span className="text-[var(--text-muted)]">“{question}”</span>
        </span>
        <ArrowRight className="h-5 w-5 shrink-0 text-[var(--text-muted)]" aria-hidden />
      </button>
    );

  const { answer, error } = state;
  return (
    <section aria-label="Answer from your notes" aria-live="polite" className="note-answer">
      {error ? (
        <div className="flex flex-wrap items-center gap-3 text-[15px]">
          <p role="alert" className="min-w-0 flex-1">
            {error}
          </p>
          <button type="button" onClick={onAsk} className="note-text-btn text-[var(--accent-text)]">
            Try again
          </button>
        </div>
      ) : !answer ? (
        <p className="flex items-center gap-3 text-[15px] text-[var(--text-muted)]">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> Reading your notes
        </p>
      ) : (
        <>
          <p className="whitespace-pre-wrap text-[19px] font-medium leading-snug">{answer.answer}</p>
          {answer.notes.slice(0, answer.found ? Math.max(1, answer.from.length) : 0).map((n) => (
            <Source key={n.id} card={n} onOpen={onOpen} />
          ))}
        </>
      )}
    </section>
  );
}

function Source({ card, onOpen }: { card: Note; onOpen: (id: string) => void }) {
  const n = useNotes((s) => s.notes[card.id]) ?? card;
  return (
    <button type="button" onClick={() => onOpen(n.id)} className="note-c note-source" data-color={n.color}>
      <span className="min-w-0 flex-1 truncate font-medium">{displayTitle(n)}</span>
      <span className="note-muted shrink-0 text-[13px]">{quietDate(n.updated_at)}</span>
    </button>
  );
}
