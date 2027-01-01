import { BellPlus, ChartLine, Eye, FileText, Folder, MessageCircleQuestion, Settings2, Sparkles } from "lucide-react";
import { midName } from "./say";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { useAnswerActs } from "@/components/ask/acts";
import { useAskPage } from "@/components/ask/context";
import { IconButton } from "@/components/shared/IconButton";
import type { MenuItem } from "@/components/shared/Menu";
import { PageHeader } from "@/components/shared/PageHeader";
import type { ItemViewProps } from "@/items/types";
import { useWidth } from "@/items/ui";

import { doctorQuestion, subjectOf } from "./acts";
import { useAround } from "./api";
import { askHealth } from "./ask";
import { putRow, tell, useNow } from "./edit";
import { EditEntry, EntriesSheet } from "./Entries";
import { FollowSheet, Welcome } from "./Follow";
import { SymptomForm, VisitForm } from "./forms";
import { LogSheet } from "./LogSheet";
import { metricDef } from "./metrics";
import { Now, type Tools } from "./Now";
import "./page.css";
import { Records } from "./Records";
import { countryFor, lineFor } from "./lines";
import { paneOf, type Pane } from "./panes";
import type { HealthData, Reading } from "./types";
import { VisitReport } from "./VisitReport";
import { urgent } from "./how";

type Part = "now" | "records";

/**
 * Health: the last night, then today, with what to take and what's coming up;
 * and everything that's kept, in Records. What is open is in the address, also
 * for the older addresses in reminders and on the board (``?tab=meds``).
 */
