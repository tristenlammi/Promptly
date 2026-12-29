import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, MapPin } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useChatModels } from "@/hooks/useProviders";
import { LocationInput } from "@/components/maps/LocationInput";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Field, TextInput } from "@/components/shared/Field";
import { mapsSearchLink } from "@/maps/links";
import { useSelectedModel } from "@/store/modelStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { mailApi, personName, type MailSettings, type Person, type Stopped, type ThreadRef } from "./api";
import { forInput, hintWords, laterChoices, sendChoices, type Choice } from "./later";

function localDay(d = new Date()): string {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

const Reading = ({ on }: { on: boolean }) => (on ? <p className="flex items-center gap-2 text-sm text-[var(--text-muted)]" role="status"><span className="ui-spin" />Reading the email for the details…</p> : null);

/** Add to Calendar from an email. The AI has a go at filling it in, and you check it. */
export function EventSheet({ accountId, threadKey, subject, onClose }: { accountId: string; threadKey: string; subject: string; onClose: () => void }) {
  const selected = useSelectedModel();
  const [title, setTitle] = useState(subject.replace(/^((re|fwd?):\s*)+/i, ""));
  const [day, setDay] = useState(localDay());
  const [time, setTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [place, setPlace] = useState("");
  const { isFetching } = useQuery({
    queryKey: ["mail-event-draft", accountId, threadKey, selected?.model_id],
    enabled: !!selected,
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      const got = await mailApi.eventDraft(accountId, threadKey, { provider_id: selected!.provider_id, model_id: selected!.model_id, today: localDay() });
      if (got.title) setTitle(got.title);
      if (/^\d{4}-\d{2}-\d{2}$/.test(got.date)) setDay(got.date);
      if (/^\d{2}:\d{2}$/.test(got.time)) setTime(got.time);
      if (/^\d{2}:\d{2}$/.test(got.end_time)) setEndTime(got.end_time);
      if (got.location) setPlace(got.location);
      return got;
    },
  });
  const add = useMutation({
    mutationFn: () => mailApi.addEvent(accountId, threadKey, {
      title, all_day: !time, location: place,
      start: time ? `${day}T${time}:00` : day,
      end: time && endTime ? `${day}T${endTime}:00` : undefined,
    }),
    onSuccess: () => {
      toast.success("Added to your calendar.");
      onClose();
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't add that.")),
  });
  return (
    <Dialog open size="sm" title="Add to calendar" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={add.isPending} disabled={!title.trim() || !day} onClick={() => add.mutate()}>Add</Button></>}>
      <div className="grid gap-3">
      <Reading on={isFetching} />
      <Field label="What"><TextInput value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} /></Field>
      <Field label="Day"><TextInput type="date" value={day} onChange={(e) => setDay(e.target.value)} /></Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="From"><TextInput type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
        <Field label="Until"><TextInput type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} disabled={!time} /></Field>
      </div>
      <Field label="Where"><LocationInput value={place} onChange={setPlace} maxLength={500} aria-label="Where" unstyled inlineList className="ui-field" /></Field>
      {place.trim().length > 3 && (
        <a href={mapsSearchLink(place.trim())} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 items-center gap-1.5 self-start text-sm font-medium underline decoration-[var(--highlight)] underline-offset-4">
          <MapPin className="h-4 w-4" />See it in Maps
        </a>
      )}
      <p className="ui-small">{time ? "" : "With no time, it's added as an all-day event. "}Check the details: AI can get them wrong.</p>
    </div>
    </Dialog>
  );
}

/** A reminder in Tasks from an email: a bill to pay, something to follow up.
 *  The AI has a go at the title, the day it's due and the amount, and you check it. */
