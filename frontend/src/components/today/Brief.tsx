import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Settings2 } from "lucide-react";
import { useState, type CSSProperties } from "react";
import { Link, useNavigate } from "react-router-dom";

import { briefApi, type BriefSettings, type TodayBrief, type TodayData } from "@/api/today";
import { ModelSelector } from "@/components/chat/ModelSelector";
import { Sheet } from "@/items/ui";
import { useSelectedModel } from "@/store/modelStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

const LARGE = "text-balance text-[1.375rem] leading-[1.4] tracking-tight md:text-[1.75rem] md:leading-[1.36]";

/** Fades in after a moment (index.css has the keyframes, and cuts it short for reduced motion). */
const comesIn = (delay: number): CSSProperties => ({ animation: `motion-fade-in 650ms ease-out ${delay}ms both` });

const orList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`);

/** The day in a few sentences, at the top of Today (``app/today/day.py``): a
 *  greeting, what matters with a quiet link on each thing, and at most one
 *  button. Without a brief (nothing known yet, or taken off) only the greeting. */
export function Brief({ data }: { data: TodayData }) {
  const brief = data.brief;
  return (
    <section aria-label="Your day" className="mb-6 max-w-[46rem] md:mb-8">
      <h1 className={cn(LARGE, "font-semibold text-[var(--text-muted)]")}>{data.greeting}.</h1>
      {brief && brief.lines.length > 0 && <Words key={brief.text} brief={brief} />}
      {brief && brief.gaps.length > 0 && <p className="mt-2 text-sm text-[var(--text-muted)]">Couldn't read {orList(brief.gaps)} just now.</p>}
      {brief?.action && <Action key={brief.action.key} action={brief.action} />}
      {/* One question at a time: Suggestions may be asking theirs. */}
      {brief?.offer && !(data.suggestions && !data.suggestions.on) && <Offer offer={brief.offer} />}
    </section>
  );
}

/** Each sentence comes in a moment after the one before it. New words fade in once. */
function Words({ brief }: { brief: TodayBrief }) {
  return (
    <p className={cn(LARGE, "font-semibold text-[var(--text)]")} data-testid="today-brief" data-by={brief.by}>
      {brief.lines.map((line, i) => (
        <span key={line.facts.join()} style={comesIn(i * 110)}>
          {line.parts.map(([words, url], j) =>
            url ? (
              <Link
                key={j}
                to={url}
                className="rounded-sm underline decoration-[var(--highlight)] decoration-1 underline-offset-[0.22em] transition-colors hover:decoration-[var(--text)]"
              >
                {words}
              </Link>
            ) : (
              words
            ),
          )}{" "}
        </span>
      ))}
    </p>
  );
}

const PILL = "inline-flex min-h-11 items-center rounded-full bg-[var(--accent-strong)] px-5 text-sm font-medium text-white transition hover:opacity-90 active:scale-[0.98] disabled:opacity-60 md:min-h-9 md:px-4";
const QUIET = "min-h-11 rounded-full px-3 text-sm text-[var(--text-muted)] transition hover:text-[var(--text)] disabled:opacity-60 md:min-h-9";

function Action({ action }: { action: NonNullable<TodayBrief["action"]> }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const again = () => qc.invalidateQueries({ queryKey: ["today"] });

  const run = async (what: () => Promise<void>, sorry: string) => {
    setBusy(true);
    try {
      await what();
    } catch (err) {
      toast.error(apiErrorMessage(err, sorry));
    } finally {
      await again();
      setBusy(false);
    }
  };
  const undo = (token: string) => run(() => briefApi.undo(token), "Couldn't undo that.");
  const go = () => {
    if (action.kind === "open") return action.url && navigate(action.url);
    void run(async () => {
      const { done, undo: token } = await briefApi.act(action.key);
      toast.success(done, { action: { label: "Undo", onClick: () => void undo(token) } });
    }, "Couldn't do that.");
  };
  return (
    <div className="mt-4 flex flex-wrap items-center gap-1" style={comesIn(380)}>
      <button type="button" disabled={busy} onClick={go} className={PILL}>
        {action.label}
      </button>
      <button type="button" disabled={busy} onClick={() => void run(() => briefApi.notNow(action.key), "Couldn't put that away.")} className={QUIET}>
        Not now
      </button>
    </div>
  );
}

/** Once, for somebody who already has a model at work on their mail or suggestions. */
function Offer({ offer }: { offer: NonNullable<TodayBrief["offer"]> }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const answer = async (what: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await what();
      await qc.invalidateQueries({ queryKey: ["today"] });
    } catch (err) {
      toast.error(apiErrorMessage(err, "Couldn't save that."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[var(--text-muted)]">
      <p className="min-w-0 basis-64 flex-1">
        Let {offer.model_id} put this in better words? It gets these lines, normally once a morning, and nothing from your email.
      </p>
      <span className="-ml-3 flex sm:ml-0">
        <button type="button" disabled={busy} onClick={() => void answer(() => briefApi.set({ ...offer, mail: false }))} className={cn(QUIET, "font-medium text-[var(--text)]")}>
          Turn on
        </button>
        <button type="button" disabled={busy} onClick={() => void answer(briefApi.closeOffer)} className={QUIET}>
          No thanks
        </button>
      </span>
    </div>
  );
}

/** The small button for who words the brief. */
export function BriefSettingsButton({ settings }: { settings: BriefSettings }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-label="How your day is written"
        title="How your day is written"
        onClick={() => setOpen(true)}
        className="rounded-md p-2 text-[var(--text-muted)] transition hover:bg-[var(--hover)] hover:text-[var(--text)] md:p-1.5"
      >
        <Settings2 className="h-3.5 w-3.5" />
      </button>
      {open && <BriefSheet now={settings} onClose={() => setOpen(false)} />}
    </>
  );
}

/** On or off, which model, and whether it hears who's waiting for a reply. */
export function BriefSheet({ now, onClose }: { now: BriefSettings; onClose: () => void }) {
  const qc = useQueryClient();
  const selected = useSelectedModel();
  const [mail, setMail] = useState(now.mail);
  const [saving, setSaving] = useState(false);
  const on = Boolean(now.model);
  // Only somebody with mail here has anybody waiting in it.
  const { data: today } = useQuery<TodayData>({ queryKey: ["today"], enabled: false });
  const hasMail = Boolean(today?.sections.mail) || now.mail;
  const save = async (model: BriefSettings["model"]) => {
    setSaving(true);
    try {
      await briefApi.set(model ? { ...model, mail } : null);
      void qc.invalidateQueries({ queryKey: ["today"] });
      onClose();
    } catch (err) {
      toast.error(apiErrorMessage(err, "Couldn't change that."));
      setSaving(false);
    }
  };
  const same = on && selected?.model_id === now.model?.model_id && selected?.provider_id === now.model?.provider_id && mail === now.mail;
  return (
    <Sheet open onClose={onClose} title="How your day is written" size="sm">
      <div className="space-y-4">
        <p className="px-1 text-sm text-[var(--text)]">
          Promptly writes it itself, and no model reads anything. If you like, a model can put the same lines in better words.
        </p>
        <ul className="list-disc space-y-1.5 pl-6 pr-1 text-sm text-[var(--text)]">
          <li>Once a morning, and again if something important comes up, it gets the lines at the top of Today: names, times and amounts. Nothing from your messages, journal or health.</li>
          <li>What it writes is checked against those lines. If anything is off, you see Promptly's own words.</li>
        </ul>
        {hasMail && (
          <label className="flex items-start gap-2.5 px-1 text-sm text-[var(--text)]">
            <input type="checkbox" className="mt-1" checked={mail} onChange={(e) => setMail(e.target.checked)} />
            <span>
              Also who is waiting for a reply
              <span className="block text-xs text-[var(--text-muted)]">Their name and since when, never what they wrote.</span>
            </span>
          </label>
        )}
        {/* The list of models opens downwards, over the space above the buttons. */}
        <div className="flex min-h-[18rem] flex-col justify-between gap-4 px-1">
          <div className="flex items-start justify-between gap-3">
            <span className="min-w-0 text-sm text-[var(--text)]">
              Model
              <span className="mt-0.5 block text-xs text-[var(--text-muted)]">{on ? `Using ${now.model?.model_id} now.` : "A small, cheap one is enough."}</span>
            </span>
            <div className="relative shrink-0">
              <ModelSelector />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            {on && (
              <button type="button" disabled={saving} onClick={() => void save(null)} className="min-h-10 rounded-lg border border-[var(--border)] px-3 text-sm text-[var(--text)] hover:bg-[var(--hover)] md:min-h-9">
                Turn off
              </button>
            )}
            <button
              type="button"
              disabled={saving || !selected || same}
              onClick={() => selected && void save({ provider_id: selected.provider_id, model_id: selected.model_id })}
              className="min-h-10 rounded-lg bg-[var(--accent-strong)] px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50 md:min-h-9"
            >
              {on ? "Save" : "Turn on"}
            </button>
          </div>
        </div>
      </div>
    </Sheet>
  );
}
