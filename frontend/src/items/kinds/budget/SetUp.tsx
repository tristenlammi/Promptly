import { ArrowLeft, FileText, Landmark, Plus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { IconButton } from "@/components/shared/IconButton";
import { Select, TextInput } from "@/components/shared/Field";
import { addDays, parseDay } from "@/items/ui";

import type { Now } from "./api";
import { EVERY, isBill, isQuestion } from "./Bills";
import type { H } from "./common";
import { BillIcon } from "./kinds";
import { currencySymbol, money, parseMoney } from "./logic";
import { sayDay } from "./Spending";
import type { Cadence, Pay, PayEvery } from "./types";
import { useCount, type BudgetTools } from "./useBudget";

export const PAID: Record<PayEvery, string> = { weekly: "Weekly", fortnightly: "Fortnightly", monthly: "Monthly", last_workday: "Last working day", irregular: "It varies" };
const USUAL: { name: string; cadence: Cadence; eg: string }[] = [
  { name: "Rent or mortgage", cadence: "monthly", eg: "2400" },
  { name: "Electricity", cadence: "quarterly", eg: "420" },
  { name: "Internet", cadence: "monthly", eg: "79" },
  { name: "Phone", cadence: "monthly", eg: "45" },
  { name: "Car insurance", cadence: "yearly", eg: "1100" },
];

export interface PayRow {
  id: string | null;
  name: string;
  amount: string;
  frequency: PayEvery;
  next: string | null;
}
const plain = (c: number) => (c ? (c % 100 ? (c / 100).toFixed(2) : String(c / 100)) : "");
export const payRow = (p?: Pay, today = ""): PayRow => ({ id: p?.id ?? null, name: p && p.name !== "Pay" ? p.name : "", amount: plain(p?.amount_cents ?? 0), frequency: p?.frequency ?? "fortnightly", next: p?.next && p.next >= today ? p.next : null });
export const payReady = (p: PayRow) => parseMoney(p.amount || "x") > 0 && (!!p.next || p.frequency === "irregular");
export const payOut = (p: PayRow, all: PayRow[]) => ({ ...(p.id ? { id: p.id } : {}), name: p.name.trim() || (all.length > 1 ? `Pay ${all.indexOf(p) + 1}` : "Pay"), amount: parseMoney(p.amount) / 100, frequency: p.frequency, next: p.next });

/** One pay: how much, how often, and the next day it comes. */
export function PayFields({ p, onChange, today, cur, named, start }: { p: PayRow; onChange: (p: PayRow) => void; today: string; cur: string; named: boolean; start?: boolean }) {
  const strip = useRef<HTMLDivElement>(null);
  // As far as the next one can be, and to the day it has now.
  const last = addDays(today, p.frequency === "weekly" ? 7 : p.frequency === "fortnightly" ? 15 : 31);
  const end = p.next && p.next > last ? p.next : last;
  const days = useMemo(() => Array.from({ length: 62 }, (_, i) => addDays(today, i)).filter((d) => d <= end), [today, end]);
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>("[aria-pressed=true]")?.scrollIntoView?.({ inline: "center", block: "nearest" });
  }, [p.frequency]);
  return (
    <div>
      {named && <TextInput aria-label="Whose pay" value={p.name} maxLength={60} placeholder="Whose pay?" className="mb-2" onChange={(e) => onChange({ ...p, name: e.target.value })} />}
      <label className="bu-bigfield">
        <span className="sr-only">What lands in the account</span>
        {currencySymbol(cur)}
        <input inputMode="decimal" autoFocus={start} placeholder="2400" value={p.amount} onChange={(e) => onChange({ ...p, amount: e.target.value })} />
      </label>
      <h3>How often?</h3>
      <div className="flex flex-wrap gap-2">
        {(Object.keys(PAID) as PayEvery[]).map((f) => (
          <Chip key={f} active={p.frequency === f} onClick={() => onChange({ ...p, frequency: f })}>
            {PAID[f]}
          </Chip>
        ))}
      </div>
      <h3>{p.frequency === "irregular" ? "When do you expect the next one?" : "When's the next one?"}</h3>
      <div className="bu-days" ref={strip} role="group" aria-label="Next payday">
        {days.map((d) => (
          <button key={d} type="button" aria-pressed={p.next === d} aria-label={parseDay(d).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })} onClick={() => onChange({ ...p, next: d })}>
            <small>{parseDay(d).toLocaleDateString([], { weekday: "short" })}</small>
            <b>{Number(d.slice(8))}</b>
          </button>
        ))}
      </div>
    </div>
  );
}

