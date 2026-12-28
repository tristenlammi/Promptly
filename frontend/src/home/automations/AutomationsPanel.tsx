import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Monitor, Play, Plus } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";

import type { Home } from "@/api/home";
import { homeAutomationsApi, type HomeAutomation } from "@/api/homeAutomations";
import { Skeleton } from "@/components/shared/Skeleton";
import { useIsMobile } from "@/hooks/useIsMobile";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { useDo } from "../act";
import { Row, Toggle } from "../controls/parts";
import { AutomationRow, missingWords } from "./AutomationRow";
import { ByVoice } from "./ByVoice";
import { Phrases } from "./Phrases";
import { goneFrom, stepWords } from "./steps";
import { AUTOMATIONS_KEY, useAutomations } from "./useAutomations";

/**
 * Every automation of the home, in a sheet: run it, switch it off, open it.
 * On a computer a row opens the flow editor. On a phone it opens the short
 * version: what you say, what it does in words, and Run; what it does is
 * changed on a bigger screen.
 */
export function AutomationsPanel({ home, one, onOne }: { home: Home; /** The one that's open (on a phone). */ one: string | null; onOne: (a: { id: string; name: string } | null) => void }) {
  const it = useAutomations(home);
  const phone = useIsMobile();
  const navigate = useNavigate();
  const [making, setMaking] = useState(false);
  const picked = one ? it.list.find((a) => a.id === one) : undefined;
  if (!it.ready) return <Skeleton className="h-40 rounded-2xl" />;
  if (picked) return <Brief home={home} a={picked} onRun={(el) => it.run(picked, el)} />;
  const edit = (a: HomeAutomation) => (phone ? onOne(a) : navigate(`/home/automations/${home.id}/${a.id}`));
  return (
    <>
      {it.list.length === 0 && <p className="text-[15px]">Make your home do several things at once: when you say a phrase like “movie time”, at a time of day, or when a device changes.</p>}
      {it.list.length > 0 && (
        <ul className="hm-list" aria-label="Automations">
          {it.list.map((a) => (
            <li key={a.id}>
              <AutomationRow a={a} busy={it.busy === a.id} onRun={(el) => it.run(a, el)} onOpen={() => edit(a)}>
                {a.can_edit && a.steps > 0 && <Toggle on={a.enabled} label={`${a.name} is switched ${a.enabled ? "on" : "off"}`} disabled={it.turning} onFlip={() => it.turn(a)} />}
              </AutomationRow>
            </li>
          ))}
        </ul>
      )}
      {it.canEdit && phone && <p className="hm-muted flex items-center gap-2.5 text-[13px]"><Monitor className="h-4 w-4 shrink-0" aria-hidden />New ones are made on a computer. Here you can run them and change what you say.</p>}
      {it.canEdit && !phone && (making ? <Make home={home} onCancel={() => setMaking(false)} /> : <button type="button" className="hm-btn wide" onClick={() => setMaking(true)}><Plus className="h-[18px] w-[18px]" aria-hidden />New automation</button>)}
    </>
  );
}

/** A name, and what you say for it (the name itself, until you type something else). */
function Make({ home, onCancel }: { home: Home; onCancel: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [say, setSay] = useState<string | null>(null);
  const phrase = say ?? name;
  const make = useMutation({
    mutationFn: async () => {
      const made = await homeAutomationsApi.create(home.id, name.trim());
      if (phrase.trim()) {
        // Its phrase may be another automation's already: then it's made without one, and that's said.
        await homeAutomationsApi.save(home.id, made.id, { phrases: [phrase.trim().replace(/\s+/g, " ")] }).catch((e) => toast.error(apiErrorMessage(e, "It was made without its phrase.")));
      }
      return made;
    },
    onSuccess: (made) => {
      void qc.invalidateQueries({ queryKey: AUTOMATIONS_KEY(home.id) });
      navigate(`/home/automations/${home.id}/${made.id}`);
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't make it. Try again.")),
  });
  return (
    <form
      className="flex flex-col gap-3 rounded-[20px] border border-[var(--highlight)] p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim() && !make.isPending) make.mutate();
      }}
    >
      <label className="block text-[13px] font-medium"><span className="mb-1.5 block">Name</span>
        <input id="new-automation-name" autoFocus className="hm-field" value={name} maxLength={80} placeholder="Movie time" autoComplete="off" onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="block text-[13px] font-medium"><span className="mb-1.5 block">What you'll say to run it</span>
        <input className="hm-field" value={phrase} maxLength={80} placeholder="Movie time" autoComplete="off" onChange={(e) => setSay(e.target.value)} />
      </label>
      <div className="flex gap-2">
        <button type="button" className="hm-btn hm-grow" onClick={onCancel}>Cancel</button>
        <button type="submit" className="hm-btn go hm-grow" disabled={!name.trim() || make.isPending}>{make.isPending ? "Making it…" : "Make it"}</button>
      </div>
    </form>
  );
}

function Brief({ home, a, onRun }: { home: Home; a: HomeAutomation; onRun: (el: Element) => void }) {
  const qc = useQueryClient();
  const { careful } = useDo();
  const key = ["home", "automation", home.id, a.id];
  const { data } = useQuery({ queryKey: key, queryFn: () => homeAutomationsApi.get(home.id, a.id) });
  const saved = (now: HomeAutomation) => {
    qc.setQueryData(key, now);
    void qc.invalidateQueries({ queryKey: AUTOMATIONS_KEY(home.id) });
  };
  const save = useMutation({
    mutationFn: (phrases: string[]) => homeAutomationsApi.save(home.id, a.id, { phrases }),
    onSuccess: saved,
    onError: (e, phrases) => {
      // It opens something: any change to it takes the PIN again.
      if ((e as { response?: { status?: number } }).response?.status === 428) {
        careful({ title: a.name, say: "It unlocks or opens something.", verb: "Save", hold: "", sure: true, run: async (pin) => saved(await homeAutomationsApi.save(home.id, a.id, { phrases, pin })) });
      } else toast.error(apiErrorMessage(e, "Couldn't change that."));
    },
  });
  const steps = (data?.graph?.nodes ?? []).map((n) => ({ id: n.id, ...stepWords(n, home), gone: goneFrom(n, home) }));
  const now = data ?? a;
  const missing = missingWords(now);
  return (
    <>
      {missing && <p role="status" className="hm-wrong">{missing}, so it doesn't run. {a.can_edit ? "Pick what to use instead on a computer, or delete it there." : "Whoever looks after this home can change it."}</p>}
      <button type="button" className="hm-btn go wide" disabled={a.steps === 0 || missing !== ""} onClick={(e) => onRun(e.currentTarget)}><Play className="h-[18px] w-[18px]" aria-hidden />Run it now</button>
      <div><h3>What you say</h3><Phrases value={now.phrases} canEdit={a.can_edit} busy={save.isPending} silent={now.opens && !now.voice} onChange={(p) => save.mutate(p)} /></div>
      {now.can_edit && <ByVoice home={home} a={now} onSaved={saved} />}
      {steps.length > 0 && (
        <div>
          <h3>What it does</h3>
          <ol className="hm-list">{steps.map((s) => <li key={s.id}><Row name={s.line} note={s.gone ? "Not in this home any more" : s.title} /></li>)}</ol>
          {a.can_edit && <p className="hm-muted mt-2 flex items-center gap-2 text-[13px]"><ChevronRight className="h-4 w-4 shrink-0" aria-hidden />Change what it does on a computer.</p>}
        </div>
      )}
    </>
  );
}
