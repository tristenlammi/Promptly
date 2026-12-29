import { Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { ActionCard } from "@/components/shared/ActionCard";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Field, Select, TextInput } from "@/components/shared/Field";
import { ToggleRow } from "@/components/shared/Toggle";

import type { Now } from "./api";
import type { H } from "./common";
import { BillIcon } from "./kinds";
import { currencySymbol, money, parseMoney } from "./logic";
import { sayDay } from "./Spending";
import type { Cadence, Subscription } from "./types";
import type { BudgetTools } from "./useBudget";

export const EVERY: Record<Cadence, string> = { weekly: "every week", fortnightly: "every fortnight", monthly: "every month", quarterly: "every 3 months", yearly: "once a year" };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const isBill = (s: Subscription) => s.user_status !== "ignored" && s.user_status !== "cancelled" && (s.source === "manual" || (s.user_status === "confirmed" && s.status !== "maybe_cancelled"));
/** Found, and not answered yet; or paid until now, and it stopped coming. */
export const isQuestion = (s: Subscription) => s.source !== "manual" && (s.user_status ? s.user_status === "confirmed" && s.status === "maybe_cancelled" : s.status !== "maybe_cancelled");

/** "Is this a bill?", with the answer that matters to the number. */
export function BillQuestion({ s, item, tools, today, rest }: { s: Subscription; item: H; tools: BudgetTools; today: string; rest: number }) {
  const cur = item.data.settings.currency;
  const [busy, setBusy] = useState<string | null>(null);
  const mine = s.same_as ? item.data.subscriptions.find((x) => x.id === s.same_as) : null;
  const stopped = s.user_status === "confirmed";
  const say = async (yes: boolean) => {
    setBusy(yes ? "yes" : "no");
    await tools.act("answer_bill", { id: s.id, yes });
    setBusy(null);
  };
  return (
    <ActionCard
      icon={<BillIcon name={s.name} cat={s.category_id ? tools.cats.get(s.category_id) : null} />}
      title={stopped ? `Are you still paying for ${s.name}?` : mine ? `Is ${s.name} your ${mine.name}?` : `Is ${s.name} a bill?`}
      detail={`${stopped ? `Nothing since ${s.last_date ? sayDay(s.last_date, today) : "a while"}. It was ` : ""}${s.variable ? "about " : ""}${money(s.amount_cents, cur)} ${EVERY[s.cadence]}${rest > 0 ? `. ${rest} more after this` : ""}`}
      actions={[
        { label: "Yes", main: true, busy: busy === "yes", disabled: !!busy, onClick: () => void say(true) },
        { label: "No", busy: busy === "no", disabled: !!busy, onClick: () => void say(false) },
      ]}
    />
  );
}

/** Every bill and subscription in one list, by the day it comes. */
export function Bills({ item, now, tools, today, onOpen, onAdd }: { item: H; now: Now | undefined; tools: BudgetTools; today: string; onOpen: (id: string) => void; onAdd: () => void }) {
  const cur = item.data.settings.currency;
  const next = now?.bills;
  const { mine, ask, gone } = useMemo(() => {
    const subs = item.data.subscriptions;
    const day = (s: Subscription) => next?.[s.id]?.day ?? "9999";
    const mine = subs.filter(isBill).sort((a, b) => day(a).localeCompare(day(b)) || a.name.localeCompare(b.name));
    const ask = subs.filter(isQuestion).sort((a, b) => b.monthly_cents - a.monthly_cents);
    const seen = new Set([...mine, ...ask].map((s) => s.id));
    return { mine, ask, gone: subs.filter((s) => !seen.has(s.id)) };
  }, [item.data.subscriptions, next]);
  const [old, setOld] = useState(false);
  const aside = -(now?.number.lines.find((l) => l.key === "bills")?.cents ?? 0);
  const found = item.data.transactions.some((t) => t.source !== "manual");
  const row = (s: Subscription, words: string) => (
    <button key={s.id} type="button" className="bu-row" onClick={() => onOpen(s.id)}>
      <span className="bu-pic">
        <BillIcon name={s.name} cat={s.category_id ? tools.cats.get(s.category_id) : null} />
      </span>
      <span className="bu-words">
        <b>{s.name}</b>
        <span>
          <span className="truncate">{words}</span>
        </span>
      </span>
      <span className="bu-amt">
        {s.variable ? "~" : ""}
        {money(s.amount_cents, cur)}
      </span>
    </button>
  );
  return (
    <div className="bu-pane flex flex-col gap-1">
      <p className="bu-say">
        {mine.length === 0
          ? "Add what has to be paid, and it's put aside before you see what's free."
          : aside > 0
            ? `${money(aside, cur)} of this pay is put aside for these, so a big bill is never a surprise.`
            : "Put aside from every pay, so a big bill is never a surprise."}
      </p>
      {ask.length > 0 && item.canEdit && (
        <div className="mt-3">
          <BillQuestion key={ask[0].id} s={ask[0]} item={item} tools={tools} today={today} rest={ask.length - 1} />
        </div>
      )}
      <div className="mt-2">
        {mine.map((s) =>
          row(
            s,
            [next?.[s.id] ? cap(next[s.id].when) : cap(EVERY[s.cadence]), next?.[s.id] && s.cadence !== "monthly" ? EVERY[s.cadence] : "", s.variable ? "the amount moves" : ""].filter(Boolean).join(" · "),
          ),
        )}
      </div>
      {item.canEdit && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button leftIcon={<Plus className="h-4 w-4" />} onClick={onAdd}>
            Add a bill
          </Button>
          {found && (
            <Button variant="ghost" onClick={() => void tools.act("detect_subscriptions", {}, { said: "Looked again" })}>
              Look for more
            </Button>
          )}
        </div>
      )}
      {gone.length > 0 && (
        <div className="mt-4">
          <Button variant="ghost" className="-ml-2.5" aria-expanded={old} onClick={() => setOld(!old)}>
            {old ? "Hide the ones that don't count" : `${gone.length} that ${gone.length === 1 ? "doesn't" : "don't"} count`}
          </Button>
          {old && gone.map((s) => row(s, s.user_status === "cancelled" ? "Stopped" : s.user_status === "ignored" ? "Not a bill" : "Hasn't come for a while"))}
        </div>
      )}
    </div>
  );
}