export function ReminderSheet({ accountId, threadKey, subject, onClose }: { accountId: string; threadKey: string; subject: string; onClose: () => void }) {
  const selected = useSelectedModel();
  const [title, setTitle] = useState(subject.replace(/^((re|fwd?):\s*)+/i, ""));
  const [due, setDue] = useState("");
  const [note, setNote] = useState("");
  const { isFetching } = useQuery({
    queryKey: ["mail-task-draft", accountId, threadKey, selected?.model_id],
    enabled: !!selected,
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      const got = await mailApi.taskDraft(accountId, threadKey, { provider_id: selected!.provider_id, model_id: selected!.model_id, today: localDay() });
      if (got.title) setTitle(got.title);
      if (/^\d{4}-\d{2}-\d{2}$/.test(got.due)) setDue(got.due);
      const kept = [got.amount, got.note].filter(Boolean).join(", ");
      if (kept) setNote(kept);
      return got;
    },
  });
  const add = useMutation({
    mutationFn: () => mailApi.addTask(accountId, threadKey, { title: title.trim(), due: due || undefined, note: note.trim() }),
    onSuccess: () => {
      toast.success(due ? `Added to Tasks, due ${new Date(`${due}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}.` : "Added to Tasks.");
      onClose();
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't add that task.")),
  });
  return (
    <Dialog open size="sm" title="Remind me" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={add.isPending} disabled={!title.trim()} onClick={() => add.mutate()}>Add</Button></>}>
      <div className="grid gap-3">
      <Reading on={isFetching} />
      <Field label="What to do"><TextInput value={title} onChange={(e) => setTitle(e.target.value)} maxLength={500} /></Field>
      <Field label="By when"><TextInput type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
      <Field label="Note"><TextInput value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="How much, a number to use" /></Field>
      <p className="ui-small">{due ? "It shows in Tasks on that day, with a link back to this email. " : "With no day, it goes to your Tasks inbox, with a link back to this email. "}{selected ? "Check the details: AI can get them wrong." : ""}</p>
    </div>
    </Dialog>
  );
}

/** Pick a time: a few that make sense now, or your own. */
export function PickTime({ title, about, choices, word, onPick, onClose }: { title: string; about?: string; choices: Choice[]; word: string; onPick: (when: Date) => void; onClose: () => void }) {
  const [own, setOwn] = useState("");
  const [asking, setAsking] = useState(false);
  const past = own !== "" && new Date(own).getTime() <= Date.now();
  return (
    <Dialog open size="sm" title={title} description={about} onClose={onClose}>
      <div className="em-pick">
        {choices.map((c) => <button key={c.label} type="button" onClick={() => onPick(c.when)}><span>{c.label}</span><small>{hintWords(c.when)}</small></button>)}
        {asking ? (
          <form onSubmit={(e) => { e.preventDefault(); if (own && !past) onPick(new Date(own)); }}>
            <TextInput type="datetime-local" autoFocus className="min-w-0 flex-1" value={own} min={forInput(new Date())} aria-label="Day and time" aria-invalid={past || undefined} onChange={(e) => setOwn(e.target.value)} />
            <Button type="submit" variant="primary" disabled={!own || past}>{word}</Button>
            {past && <small className="w-full">That's in the past.</small>}
          </form>
        ) : <button type="button" onClick={() => setAsking(true)}><span>Pick a day and time</span></button>}
      </div>
    </Dialog>
  );
}

/** Out of your inbox until then, or until someone replies. */
export function LaterSheet({ onPick, onClose }: { onPick: (when: Date) => void; onClose: () => void }) {
  return <PickTime title="Bring it back" choices={laterChoices()} word="Pick" onPick={onPick} onClose={onClose} />;
}

export function SendLaterSheet({ onPick, onClose }: { onPick: (when: Date) => void; onClose: () => void }) {
  return <PickTime title="Send it" about="It goes by itself then, also with Promptly closed. Until that moment you can stop it, in Drafts." choices={sendChoices()} word="Send then" onPick={onPick} onClose={onClose} />;
}

/** "Stop these": asks first, then does what the sender offers. */
export function StopSheet({ at, from, onDone, onLetter, onSpam, onClose }: {
  at: ThreadRef;
  from: Person;
  /** It's done: these have been put away. */
  onDone: (got: Stopped) => void;
  /** They only take a mail: yours to see before it goes. */
  onLetter: (letter: NonNullable<Stopped["letter"]>, got: Stopped) => void;
  onSpam: () => void;
  onClose: () => void;
}) {
  const [got, setGot] = useState<Stopped | null>(null);
  const [error, setError] = useState<string | null>(null);
  const name = personName(from);
  const stop = useMutation({
    mutationFn: () => mailApi.stopThese(at.account_id, at.key),
    onSuccess: (out) => {
      if (out.way === "done") { onDone(out); onClose(); }
      else if (out.way === "mail" && out.letter) { onLetter(out.letter, out); onClose(); }
      else setGot(out);
    },
    onError: (e) => setError(apiErrorMessage(e, "That didn't work just now.")),
  });
  if (got) {
    return (
      <Dialog open size="sm" title={got.link ? "One more step" : `${name} doesn't say how`} onClose={onClose}
        footer={got.link
          ? <><Button variant="ghost" onClick={onClose}>Not now</Button><Button variant="primary" rightIcon={<ExternalLink size={16} />} onClick={() => { window.open(got.link, "_blank", "noopener,noreferrer"); onClose(); }}>Open their page</Button></>
          : <><Button variant="ghost" onClick={onClose}>Leave it</Button><Button variant="primary" onClick={() => { onSpam(); onClose(); }}>It's spam</Button></>}
      >
        <p>{got.link
          ? `${name} only lets you leave on their own page, at ${got.host}. Promptly never opens a link from an email by itself. What they send from now on is put away without a sound.`
          : "There's no way in this email to leave the list. What they send from now on is put away without a sound. Is it something you never asked for? Then it's spam."}</p>
      </Dialog>
    );
  }
  return (
    <Dialog open size="sm" title={`Stop ${name}?`} onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>Keep them</Button><Button variant="primary" loading={stop.isPending} onClick={() => stop.mutate()}>Stop these</Button></>}
    >
      <p>Promptly asks them to take you off their list, and puts their old emails away.</p>
      {error && <p role="alert" className="mt-3 text-sm text-[var(--danger-ink)]">{error}</p>}
    </Dialog>
  );
}

