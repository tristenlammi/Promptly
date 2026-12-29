import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, Cake, ListChecks, Loader2, Settings2, Sparkles, X } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { suggestionsApi, type Suggestion, type TodaySuggestions } from "@/api/today";
import { ModelSelector } from "@/components/chat/ModelSelector";
import { Sheet } from "@/items/ui";
import { useSelectedModel } from "@/store/modelStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { dayName, hhmm } from "./HubCards";

/** "Friday · 7:00 pm · from Kate's email": when it is, and how Promptly knows. */
export function because(s: Suggestion, today: string): string {
  const nights = s.kind === "event" ? Math.round((Date.parse(s.end) - Date.parse(s.day)) / 86_400_000) : 0;
  const when = [s.kind === "task" ? `Due ${dayName(s.day, today).replace(/^To/, "to")}` : dayName(s.day, today), s.time ? hhmm(s.time) : "", nights > 0 ? `${nights} night${nights === 1 ? "" : "s"}` : ""];
  const how = s.about === "birthday" ? "birthday" : s.from ? `from ${s.from}'s email` : "from an email";
  return [...when, s.note && s.kind === "task" ? s.note : "", how].filter(Boolean).join(" · ");
}

/** What Promptly noticed: at most three things, each with one button. Off until
 *  you turn it on, which is offered here once. */
export function SuggestionStrip({ data, today }: { data: TodaySuggestions | null | undefined; today: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [gone, setGone] = useState<string[]>([]);
  const [choosing, setChoosing] = useState(false);
  if (!data) return null;
  const again = () => qc.invalidateQueries({ queryKey: ["today"] });

  const undo = async (s: Suggestion) => {
    try {
      await suggestionsApi.undo(s.id);
      setGone((g) => g.filter((id) => id !== s.id));
      await again();
    } catch (err) {
      toast.error(apiErrorMessage(err, "Couldn't undo that."));
    }
  };
  const act = async (s: Suggestion, what: "accept" | "dismiss") => {
    setBusy(s.id);
    try {
      const back = { label: "Undo", onClick: () => void undo(s) };
      if (what === "accept") {
        const { url, undo: can } = await suggestionsApi.accept(s.id);
        toast.success(s.kind === "event" ? `Added ${s.title} to your calendar.` : `Added to Tasks: ${s.title}`, {
          ...(can ? { action: back } : {}),
          secondary: { label: "Open", onClick: () => navigate(url) },
        });
      } else {
        await suggestionsApi.dismiss(s.id);
        toast.info("Put away.", { action: back });
      }
      setGone((g) => [...g, s.id]);
      await again();
    } catch (err) {
      toast.error(apiErrorMessage(err, what === "accept" ? "Couldn't add that." : "Couldn't put that away."));
    } finally {
      setBusy(null);
    }
  };

  const sheet = choosing && <SuggestionsSheet onClose={() => setChoosing(false)} />;
  if (!data.on)
    return (
      <section aria-label="Suggestions" className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-card border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
        <Sparkles className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
        <p className="min-w-0 flex-1 basis-56 text-sm text-[var(--text)]">
          Want Promptly to suggest things?
          <span className="block text-xs text-[var(--text-muted)]">A dinner or a bill in your email, a birthday coming up. One button each, and nothing is added until you press it.</span>
        </p>
        <span className="flex items-center gap-2">
          <button
            type="button"
            className="min-h-10 rounded-lg px-3 text-sm text-[var(--text-muted)] hover:text-[var(--text)] md:min-h-8"
            onClick={() => void suggestionsApi.notNow().then(again, (err) => toast.error(apiErrorMessage(err, "Couldn't save that.")))}
          >
            No thanks
          </button>
          <button type="button" className="min-h-10 rounded-lg bg-[var(--accent-strong)] px-3 text-sm font-medium text-white hover:opacity-90 md:min-h-8" onClick={() => setChoosing(true)}>
            Set it up
          </button>
        </span>
        {sheet}
      </section>
    );

  const shown = data.items.filter((s) => !s.said && !gone.includes(s.id));
  if (!shown.length) return sheet || null;
  return (
    <section aria-label="Suggestions" className="mb-4">
      <div className="mb-1.5 flex items-center gap-1.5 px-1">
        <h2 className="text-xs font-semibold text-[var(--text-muted)]">Suggestions</h2>
        <button type="button" aria-label="Suggestion settings" title="Suggestion settings" onClick={() => setChoosing(true)} className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)]">
          <Settings2 className="h-3.5 w-3.5" />
        </button>
        {data.more > 0 && <span className="ml-auto text-xs text-[var(--text-muted)]">{data.more} more after these</span>}
      </div>
      <ul className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,20rem),1fr))]">
        {shown.map((s) => {
          const Icon = s.about === "birthday" ? Cake : s.kind === "event" ? CalendarPlus : ListChecks;
          return (
            <li key={s.id} className="flex min-w-0 animate-in items-center gap-3 rounded-card border border-[var(--border)] bg-[var(--surface)] py-2.5 pl-3 pr-1.5 duration-300 fade-in slide-in-from-bottom-1">
              <Icon className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
              <Link to={s.url} className="min-w-0 flex-1" title={s.about === "birthday" ? "Open the contact" : "Open the email"}>
                <span className="line-clamp-2 text-sm font-medium text-[var(--text)]">{s.title}</span>
                <span className="block truncate text-xs text-[var(--text-muted)]">{because(s, today)}</span>
              </Link>
              <button
                type="button"
                disabled={busy === s.id}
                aria-label={`${s.kind === "event" ? "Add to calendar" : "Remind me"}: ${s.title}`}
                onClick={() => void act(s, "accept")}
                className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg bg-[color-mix(in_srgb,var(--accent)_15%,transparent)] px-3 text-xs font-medium text-[var(--accent-text)] transition hover:brightness-110 disabled:opacity-60 md:min-h-8"
              >
                {busy === s.id && <Loader2 className="h-3 w-3 animate-spin" />}
                {s.kind === "event" ? "Add" : "Remind me"}
              </button>
              <button type="button" disabled={busy === s.id} aria-label={`Not this one: ${s.title}`} title="Not this one" onClick={() => void act(s, "dismiss")} className="shrink-0 rounded p-2 text-[var(--text-muted)] hover:text-[var(--text)] md:p-1.5">
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          );
        })}
      </ul>
      {sheet}
    </section>
  );
}