/** One bill: change it, or add one (``id`` "new"). */
export function BillSheet({ id, onClose, item, tools, today, next }: { id: string | null; onClose: () => void; item: H; tools: BudgetTools; today: string; next?: Now["bills"] }) {
  const data = item.data;
  const s = id && id !== "new" ? data.subscriptions.find((x) => x.id === id) : undefined;
  const day = (s && (next?.[s.id]?.day ?? s.next_due)) || "";
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [cadence, setCadence] = useState<Cadence>("monthly");
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!id) return;
    setName(s?.name ?? "");
    setAmount(s ? (s.amount_cents / 100).toFixed(2) : "");
    setCadence(s?.cadence ?? "monthly");
    setDue(day);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const cents = parseMoney(amount);
  const ok = !!name.trim() && cents > 0;
  const counts = !s || isBill(s);
  const paid = useMemo(() => (s ? data.transactions.filter((t) => s.transaction_ids.includes(t.id)).slice(0, 12) : []), [data.transactions, s]);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    const r = await fn();
    setBusy(false);
    if (r) onClose();
  };
  const save = () =>
    run(async () => {
      if (!s) return tools.act("add_subscription", { name: name.trim(), amount: cents / 100, cadence, kind: "bill", ...(due ? { next_due: due } : {}) }, { said: `${name.trim()} counts from now on` });
      const args: Record<string, unknown> = { id: s.id };
      if (name.trim() !== s.name) args.name = name.trim();
      if (cents !== s.amount_cents) args.amount = cents / 100;
      if (cadence !== s.cadence) args.cadence = cadence;
      if (due !== day) args.next_due = due;
      return Object.keys(args).length > 1 ? tools.act("update_bill", args) : true;
    });
  return (
    <Dialog
      open={!!id && (id === "new" || !!s)}
      onClose={onClose}
      title={s ? s.name : "A bill"}
      widthClass="max-w-[440px]"
      footer={
        item.canEdit && (
          <>
            {s && counts && (
              <Button variant="ghost" className="mr-auto" disabled={busy} onClick={() => void run(() => tools.act("mark_subscription", { id: s.id, status: "cancelled" }, { said: `${s.name} doesn't count any more`, undo: () => void tools.act("mark_subscription", { id: s.id, status: "confirmed" }, { said: null }) }))}>
                We've stopped this
              </Button>
            )}
            {s && !counts && (
              <Button className="mr-auto" disabled={busy} onClick={() => void run(() => tools.act("mark_subscription", { id: s.id, status: "confirmed" }, { said: `${s.name} counts again` }))}>
                Count it as a bill
              </Button>
            )}
            <Button variant="primary" loading={busy} disabled={!ok} onClick={() => void save()}>
              {s ? "Save" : "Add it"}
            </Button>
          </>
        )
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) void save();
        }}
      >
        {s?.price_change && s.price_change.to_cents !== s.price_change.from_cents && (
          <p className="bu-say">
            Went {s.price_change.to_cents > s.price_change.from_cents ? "up" : "down"} from {money(s.price_change.from_cents, data.settings.currency)} to {money(s.price_change.to_cents, data.settings.currency)}, {sayDay(s.price_change.on, today)}.
          </p>
        )}
        <Field label="What is it?">
          <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Electricity" maxLength={120} disabled={!item.canEdit} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={`How much (${currencySymbol(data.settings.currency)})`}>
            <TextInput inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="158" disabled={!item.canEdit} />
          </Field>
          <Field label="How often">
            <Select value={cadence} onChange={(e) => setCadence(e.target.value as Cadence)} disabled={!item.canEdit}>
              {(Object.keys(EVERY) as Cadence[]).map((c) => (
                <option key={c} value={c}>
                  {cap(EVERY[c])}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Next time it's due" hint={due ? undefined : "Without a day, a share of it is put aside from every pay."}>
          <TextInput type="date" value={due} onChange={(e) => setDue(e.target.value)} disabled={!item.canEdit} />
        </Field>
        {s && item.canEdit && (
          <div className="ui-list">
            <ToggleRow title="The amount moves" detail="Like power: what it usually is gets put aside" checked={s.variable} onChange={(v) => void tools.act("update_bill", { id: s.id, variable: v }, { said: null })} />
            <ToggleRow title="Remind me the day before" checked={s.remind} onChange={(v) => void tools.act("update_bill", { id: s.id, remind: v }, { said: null })} />
          </div>
        )}
        {paid.length > 0 && (
          <div>
            <h3 className="bu-day !pt-0">Paid before</h3>
            {paid.map((t) => (
              <p key={t.id} className="flex min-h-[36px] items-center justify-between text-[15px]">
                <span className="text-[var(--text-muted)]">{sayDay(t.date, today)}</span>
                <span>{money(-t.amount_cents, data.settings.currency)}</span>
              </p>
            ))}
          </div>
        )}
        {s && item.canEdit && (
          <Button variant="ghost" type="button" className="self-start -ml-2.5" disabled={busy} onClick={() => void run(() => tools.act("update_bill", { id: s.id, remove: true }, { said: `${s.name} is off the list` }))}>
            It was never a bill
          </Button>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