/** Asked once, when you add a mailbox: may AI help sort? Plainly what is read, and by whom. */
export function SortingSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  useChatModels();
  const model = useSelectedModel();
  const answer = useMutation({
    mutationFn: (yes: boolean) => mailApi.setSorting(yes && model ? { provider_id: model.provider_id, model_id: model.model_id } : {}),
    onSuccess: (next: MailSettings, yes) => {
      qc.setQueryData(["mail-settings"], next);
      void qc.invalidateQueries({ queryKey: ["mail-overview"] });
      if (yes) toast.success("AI helps sort your mail from now on.");
      onClose();
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't save that.")),
  });
  if (!model) return null;
  return (
    <Dialog open size="sm" title="May AI help sort your mail?" dismissible={!answer.isPending} onClose={() => answer.mutate(false)}
      footer={<><Button variant="ghost" disabled={answer.isPending} onClick={() => answer.mutate(false)}>No, thanks</Button><Button variant="primary" loading={answer.isPending && answer.variables} onClick={() => answer.mutate(true)}>Yes, help me</Button></>}
    >
      <SortingWords model={model} />
      <p className="ui-small mt-3">Your mail is sorted without it too. You can change this any time in Mail settings.</p>
    </Dialog>
  );
}

/** What is read, and by which model. The same words where you say yes and in the settings. */
export function SortingWords({ model }: { model: { display_name: string; provider_name: string; provider_type: string } }): ReactNode {
  const here = model.provider_type === "ollama";
  return (
    <div className="grid gap-2.5 text-[15px] leading-normal">
      <p>It says in one line what an email is about, and sees better who is waiting for your answer.</p>
      <p><b className="font-semibold">What it reads:</b> emails from people, from the last two weeks, and new ones as they come in. Not newsletters and receipts.</p>
      <p><b className="font-semibold">Who reads it:</b> {model.display_name}{here ? ", on your own server. Nothing leaves it." : `, from ${model.provider_name}. Those emails are sent there to be read.`}</p>
    </div>
  );
}
