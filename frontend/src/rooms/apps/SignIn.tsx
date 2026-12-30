/**
 * Signing in to another app, drawn from the steps its bridge gives: boxes to
 * fill in, a code or picture to scan, or only waiting. What is typed is read
 * from the boxes once, sent, and wiped: it is never kept in the page.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2 } from "lucide-react";
import QRCode from "qrcode";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { roomAppsApi, type ChatApp, type LoginField, type LoginStep } from "@/api/roomApps";
import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { Field, Select, TextInput } from "@/components/shared/Field";
import { ListRow } from "@/components/shared/ListRow";
import { apiErrorMessage } from "@/utils/apiError";

import { BOOTSTRAP_KEY } from "../cache";

export function SignIn({ app, onDone, onBack }: { app: ChatApp; onDone: () => void; onBack: () => void }) {
  const qc = useQueryClient();
  const ways = useQuery({ queryKey: ["rooms", "app-ways", app.id], queryFn: () => roomAppsApi.ways(app.id), staleTime: 0, retry: 1 });
  const [step, setStep] = useState<LoginStep | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const begun = useRef(false);
  const waiting = useRef<AbortController | null>(null);

  const refused = useCallback((err: unknown) => {
    // A refused sign-in is over: nothing tries again by itself.
    begun.current = false;
    setStep(null);
    setError(apiErrorMessage(err, "That didn't work. Try again in a while."));
  }, []);
  const took = useCallback(
    (s: LoginStep) => {
      setStep(s);
      if (s.type !== "complete") return;
      begun.current = false;
      void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
    },
    [qc],
  );

  // Left halfway: the bridge forgets it.
  useEffect(
    () => () => {
      waiting.current?.abort();
      if (begun.current) void roomAppsApi.loginStop(app.id).catch(() => undefined);
    },
    [app.id],
  );

  const begin = async (way: string) => {
    setBusy(true);
    setError(null);
    try {
      begun.current = true;
      took(await roomAppsApi.login(app.id, way));
    } catch (err) {
      refused(err);
    } finally {
      setBusy(false);
    }
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const el = form.current;
    if (!el || busy) return;
    const answers: Record<string, string> = {};
    for (const [k, v] of new FormData(el)) if (typeof v === "string") answers[k] = v;
    setBusy(true);
    const going = roomAppsApi.loginStep(app.id, answers);
    // Off to the bridge: nothing of it stays here.
    el.reset();
    for (const k of Object.keys(answers)) delete answers[k];
    try {
      took(await going);
    } catch (err) {
      refused(err);
    } finally {
      setBusy(false);
    }
  };

  const back = async () => {
    waiting.current?.abort();
    setBusy(true);
    try {
      took(await roomAppsApi.loginBack(app.id));
    } catch (err) {
      refused(err);
    } finally {
      setBusy(false);
    }
  };

  // Something to scan or approve elsewhere: wait for it. The person may well
  // leave this page for that (their phone is where they say yes), and a phone
  // then cuts the line: so without any answer, ask again.
  useEffect(() => {
    if (step?.type !== "display_and_wait") return;
    const stop = new AbortController();
    waiting.current = stop;
    let again = 0;
    const ask = () =>
      void roomAppsApi.loginWait(app.id, stop.signal).then(
        (s) => !stop.signal.aborted && took(s),
        (err: { response?: unknown }) => {
          if (stop.signal.aborted) return;
          if (err.response) refused(err);
          else again = window.setTimeout(ask, 2000);
        },
      );
    ask();
    return () => {
      stop.abort();
      window.clearTimeout(again);
    };
  }, [step, app.id, took, refused]);

  if (step?.type === "complete") {
    return (
      <div className="flex flex-col items-center gap-3 px-2 pb-4 pt-6 text-center" role="status">
        <CheckCircle2 aria-hidden className="h-10 w-10 text-[var(--success)]" />
        <h3 className="ui-heading">{app.name} is connected</h3>
        <p className="ui-small max-w-[40ch]">Your latest chats come in now, all in your list. What goes in Quiet is up to you. Older messages come when you scroll up in a chat.</p>
        <Button variant="primary" onClick={onDone} className="mt-2">
          See your chats
        </Button>
      </div>
    );
  }

  if (step?.type === "user_input" && step.fields?.length) {
    return (
      <form ref={form} onSubmit={(e) => void send(e)} className="flex flex-col gap-4 pb-2" autoComplete="off">
        {step.wrong && <Callout tone="warning">{step.wrong}</Callout>}
        {step.words && <p className="whitespace-pre-line">{step.words}</p>}
        {step.pictures?.map((src) => <img key={src.slice(-40)} src={src} alt="Shown by the app" className="max-h-56 self-center rounded-xl" />)}
        {step.fields.map((f, i) => (
          <Answer key={f.id} f={f} first={i === 0} disabled={busy} />
        ))}
        <p className="ui-small">This goes straight to {app.name}. Promptly doesn't keep it.</p>
        <div className="flex justify-end gap-2">
          {step.back && (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void back()} className="mr-auto">
              Another way
            </Button>
          )}
          <Button type="button" variant="ghost" disabled={busy} onClick={onBack}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "One moment…" : "Continue"}
          </Button>
        </div>
      </form>
    );
  }

  if (step?.type === "display_and_wait") {
    return (
      <div className="flex flex-col items-center gap-4 pb-4 text-center">
        {step.words && <p className="whitespace-pre-line">{step.words}</p>}
        <Shown show={step.show} />
        <p className="ui-small flex items-center gap-2" role="status">
          <span className="ui-spin" aria-hidden /> Waiting for {app.name}
        </p>
        <div className="flex gap-2">
          {step.back && (
            <Button variant="ghost" disabled={busy} onClick={() => void back()}>
              Another way
            </Button>
          )}
          <Button variant="ghost" onClick={onBack}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  // Before anything is typed: what it means, in plain words.
  const w = ways.data;
  const many = (w?.ways.length ?? 0) > 1;
  return (
    <div className="flex flex-col gap-4 pb-2">
      {error && <Callout tone="warning">{error}</Callout>}
      <ul className="flex flex-col gap-2.5">
        {[`This isn't made by ${app.name}. It signs in as you, the way a new phone would.`, ...(w?.warnings ?? []), "Your messages pass through this Promptly server. Only you see them here, and its AI never reads them."].map((t) => (
          <li key={t} className="flex gap-3">
            <span aria-hidden className="mt-[9px] h-[5px] w-[5px] shrink-0 rounded-full bg-[var(--text-muted)]" />
            <span>{t}</span>
          </li>
        ))}
      </ul>
      {ways.isError ? (
        <Callout tone="warning">
          {app.name} can't be reached from here just now.{" "}
          <button type="button" className="font-semibold underline" onClick={() => void ways.refetch()}>
            Try again
          </button>
        </Callout>
      ) : many ? (
        <div>
          <h3 className="ui-heading pb-1">How do you want to sign in?</h3>
          {w!.ways.map((x) => (
            <ListRow key={x.id} title={x.name} disabled={busy} onClick={() => void begin(x.id)} className="-mx-3" />
          ))}
        </div>
      ) : (
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onBack}>
            Not now
          </Button>
          <Button variant="primary" disabled={busy || !w?.ways.length} onClick={() => w && void begin(w.ways[0].id)}>
            {busy ? "One moment…" : error ? "Start again" : "Go on"}
          </Button>
        </div>
      )}
      {w && (
        <p className="ui-small">
          Made possible by{" "}
          <a href={w.program.source} target="_blank" rel="noreferrer" className="underline">
            {w.program.name}
          </a>
          , free software under {w.program.licence}.
        </p>
      )}
    </div>
  );
}

const TYPE: Record<LoginField["kind"], string> = { username: "text", password: "password", code: "text", tel: "tel", email: "email", select: "text", text: "text" };

function Answer({ f, first, disabled }: { f: LoginField; first: boolean; disabled: boolean }) {
  return (
    <Field label={f.name} hint={f.hint || undefined}>
      {f.kind === "select" ? (
        <Select name={f.id} disabled={disabled} required={!f.optional} defaultValue={f.first || undefined}>
          {f.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      ) : (
        <TextInput
          name={f.id}
          type={TYPE[f.kind] ?? "text"}
          disabled={disabled}
          required={!f.optional}
          data-autofocus={first || undefined}
          autoComplete={f.kind === "code" ? "one-time-code" : "off"}
          inputMode={f.kind === "code" ? "numeric" : undefined}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
      )}
    </Field>
  );
}

/** A picture, a code to scan, or one to type over there. */
function Shown({ show }: { show: LoginStep["show"] }) {
  const [src, setSrc] = useState<string | null>(null);
  const qr = show?.kind === "qr" ? show.data : null;
  useEffect(() => {
    if (!qr) return setSrc(null);
    let on = true;
    void QRCode.toDataURL(qr, { margin: 1, width: 240, errorCorrectionLevel: "M" }).then((u) => on && setSrc(u));
    return () => {
      on = false;
    };
  }, [qr]);
  if (show?.picture) return <img src={show.picture} alt="Shown by the app" className="max-h-64 rounded-xl" />;
  if (qr) return src ? <img src={src} alt="Code to scan with your phone" width={240} height={240} className="rounded-xl bg-white p-2" /> : null;
  if (show?.data && show.kind !== "nothing") return <b className="select-all text-[28px] tracking-[0.12em]">{show.data}</b>;
  return null;
}