export function HealthPage({ item, isPhone, ask, doc, shell }: ItemViewProps<HealthData>) {
  const { data } = item;
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const [measure, width] = useWidth();
  const wide = !isPhone && width >= 760;
  const own = !!doc.is_owner;
  const around = useAround(own);
  const scroll = useRef<HTMLDivElement>(null);

  // ``?tab=medicines``, ``visits``, ``records`` … and ``&id=`` for one thing in it.
  const asked = params.get("tab");
  const pane = paneOf(asked, data);
  const asks = params.get("look");
  const look = asks === "week" || (asks && metricDef(data, asks)) ? asks : null;
  const part: Part = pane !== null || asked === "records" ? "records" : "now";
  // On a phone each of these is a page over the one before, so going back closes it.
  const nav = useNavigate();
  const inside = !!(useLocation().state as { inside?: boolean } | null)?.inside;
  const show = (set: Record<string, string | null>) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        for (const k of ["tab", "id", "look"]) next.delete(k);
        for (const [k, v] of Object.entries(set)) if (v) next.set(k, v);
        return next;
      },
      isPhone ? { state: { inside: true } } : { replace: true },
    );
  const go = (tab: string | null, id?: string) => {
    const up = tab === null || (tab === "records" && pane !== null);
    if (!isPhone || !up) return show({ tab, id: id ?? null });
    if (inside) return nav(-1);
    setParams(tab ? { tab } : {}, { replace: true });
  };
  /** One thing with its history, or the week. */
  const open = (metric: string) => show({ look: metric });
  useEffect(() => {
    scroll.current?.scrollTo({ top: 0 });
  }, [part, isPhone && look]); // eslint-disable-line react-hooks/exhaustive-deps

  const [log, setLog] = useState<{ open: boolean; at: string | null; n: number }>({ open: false, at: null, n: 0 });
  const [entries, setEntries] = useState<string | null>(null);
  const [editing, setEditing] = useState<Reading | null>(null);
  const [symptom, setSymptom] = useState<string | null>(null);
  const [newVisit, setNewVisit] = useState<string | null>(null);
  const [following, setFollowing] = useState(false);
  const [report, setReport] = useState(false);

  const page = useMemo(() => askHealth(item.fileId, data, own ? undefined : doc.title), [item.fileId, data, own, doc.title]);
  useAskPage(page);

  // A real warning after something was written down: they have to see it.
  const warned = useMemo(() => urgent(data, now).join(), [data, now]);
  const before = useRef(warned);
  useEffect(() => {
    if (warned && warned !== before.current) {
      if (part !== "now") go(null);
      scroll.current?.scrollTo({ top: 0 });
    }
    before.current = warned;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warned]);

  const next = data.appointments.find((a) => !a.done && a.at.slice(0, 10) >= now.slice(0, 10));
  const openLog = (at?: string) => setLog((l) => ({ open: true, at: at ?? null, n: l.n + 1 }));
  const tools: Tools = {
    log: openLog,
    entries: setEntries,
    ask: (q) => ask(q),
    attach: () => ask("Read this report and write the results down.", { send: false }),
    go: (p, id) => go(p, id),
    follow: () => setFollowing(true),
    open,
    question: (text) => {
      if (!next) return setNewVisit(text);
      if (next.questions.includes(text)) return tell("It's already on your list");
      if (next.questions.length >= 40) return tell("That visit has 40 questions already");
      const id = next.id;
      item.update((d) => {
        const a = d.appointments.find((x) => x.id === id);
        if (a && !a.questions.includes(text)) a.questions.push(text);
      });
      tell(`On your list for ${next.who || "your visit"}`, () =>
        item.update((d) => {
          const a = d.appointments.find((x) => x.id === id);
          if (a) a.questions = a.questions.filter((q) => q !== text);
        }),
      );
    },
  };

  const fresh = item.canEdit && own && !data.settings.onboarded && !data.readings.length && !data.medications.length && !data.symptoms.length && !data.labs.length && !data.appointments.length && !Object.keys(data.watch ?? {}).length;

  // Under an answer about their own records: see it, keep it, be reminded.
  useAnswerActs((answer) => {
    const s = subjectOf(data, answer);
    if (!s) return [];
    const what = s.lab ? midName(s.name) : s.name.toLowerCase();
    const today = now.slice(0, 10);
    const q = item.canEdit ? doctorQuestion(data, s, today, lineFor(data, countryFor(data), today)) : null;
    const show = () => {
      if (s.lab) return go("results", s.lab.id);
      open(s.metric);
    };
    return [
      { label: `Show ${what}`, icon: ChartLine, run: show },
      ...(q ? [{ label: next?.who ? `Question for ${next.who}` : "Question for a doctor", icon: MessageCircleQuestion, run: () => tools.question(q) }] : []),
      { label: "Remind me", icon: BellPlus, run: () => ask(`Remind me about my ${what} on `, { send: false }) },
    ];
  });

  const menu: MenuItem[] = [item.canEdit && { label: "What you keep an eye on", icon: Eye, onSelect: () => setFollowing(true) }, { label: "A page for your doctor", icon: FileText, onSelect: () => setReport(true) }, { label: "Settings", icon: Settings2, onSelect: () => go("settings") }, ...(shell?.menu.length ? [{ type: "divider" } as MenuItem, ...shell.menu] : [])];

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title={part === "records" ? "Records" : isPhone && look ? (look === "week" ? "Your week" : metricDef(data, look)?.label) : own ? "Health" : doc.title}
        onBack={part === "records" ? () => (isPhone && pane !== null ? go("records") : go(null)) : isPhone && look ? () => go(null) : undefined}
        end={
          <>
            {part === "now" && !(isPhone && look) && <IconButton label="Records" icon={Folder} onClick={() => go("records")} />}
            {shell && <IconButton label="Ask about your health" icon={Sparkles} active={shell.asking} onClick={shell.toggleAsk} />}
          </>
        }
        more={menu}
        action={item.canEdit && !(fresh && part === "now") && !(isPhone && look) ? { label: "Log", onClick: () => openLog() } : undefined}
      />
      <div className="min-h-0 flex-1 overflow-y-auto" ref={scroll}>
        <div ref={measure}>
          <div className="he" data-wide={wide ? (width < 960 ? "s" : "") : undefined}>
            {width > 0 && fresh && part === "now" ? (
              <Welcome item={item} go={go} />
            ) : (
              width > 0 && (
                <div key={part} className="he-in" data-look={look ?? undefined}>
                  {part === "now" ? <Now item={item} own={own} now={now} wide={wide} around={around} tools={tools} look={look} /> : <Records item={item} now={now} wide={wide} own={own} pane={pane as Pane | null} id={params.get("id")} around={around} go={go} tools={tools} onEditEntry={setEditing} onReport={() => setReport(true)} />}
                </div>
              )
            )}
          </div>
        </div>
      </div>

      <LogSheet
        key={log.n}
        open={log.open}
        start={log.at}
        onClose={() => setLog((l) => ({ ...l, open: false }))}
        item={item}
        macros={!!around?.macros}
        onAsk={(text) => {
          setLog((l) => ({ ...l, open: false }));
          ask(`Write this down in Health: ${text.trim()}`);
        }}
        onMore={(name) => {
          setLog((l) => ({ ...l, open: false }));
          setSymptom(name);
        }}
        onPeriod={() => {
          setLog((l) => ({ ...l, open: false }));
          go("cycle");
        }}
      />
      <EntriesSheet item={item} metric={entries} onClose={() => setEntries(null)} onEdit={setEditing} onLog={openLog} />
      <EditEntry item={item} reading={editing} onClose={() => setEditing(null)} />
      <SymptomForm item={item} open={symptom !== null} start={symptom ?? ""} onClose={() => setSymptom(null)} />
      <VisitForm
        item={item}
        open={newVisit !== null}
        questions={newVisit ? [newVisit] : []}
        onClose={() => setNewVisit(null)}
        onSave={(a) => {
          putRow(item, "appointments", a);
          tell(`Your question is on the list for ${a.who || a.title}`);
        }}
      />
      <FollowSheet item={item} today={now.slice(0, 10)} open={following} onClose={() => setFollowing(false)} macros={!!around?.macros} />
      <VisitReport item={item} open={report} onClose={() => setReport(false)} />
    </div>
  );
}
