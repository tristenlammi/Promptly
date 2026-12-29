import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Select } from "@/components/shared/Field";
import { promptText } from "@/components/shared/PromptDialog";
import { addDays, parseDay, todayISO } from "@/items/ui";

import { budgetApi, type BudgetPerson, type Now, type WhereItWent } from "./api";
import type { H } from "./common";
import { KindIcon } from "./kinds";
import { budgetTable, currentMonth, money, monthLabel, parseMoney, txnLines } from "./logic";
import { Row, sayDay, whoseIs } from "./Spending";
import type { Txn } from "./types";
import type { BudgetTools } from "./useBudget";

const dayMonth = (d: string) => parseDay(d).toLocaleDateString([], { day: "numeric", month: "long" });

/** Earlier pays, then months, then years: [from, up to, name]. */
function times(item: H, now: Now | undefined, today: string): { key: string; from: string; to: string; name: string }[] {
  const out: { key: string; from: string; to: string; name: string }[] = [];
  const starts = [...new Set(now?.number.starts ?? [])].sort();
  const cur = now?.number.start;
  const list = cur ? [...starts.filter((s) => s < cur), cur] : starts;
  for (let i = list.length - 2; i >= 0 && out.length < 6; i--) out.push({ key: `p${list[i]}`, from: list[i], to: list[i + 1], name: `${dayMonth(list[i])} to ${dayMonth(addDays(list[i + 1], -1))}` });
  const first = item.data.transactions[item.data.transactions.length - 1]?.date ?? today;
  const d = parseDay(today);
  for (let i = 0; i < 12; i++) {
    const a = new Date(d.getFullYear(), d.getMonth() - i, 1);
    const from = todayISO(a);
    const to = todayISO(new Date(a.getFullYear(), a.getMonth() + 1, 1));
    if (to <= first) break;
    out.push({ key: `m${from}`, from, to, name: a.toLocaleDateString([], { month: "long", year: a.getFullYear() === d.getFullYear() ? undefined : "numeric" }) });
  }
  for (let y = d.getFullYear(); y >= Number(first.slice(0, 4)) && y > d.getFullYear() - 8; y--) out.push({ key: `y${y}`, from: `${y}-01-01`, to: `${y + 1}-01-01`, name: `All of ${y}` });
  return out;
}

/** What it went on: a bar per kind that unfolds to the purchases. */
export function Went({ item, now, tools, today, people, onOpen }: { item: H; now: Now | undefined; tools: BudgetTools; today: string; people: BudgetPerson[]; onOpen: (t: Txn) => void }) {
  const cur = item.data.settings.currency;
  const list = useMemo(() => times(item, now, today), [item, now, today]);
  const [key, setKey] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const noPay = !now?.where;
  const pick = list.find((x) => x.key === key) ?? (noPay ? list.find((x) => x.key.startsWith("m")) : undefined);
  const { data: earlier } = useQuery({
    queryKey: ["budget", item.fileId, "where", pick?.from, pick?.to, item.revision],
    queryFn: () => budgetApi.where(item.fileId, pick!.from, pick!.to),
    enabled: !!pick,
    placeholderData: (was) => was,
  });
  const w: WhereItWent | null | undefined = pick ? earlier : now?.where;
  const most = Math.max(1, ...(w?.kinds ?? []).map((k) => k.cents));
  const month = currentMonth(item.data, today);
  const table = useMemo(() => (item.data.categories.some((c) => c.budget_cents) ? budgetTable(item.data, month) : null), [item.data, month]);

  const limit = async (id: string, name: string, now_: number) => {
    const v = await promptText({ title: `A limit for ${name}`, message: "What you'd like to stay under in a month. Leave it empty for no limit.", label: "A month", initialValue: now_ ? (now_ / 100).toFixed(0) : "", allowEmpty: true, confirmLabel: "Set it", validate: (x) => (x && !(parseMoney(x) >= 0) ? "That isn't an amount" : null) });
    if (v === null) return;
    const cents = v ? parseMoney(v) : 0;
    await tools.act("set_budget", { items: [{ category_id: id, amount: cents / 100 }] }, { said: cents ? `${name}: ${money(cents, cur, { whole: true })} a month` : `No limit for ${name}` });
  };

  const rowsOf = (id: string | null) => {
    if (!w) return [];
    const bills = new Set(w.bill_ids);
    return item.data.transactions.filter((t) => t.date >= w.start && t.date < w.end && !t.transfer && !bills.has(t.id) && txnLines(t).some(([c, cents]) => (c ?? null) === id || (id === null && !!c && !tools.cats.has(c) && cents < 0))).slice(0, 200);
  };

  return (
    <div className="bu-pane">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="bu-say">
          {w ? (
            <>
              <b className="font-semibold text-[var(--text)]">{money(w.total_cents, cur, { whole: true })}</b> {pick ? "" : `since ${w.start === today ? "today" : sayDay(w.start, today)}`}
              {w.bills_cents > 0 && `${pick ? "" : ","} and ${money(w.bills_cents, cur, { whole: true })} on bills`}
            </>
          ) : (
            "Adding it up"
          )}
        </p>
        {list.length > 0 && (
          <Select aria-label="When" className="!w-auto max-w-[60%]" value={pick?.key ?? ""} onChange={(e) => setKey(e.target.value)}>
            {!noPay && <option value="">Since payday</option>}
            {list.map((x) => (
              <option key={x.key} value={x.key}>
                {x.name}
              </option>
            ))}
          </Select>
        )}
      </div>
      {w && !w.kinds.length && <p className="bu-none">Nothing was spent.</p>}
      <div className="mt-3">
        {w?.kinds.map((k) => {
          const id = k.id ?? "none";
          const on = open === id;
          const cat = k.id ? (tools.cats.get(k.id) ?? null) : null;
          const row = table?.rows.find((r) => r.id === k.id);
          const cap = cat?.budget_cents ?? 0;
          return (
            <div key={id}>
              <button type="button" className="bu-kind" aria-expanded={on} onClick={() => setOpen(on ? null : id)}>
                <span>
                  <KindIcon cat={cat} />
                  <span className="truncate">{k.name}</span>
                  <b className="font-medium">{money(k.cents, cur)}</b>
                </span>
                <span className="bu-bar !block">
                  <i style={{ width: `${Math.max(1.5, (Math.max(0, k.cents) / most) * 100)}%` }} />
                </span>
                {cap > 0 && row && (
                  <small>
                    {row.spent > cap ? `Over its limit for ${monthLabel(month)} by ${money(row.spent - cap, cur, { whole: true })}` : `${money(row.spent, cur, { whole: true })} of ${money(cap, cur, { whole: true })} in ${monthLabel(month)}`}
                  </small>
                )}
              </button>
              <div className="bu-fold" data-open={on || undefined}>
                <div>
                  {on &&
                    rowsOf(k.id).map((t) => <Row key={t.id} t={t} cat={cat} cur={cur} who={whoseIs(t, people)} onOpen={onOpen} />)}
                  {on && cat && item.canEdit && (
                    <Button variant="ghost" className="-ml-2.5 mb-2" onClick={() => void limit(cat.id, cat.name, cap)}>
                      {cap ? "Change the limit" : "Set a limit"}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