/** On or off, and which model reads the email. */
export function SuggestionsSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const selected = useSelectedModel();
  const { data } = useQuery({ queryKey: ["suggestion-settings"], queryFn: suggestionsApi.settings });
  const [saving, setSaving] = useState(false);
  const on = Boolean(data?.model);
  const save = async (model: { provider_id: string; model_id: string } | null) => {
    setSaving(true);
    try {
      qc.setQueryData(["suggestion-settings"], await suggestionsApi.set(model));
      void qc.invalidateQueries({ queryKey: ["today"] });
      if (model && !on) toast.success("On. Promptly looks through your last two weeks of email now.");
      onClose();
    } catch (err) {
      toast.error(apiErrorMessage(err, "Couldn't change that."));
    } finally {
      setSaving(false);
    }
  };
  const same = on && selected?.model_id === data?.model?.model_id && selected?.provider_id === data?.model?.provider_id;
  return (
    <Sheet open onClose={onClose} title="Suggestions on Today" size="sm">
      <div className="space-y-4">
      <ul className="list-disc space-y-1.5 pl-6 pr-1 text-sm text-[var(--text)]">
        <li>Email in your inbox that names a day is read by the model you pick here. The rest of your mail isn't sent to it, and most newsletters are skipped.</li>
        <li>Birthdays come from your Contacts. No model is needed for those.</li>
        <li>Nothing is added until you press the button, and you can undo it.</li>
      </ul>
      {/* The list of models opens downwards, over the space above the buttons. */}
      <div className="flex min-h-[20rem] flex-col justify-between gap-4 px-1">
        <div className="flex items-start justify-between gap-3">
          <span className="min-w-0 text-sm text-[var(--text)]">
            Model
            <span className="mt-0.5 block text-xs text-[var(--text-muted)]">{on ? `Using ${data?.model?.model_id} now.` : "A small, cheap one is enough."}</span>
          </span>
          <div className="relative shrink-0">
            <ModelSelector />
          </div>
        </div>
        <div className="flex justify-end gap-2">
          {on ? (
            <button type="button" disabled={saving} onClick={() => void save(null)} className="min-h-10 rounded-lg border border-[var(--border)] px-3 text-sm text-[var(--text)] hover:bg-[var(--hover)] md:min-h-9">
              Turn off
            </button>
          ) : null}
          <button
            type="button"
            disabled={saving || !data || !selected || same}
            onClick={() => selected && void save({ provider_id: selected.provider_id, model_id: selected.model_id })}
            className="min-h-10 rounded-lg bg-[var(--accent-strong)] px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50 md:min-h-9"
          >
            {on ? "Use this model" : "Turn on"}
          </button>
        </div>
      </div>
      </div>
    </Sheet>
  );
}
