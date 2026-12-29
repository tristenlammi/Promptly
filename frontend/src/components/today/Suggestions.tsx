import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Settings2, Sparkles } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { suggestionsApi, type Suggestion, type TodayData, type TodaySuggestions } from "@/api/today";
import { ModelSelector } from "@/components/chat/ModelSelector";
import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";
import { Mark } from "@/components/shared/Mark";
import { Tile } from "@/components/shared/Tile";
import { Sheet } from "@/items/ui";
import { useSelectedModel } from "@/store/modelStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { listRows } from "./layout";
import type { BoardTile, Room } from "./Board";
import { dayName, hhmm, Lines } from "./parts";

/** "Friday, 7:00 pm, from Kate's email": when it is, and how Promptly knows. */
export function because(s: Suggestion, today: string): string {
  const nights = s.kind === "event" ? Math.round((Date.parse(s.end) - Date.parse(s.day)) / 86_400_000) : 0;
  const when = [s.kind === "task" ? `Due ${dayName(s.day, today).replace(/^To/, "to")}` : dayName(s.day, today), s.time ? hhmm(s.time) : "", nights > 0 ? `${nights} night${nights === 1 ? "" : "s"}` : ""];
  const how = s.about === "birthday" ? "birthday" : s.from ? `from ${s.from}'s email` : "from an email";
  return [...when, s.note && s.kind === "task" ? s.note : "", how].filter(Boolean).join(", ");
}

/** What Promptly noticed: at most three things, each with one button. Off until
 *  you turn it on, which is offered here once. */
export function suggestionsTile(data: TodayData): Omit<BoardTile, "key" | "label"> | undefined {
  const s = data.suggestions;
  if (!s) return undefined;
  const items = s.items.filter((x) => !x.said);
  if (s.on && !items.length) return undefined;
  return { w: 1, h: s.on ? listRows(items.length, 84) : 2, full: true, body: (room) => <SuggestionsTile data={s} today={data.date} room={room} /> };
}

function SuggestionsTile({ data, today, room }: { data: TodaySuggestions; today: string; room: Room }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [gone, setGone] = useState<string[]>([]);
  const [choosing, setChoosing] = useState(false);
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

  const mark = <Mark icon={Sparkles} colour="#C2613E" size={22} />;
  const sheet = choosing && <SuggestionsSheet onClose={() => setChoosing(false)} />;
  if (!data.on)
    return (
      <Tile
        mark={mark}
        title="Suggestions"
        actions={
          <>
            <Button size="sm" onClick={() => setChoosing(true)}>
              Set it up
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void suggestionsApi.notNow().then(again, (err) => toast.error(apiErrorMessage(err, "Couldn't save that.")))}>
              No thanks
            </Button>
          </>
        }
      >
        <p className="text-sm">Want Promptly to notice a dinner or a bill in your email?</p>
        {sheet}
      </Tile>
    );

  const shown = data.items.filter((s) => !s.said && !gone.includes(s.id));
  return (
    <Tile mark={mark} title="Suggestions" aside={<IconButton label="Suggestion settings" icon={Settings2} onClick={() => setChoosing(true)} className="!-my-2 !-mr-2" />} foot={data.more > 0 ? `${data.more} more after these` : undefined}>
      <Lines two={room.w > 1}>
        {shown.map((s) => (
          <div key={s.id} className="motion-rise-in py-1">
            <Link to={s.url} title={s.about === "birthday" ? "Open the contact" : "Open the email"} className="block">
              <span className="line-clamp-2 text-sm font-medium">{s.title}</span>
              <span className="tl-second">{because(s, today)}</span>
            </Link>
            <span className="mt-1 flex items-center gap-1">
              <Button size="sm" loading={busy === s.id} aria-label={`${s.kind === "event" ? "Add to calendar" : "Remind me"}: ${s.title}`} onClick={() => void act(s, "accept")}>
                {s.kind === "event" ? "Add" : "Remind me"}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy === s.id} aria-label={`Not this one: ${s.title}`} onClick={() => void act(s, "dismiss")}>
                No thanks
              </Button>
            </span>
          </div>
        ))}
      </Lines>
      {sheet}
    </Tile>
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
      <div className="flex flex-col gap-4 px-1">
        <div className="flex items-start justify-between gap-3">
          <span className="min-w-0 text-sm text-[var(--text)]">
            Model
            <span className="mt-0.5 block text-xs text-[var(--text-muted)]">{on ? `Using ${data?.model?.model_id} now.` : "A small, cheap one is enough."}</span>
          </span>
          <div className="relative shrink-0">
            <ModelSelector floating />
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
