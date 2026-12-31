import { ChevronDown, Stethoscope } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { Dialog } from "@/components/shared/Dialog";
import { TextInput } from "@/components/shared/Field";
import { uid } from "@/items/ui/format";

import { insertReading, tell, type Item } from "./edit";
import { Entry } from "./Entry";
import { Grow } from "./Grow";
import { isAsNeededOn, isCurrent } from "./meds";
import { takeOne } from "./Medicines";
import { allMetrics, metricDef } from "./metrics";
import { COMMON_FEELINGS, HOW_BAD, understand } from "./parse";
import { ago, valueOf } from "./say";
import type { Symptom } from "./types";
import { rowsOf } from "./watch";
import { nowISO, todayISO } from "./zone";

const FIRST = ["weight", "bp", "sleep", "mood"];
const FEEL = "feel";

/** The last thing of the kind, for the end of its line. */
function lastOf(item: Item, id: string): string {
  const def = metricDef(item.data, id);
  const rows = rowsOf(item.data, id);
  const r = rows[rows.length - 1];
  if (!def || !r) return "";
  const when = ago(r.at.slice(0, 10), todayISO());
  return `${valueOf(item.data, def, r)}, ${when.toLowerCase()}`;
}

/**
 * Two taps to write something down. What they follow comes first and opens in
 * place; typing "75.4, slept 11 to 6:30" does the same by rules, and shows
 * what it understood before anything is saved.
 */
export function LogSheet({ open, start, onClose, item, macros, onAsk, onMore, onPeriod }: { open: boolean; start: string | null; onClose: () => void; item: Item; macros: boolean; onAsk: (text: string) => void; onMore: (name: string) => void; onPeriod: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Log" widthClass="max-w-[460px]">
      <Inside key={start ?? ""} {...{ start, onClose, item, macros, onAsk, onMore, onPeriod }} />
    </Dialog>
  );
}

function Inside({ start, onClose, item, macros, onAsk, onMore, onPeriod }: Omit<Parameters<typeof LogSheet>[0], "open">) {
  const { data } = item;
  const [text, setText] = useState("");
  const [at, setAt] = useState<string | null>(start);
  const [others, setOthers] = useState(false);
  const [extra, setExtra] = useState<string | null>(start && start !== FEEL ? start : null);
  const canLog = (id: string) => !!metricDef(data, id) && !["exercise", "heart"].includes(id) && !(id === "water" && macros);

  const rows = useMemo(() => {
    const own = data.settings.today_tiles.filter(canLog).slice(0, 5);
    const list = own.length ? own : FIRST;
    return extra && !list.includes(extra) ? [extra, ...list] : list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.settings.today_tiles, extra, macros]);
  const rest = allMetrics(data).filter((m) => canLog(m.id) && !rows.includes(m.id));
  const asNeeded = data.medications.filter((m) => isCurrent(m) && isAsNeededOn(m, todayISO()));

  const got = useMemo(() => understand(text, data, nowISO(), { waterElsewhere: macros }), [text, data, macros]);
  // "headache" says nothing of how bad: that's asked, not guessed.
  const unsure = got.found.find((f) => f.symptom && f.symptom.severity === null);
  const typed = !!text.trim();

  const saveTyped = () => {
    const now = nowISO();
    const all = understand(text, data, now, { waterElsewhere: macros });
    if (!all.found.length || all.rest.length || all.wrong.length || all.found.some((f) => f.symptom && f.symptom.severity === null)) return;
    const readings = all.found.filter((f) => f.reading).map((f) => ({ ...(f.reading as NonNullable<typeof f.reading>), id: uid("r") }));
    const symptoms = all.found.filter((f) => f.symptom).map((f) => ({ id: uid("s"), at: (f.symptom as { at: string }).at, name: (f.symptom as { name: string }).name, severity: f.symptom?.severity ?? 5, tags: [], note: "" }));
    item.update((d) => {
      for (const r of readings) insertReading(d, r);
      for (const x of symptoms) if (!d.symptoms.some((y) => y.id === x.id)) d.symptoms.push(x);
      if (symptoms.length) d.symptoms.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    });
    onClose();
    tell(`Saved: ${all.found.map((f) => f.said + (f.day ? `, ${ago(f.day, todayISO()).toLowerCase()}` : "")).join(". ")}`, () =>
      item.update((d) => {
        d.readings = d.readings.filter((x) => !readings.some((r) => r.id === x.id));
        d.symptoms = d.symptoms.filter((x) => !symptoms.some((r) => r.id === x.id));
      }),
    );
  };

  const feel = (name: string, severity: number) => {
    const row: Symptom = { id: uid("s"), at: nowISO(), name, severity, tags: [], note: "" };
    item.update((d) => {
      if (d.symptoms.some((x) => x.id === row.id)) return;
      d.symptoms.push({ ...row });
      d.symptoms.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    });
    onClose();
    tell(`${name}, ${HOW_BAD.find((h) => h.severity === severity)?.words.toLowerCase()}`, () => item.update((d) => void (d.symptoms = d.symptoms.filter((x) => x.id !== row.id))));
  };

  const took = async (id: string) => {
    const m = data.medications.find((x) => x.id === id);
    if (m && (await takeOne(item, m, nowISO()))) onClose();
  };

  const line = (id: string) => {
    const def = metricDef(data, id);
    if (!def) return null;
    const on = at === id && !typed;
    return (
      <div key={id} className="he-line">
        <button type="button" aria-expanded={on} onClick={() => setAt(on ? null : id)}>
          <def.icon aria-hidden />
          <span>{def.label}</span>
          <em>{lastOf(item, id)}</em>
        </button>
        <Grow open={on}>
          <div className="px-0.5 pb-4 pt-1">
            <Entry item={item} metric={id} onDone={onClose} />
          </div>
        </Grow>
      </div>
    );
  };

  return (
    <div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (got.found.length && !unsure && !got.rest.length && !got.wrong.length) saveTyped();
          else if (typed && !got.found.length && got.rest.length) onAsk(text);
        }}
      >
        <TextInput value={text} onChange={(e) => setText(e.target.value)} aria-label="Type what to log" placeholder="Type 75.4, 128/82, slept 11 to 6:30" autoComplete="off" enterKeyHint="done" className="!h-12" />
        <Grow open={typed}>
          <div className="flex flex-col gap-2 pb-1 pt-3" aria-live="polite">
            {got.found.length > 0 && (
              <ul className="flex flex-col">
                {got.found.map((f, i) => (
                  <li key={i} className="flex min-h-9 items-center gap-2 text-[17px] font-semibold tabular-nums text-[var(--text)]">
                    {f.said}
                    {f.day && <span className="text-sm font-normal text-[var(--text-muted)]">{ago(f.day, todayISO())}</span>}
                  </li>
                ))}
              </ul>
            )}
            {unsure?.symptom && <HowBad onPick={(sev) => setText(howBadOf(text, unsure.symptom?.name ?? "", sev))} />}
            {got.wrong.map((w) => (
              <p key={w} className="text-sm text-[var(--danger-ink)]">
                {w}
              </p>
            ))}
            {got.rest.length > 0 && <p className="text-sm text-[var(--text-muted)]">{got.found.length ? `Not understood: ${got.rest.join(", ")}` : "That isn't something I know by heart. Ask can read it."}</p>}
            {got.found.length > 0 && !got.rest.length && !got.wrong.length && !unsure ? (
              <Button type="submit" variant="primary" block>
                Save
              </Button>
            ) : (
              got.rest.length > 0 && (
                <Button block onClick={() => onAsk(text)}>
                  Give it to Ask
                </Button>
              )
            )}
          </div>
        </Grow>
      </form>

      <Grow open={!typed}>
        <div className="pt-2">
          {rows.map(line)}
          <div className="he-line">
            <button type="button" aria-expanded={at === FEEL} onClick={() => setAt(at === FEEL ? null : FEEL)}>
              <Stethoscope aria-hidden />
              <span>How I feel</span>
              <em>Headache, pain</em>
            </button>
            <Grow open={at === FEEL}>
              <Feel item={item} onPick={feel} onMore={onMore} />
            </Grow>
          </div>
          <button type="button" className="he-more" aria-expanded={others} onClick={() => setOthers(!others)}>
            Something else
            <ChevronDown aria-hidden data-up={others || undefined} />
          </button>
          <Grow open={others}>
            <div className="flex flex-wrap gap-2 pb-2 pt-1">
              {asNeeded.map((m) => (
                <Chip key={m.id} onClick={() => void took(m.id)}>
                  Took {m.name}
                </Chip>
              ))}
              {rest.map((m) => (
                <Chip
                  key={m.id}
                  onClick={() => {
                    setExtra(m.id);
                    setAt(m.id);
                    setOthers(false);
                  }}
                >
                  {m.label}
                </Chip>
              ))}
              {data.settings.cycle_tracking && <Chip onClick={onPeriod}>Period</Chip>}
            </div>
          </Grow>
        </div>
      </Grow>
    </div>
  );
}