interface BillRow {
  key: string;
  name: string;
  amount: string;
  cadence: Cadence;
  due: string;
  eg: string;
  own?: boolean;
}

/** Three questions, then the number. */
export function SetUp({ item, now, tools, today, first, onDone, onStatement, onUp }: { item: H; now: Now | undefined; tools: BudgetTools; today: string; first: boolean; onDone: () => void; onStatement: () => void; onUp: () => void }) {
  const { data } = item;
  const cur = data.settings.currency || "AUD";
  const [step, setStep] = useState(0);
  const [pays, setPays] = useState<PayRow[]>(() => (data.pays.length ? data.pays.map((p) => payRow(p, today)) : [payRow()]));
  const [bills, setBills] = useState<BillRow[]>(() => {
    const own = data.subscriptions.filter((s) => s.source === "manual" && isBill(s));
    if (own.length) return own.map((s) => ({ key: s.id, name: s.name, amount: plain(s.amount_cents), cadence: s.cadence, due: s.next_due && s.next_due >= today ? s.next_due : "", eg: "", own: true }));
    return data.subscriptions.some(isBill) ? [] : USUAL.map((u) => ({ key: u.name, name: u.name, amount: "", cadence: u.cadence, due: "", eg: u.eg }));
  });
  const [answers, setAnswers] = useState<Record<string, boolean>>({});
  const [spent, setSpent] = useState("");
  const [aside, setAside] = useState("");
  const [busy, setBusy] = useState(false);
  // A statement or Up told what they're paid: it's filled in, to look over.
  const touched = useRef(false);
  useEffect(() => {
    if (!touched.current && data.pays.length) setPays(data.pays.map((p) => payRow(p, today)));
  }, [data.pays, today]);

  const found = useMemo(() => data.subscriptions.filter((s) => isQuestion(s) && !s.same_as).sort((a, b) => b.monthly_cents - a.monthly_cents), [data.subscriptions]);
  const sure = useMemo(() => data.subscriptions.filter((s) => s.source !== "manual" && isBill(s)), [data.subscriptions]);
  const cents = (s: string) => (s.trim() ? parseMoney(s) : 0);
  const filled = bills.filter((b) => b.name.trim() && cents(b.amount) > 0);
  const paysOk = pays.every(payReady) && pays.some((p) => p.next);

  const go = async (to = 2) => {
    setBusy(true);
    const r = await tools.act(
      "set_up",
      {
        pays: pays.map((p) => ({ ...payOut(p, pays), next: p.next ?? pays.find((x) => x.next)!.next })),
        bills: filled.map((b) => ({ name: b.name.trim(), amount: cents(b.amount) / 100, cadence: b.cadence, ...(b.due ? { next_due: b.due } : {}) })),
        spent_before: Math.max(0, cents(spent) || 0) / 100,
        put_aside: Math.max(0, cents(aside) || 0) / 100,
        yes: Object.keys(answers).filter((k) => answers[k]),
        no: Object.keys(answers).filter((k) => !answers[k]),
      },
      { said: null },
    );
    setBusy(false);
    if (r) setStep(to);
  };

  const patch = (key: string, b: Partial<BillRow>) => setBills((all) => all.map((x) => (x.key === key ? { ...x, ...b } : x)));
  const n = now?.number;
  return (
    <div className="bu-scroll !p-0">
      <div className="bu-setup">
        <div className="flex items-center gap-3">
          {step > 0 ? <IconButton label="Back" icon={ArrowLeft} className="-ml-2.5" onClick={() => setStep(step - 1)} /> : !first && <IconButton label="Close" icon={X} className="-ml-2.5" onClick={onDone} />}
          <div className="bu-steps flex-1" role="progressbar" aria-valuemin={1} aria-valuemax={3} aria-valuenow={step + 1} aria-label={`Question ${step + 1} of 3`}>
            {[0, 1, 2].map((i) => (
              <i key={i} data-on={i <= step || undefined} />
            ))}
          </div>
        </div>
        {step === 0 && (
          <div key="0" className="bu-pane flex flex-1 flex-col">
            <h2>How much do you get paid?</h2>
            <p className="bu-say mb-3">What lands in your account, after tax.</p>
            {pays.map((p, i) => (
              <div key={p.id ?? i} className={i ? "mt-6 border-t border-[var(--line)] pt-5" : undefined}>
                <PayFields
                  p={p}
                  today={today}
                  cur={cur}
                  named={pays.length > 1}
                  onChange={(x) => {
                    touched.current = true;
                    setPays(pays.map((y, j) => (j === i ? x : y)));
                  }}
                />
                {pays.length > 1 && (
                  <Button variant="ghost" size="sm" className="-ml-2.5" onClick={() => setPays(pays.filter((_, j) => j !== i))}>
                    Take this one off
                  </Button>
                )}
              </div>
            ))}
            {pays.length < 4 && (
              <Button
                variant="ghost"
                className="-ml-2.5 mt-1 self-start"
                leftIcon={<Plus className="h-4 w-4" />}
                onClick={() => {
                  touched.current = true;
                  setPays([...pays, payRow()]);
                }}
              >
                Another pay
              </Button>
            )}
            <div className="flex-1" />
            <Button variant="primary" size="lg" block className="mt-6" disabled={!paysOk} onClick={() => setStep(1)}>
              Next
            </Button>
            <p className="bu-say mt-4 text-center">Or let it fill itself in from</p>
            <div className="mt-1 flex justify-center gap-1">
              <Button variant="ghost" leftIcon={<FileText className="h-4 w-4" />} onClick={onStatement}>
                a bank statement
              </Button>
              <Button variant="ghost" leftIcon={<Landmark className="h-4 w-4" />} onClick={onUp}>
                Up Bank
              </Button>
            </div>
          </div>
        )}
        {step === 1 && (
          <div key="1" className="bu-pane flex flex-1 flex-col">
            <h2>What has to be paid?</h2>
            <p className="bu-say mb-2">A guess is fine. Leave out what you don't have. A bit goes aside from every pay, so a big one is never a surprise.</p>
            {found.slice(0, 12).map((s) => {
              return (
                <div key={s.id} className="bu-need">
                  <BillIcon name={s.name} cat={s.category_id ? tools.cats.get(s.category_id) : null} />
                  <span>
                    <span className="block truncate">{s.name}</span>
                    <span className="block text-[14px] font-normal text-[var(--text-muted)]">
                      {money(s.amount_cents, cur)} {EVERY[s.cadence]}
                    </span>
                  </span>
                  <Chip active={answers[s.id] === true} onClick={() => setAnswers({ ...answers, [s.id]: true })}>
                    A bill
                  </Chip>
                  <Chip active={answers[s.id] === false} onClick={() => setAnswers({ ...answers, [s.id]: false })}>
                    No
                  </Chip>
                </div>
              );
            })}
            {sure.map((s) => (
              <div key={s.id} className="bu-need">
                <span>{s.name}</span>
                <b className="font-medium">
                  {money(s.amount_cents, cur)} <span className="font-normal text-[var(--text-muted)]">{EVERY[s.cadence]}</span>
                </b>
              </div>
            ))}
            {bills.map((b) => {
              return (
                <div key={b.key} className="border-t border-[var(--line)] py-2">
                  <div className="flex min-h-[44px] items-center gap-3">
                    <BillIcon name={b.name || "bill"} className="h-5 w-5 shrink-0 text-[var(--text-muted)]" />
                    {b.own || USUAL.some((u) => u.name === b.key) ? (
                      <span className="min-w-0 flex-1 truncate text-[16px] font-medium">{b.name}</span>
                    ) : (
                      <TextInput aria-label="What is it?" placeholder="What is it?" className="min-w-0 flex-1" value={b.name} maxLength={120} autoFocus onChange={(e) => patch(b.key, { name: e.target.value })} />
                    )}
                    <TextInput aria-label={`${b.name || "Bill"}: how much`} inputMode="decimal" className="!w-28 text-right" placeholder={b.eg && `${currencySymbol(cur)}${b.eg}`} value={b.amount} onChange={(e) => patch(b.key, { amount: e.target.value })} />
                  </div>
                  {cents(b.amount) > 0 && (
                    <div className="motion-rise-in mt-1.5 flex items-center gap-2 pl-8">
                      <Select aria-label={`${b.name || "Bill"}: how often`} value={b.cadence} onChange={(e) => patch(b.key, { cadence: e.target.value as Cadence })}>
                        {(Object.keys(EVERY) as Cadence[]).map((c) => (
                          <option key={c} value={c}>
                            {EVERY[c]}
                          </option>
                        ))}
                      </Select>
                      <TextInput type="date" className="!w-[148px] shrink-0" aria-label={`${b.name || "Bill"}: next time it's due`} min={today} value={b.due} onChange={(e) => patch(b.key, { due: e.target.value })} />
                    </div>
                  )}
                </div>
              );
            })}
            <Button variant="ghost" className="-ml-2.5 mt-1 self-start" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setBills([...bills, { key: `n${Date.now()}`, name: "", amount: "", cadence: "monthly", due: "", eg: "" }])}>
              Another one
            </Button>
            <div className="flex-1" />
            <Button variant="primary" size="lg" block className="mt-6" loading={busy} onClick={() => void go()}>
              {filled.length || sure.length || Object.values(answers).some(Boolean) ? "See my number" : "Skip this for now"}
            </Button>
          </div>
        )}
        {step === 2 && (
          <div key="2" className="bu-pane flex flex-1 flex-col">
            <div className="my-auto py-6 text-center">
              <p className="bu-lab">{n?.over ? "Over by" : "Free to spend"}</p>
              <Grown n={n} cur={cur} />
              <p className="bu-sub">{n?.ok ? (n.over ? `Payday is ${n.payday_text}` : `until payday, ${n.payday_text}`) : (n?.say ?? "")}</p>
            </div>
            <div className="rounded-[18px] bg-[var(--well)] p-4 text-left">
              <p className="text-[15px] font-medium">Is that about right?</p>
              <p className="bu-say">If part of this pay is gone already, say how much.</p>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <label className="text-[14px] text-[var(--text-muted)]">
                  Spent since payday
                  <TextInput inputMode="decimal" className="mt-1" placeholder="0" value={spent} onChange={(e) => setSpent(e.target.value)} onBlur={() => void go()} />
                </label>
                <label className="text-[14px] text-[var(--text-muted)]">
                  Already aside for bills
                  <TextInput inputMode="decimal" className="mt-1" placeholder="0" value={aside} onChange={(e) => setAside(e.target.value)} onBlur={() => void go()} />
                </label>
              </div>
            </div>
            <Button variant="primary" size="lg" block className="mt-6" onClick={onDone}>
              Start
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function Grown({ n, cur }: { n: Now["number"] | undefined; cur: string }) {
  const [to, setTo] = useState(0);
  useEffect(() => {
    if (n?.ok) setTo(n.free_cents ?? 0);
  }, [n?.free_cents, n?.ok]);
  const at = useCount(to, 1100);
  return <p className="bu-num !mx-0 text-center">{n?.ok ? money(Math.floor(Math.abs(at) / 100) * 100, cur, { whole: true }) : "…"}</p>;
}

/** The pays, changed later. */
export function PaySheetBody({ rows, setRows, today, cur }: { rows: PayRow[]; setRows: (r: PayRow[]) => void; today: string; cur: string }) {
  return (
    <div className="bu-paysheet flex flex-col gap-6">
      {rows.map((p, i) => (
        <div key={p.id ?? `n${i}`} className={i ? "border-t border-[var(--line)] pt-5" : undefined}>
          <PayFields p={p} today={today} cur={cur} named={rows.length > 1} onChange={(x) => setRows(rows.map((y, j) => (j === i ? x : y)))} />
          {p.next && <p className="bu-say mt-1">Next: {sayDay(p.next, today)}</p>}
          {rows.length > 1 && (
            <Button variant="ghost" size="sm" className="-ml-2.5" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              Take this one off
            </Button>
          )}
        </div>
      ))}
      {rows.length < 4 && (
        <Button variant="ghost" className="-ml-2.5 self-start" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setRows([...rows, payRow()])}>
          Another pay
        </Button>
      )}
    </div>
  );
}