/** "headache, 75.4" and a 6: "headache 6/10, 75.4". */
function howBadOf(text: string, name: string, severity: number): string {
  const i = text.toLowerCase().indexOf(name.toLowerCase());
  const end = i < 0 ? text.trimEnd().length : i + name.length;
  return `${text.slice(0, end)} ${severity}/10${text.slice(end)}`;
}

function HowBad({ onPick }: { onPick: (severity: number) => void }) {
  return (
    <div role="group" aria-label="How bad?">
      <p className="mb-2 text-sm text-[var(--text-muted)]">How bad?</p>
      <div className="flex flex-wrap gap-2">
        {HOW_BAD.map((h) => (
          <Chip key={h.words} onClick={() => onPick(h.severity)}>
            {h.words}
          </Chip>
        ))}
      </div>
    </div>
  );
}

function Feel({ item, onPick, onMore }: { item: Item; onPick: (name: string, severity: number) => void; onMore: (name: string) => void }) {
  const [name, setName] = useState("");
  const [other, setOther] = useState(false);
  // What they had before first, the newest of them in front.
  const names = useMemo(() => {
    const out: string[] = [];
    const add = (n: string) => !out.some((x) => x.toLowerCase() === n.toLowerCase()) && out.push(n);
    for (let i = item.data.symptoms.length - 1; i >= 0 && out.length < 6; i--) add(item.data.symptoms[i].name);
    for (const n of COMMON_FEELINGS) if (out.length < 7) add(n);
    return out;
  }, [item.data.symptoms]);
  return (
    <div className="pb-4 pt-1">
      <div className="flex flex-wrap gap-2">
        {names.map((n) => (
          <Chip key={n} active={!other && name === n} onClick={() => (setOther(false), setName(name === n && !other ? "" : n))}>
            {n}
          </Chip>
        ))}
        <Chip active={other} onClick={() => (setOther(!other), setName(""))}>
          Something else
        </Chip>
      </div>
      {other && <TextInput autoFocus className="mt-3" aria-label="What is it?" placeholder="What is it?" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />}
      <Grow open={!!name.trim()}>
        <div className="pt-4">
          <HowBad onPick={(sev) => onPick(name.trim(), sev)} />
          <button type="button" className="he-quiet !mx-0 !px-0" onClick={() => onMore(name.trim())}>
            Write more about it
          </button>
        </div>
      </Grow>
    </div>
  );
}
