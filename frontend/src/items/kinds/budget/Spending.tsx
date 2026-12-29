import { Search } from "lucide-react";
import { memo, useMemo } from "react";

import { IconButton } from "@/components/shared/IconButton";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { addDays, parseDay } from "@/items/ui";

import type { BudgetPerson } from "./api";
import { KindIcon } from "./kinds";
import { money } from "./logic";
import type { BudgetData, Category, Txn } from "./types";

/** "Today", "Sunday", "Sat 12 December", as one would say it. */
export function sayDay(day: string, today: string): string {
  if (day === today) return "Today";
  if (day === addDays(today, -1)) return "Yesterday";
  if (day === addDays(today, 1)) return "Tomorrow";
  const d = parseDay(day);
  if (day < today && day > addDays(today, -7)) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "long", year: day.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric" });
}

/** Whose purchase it is: who typed it, or whose bank it came from. */
export const whoseIs = (t: Txn, people: BudgetPerson[]) => (people.length < 2 ? null : (people.find((p) => p.id === t.added_by) ?? (t.source === "up" ? people.find((p) => p.owner) : null) ?? null));

export const Row = memo(function Row({ t, cat, cur, who, bill, born, onOpen }: { t: Txn; cat: Category | null; cur: string; who: BudgetPerson | null; bill?: boolean; born?: boolean; onOpen: (t: Txn) => void }) {
  const kind = t.transfer ? "Between your accounts" : t.splits.length ? `Split in ${t.splits.length}` : bill ? "Bill" : (cat?.name ?? (t.amount_cents > 0 ? "Money in" : "What was this?"));
  return (
    <button type="button" className="bu-row" data-born={born || undefined} onClick={() => onOpen(t)}>
      <span className="bu-pic">
        <KindIcon cat={cat} transfer={t.transfer} moneyIn={t.amount_cents > 0} />
      </span>
      <span className="bu-words">
        <b>{t.payee || t.description || "Purchase"}</b>
        <span>
          {who && <UserAvatar name={who.name} userId={who.id} avatarUrl={who.avatar_url} color={who.color} size={18} />}
          <span className="truncate">
            {kind}
            {t.pending ? " · on its way" : ""}
          </span>
        </span>
      </span>
      <span className="bu-amt" data-in={t.amount_cents > 0 || undefined}>
        {money(t.amount_cents > 0 ? t.amount_cents : -t.amount_cents, cur, { sign: t.amount_cents > 0 })}
      </span>
    </button>
  );
});

/** What was spent lately, by day. The rest is one tap away, with search. */
export function Spending({ data, cats, people, bills, today, born, title, onOpen, onAll }: { data: BudgetData; cats: Map<string, Category>; people: BudgetPerson[]; bills: Set<string>; today: string; born: string | null; title: boolean; onOpen: (t: Txn) => void; onAll: () => void }) {
  const cur = data.settings.currency || "AUD";
  const { days, more } = useMemo(() => {
    const out: { day: string; rows: Txn[] }[] = [];
    let n = 0;
    for (const t of data.transactions) {
      if (t.transfer) continue;
      if (n >= 40 && out[out.length - 1].day !== t.date) break;
      if (out[out.length - 1]?.day !== t.date) out.push({ day: t.date, rows: [] });
      out[out.length - 1].rows.push(t);
      n++;
    }
    return { days: out, more: data.transactions.length > n };
  }, [data.transactions]);
  return (
    <section aria-label="Spending">
      {title && (
        <div className="bu-head">
          <h2>Spending</h2>
          {data.transactions.length > 0 && <IconButton label="Search all purchases" icon={Search} onClick={onAll} />}
        </div>
      )}
      {!days.length && <p className="bu-none">Nothing yet. What you spend shows here, newest first.</p>}
      {days.map((d) => (
        <div key={d.day}>
          <h3 className="bu-day">{sayDay(d.day, today)}</h3>
          {d.rows.map((t) => (
            <Row key={t.id} t={t} cat={t.category_id ? (cats.get(t.category_id) ?? null) : null} cur={cur} who={whoseIs(t, people)} bill={bills.has(t.id)} born={born === t.id} onOpen={onOpen} />
          ))}
        </div>
      ))}
      {(more || (!title && days.length > 0)) && (
        <button type="button" className="bu-all" onClick={onAll}>
          <Search aria-hidden className="h-[18px] w-[18px]" />
          {more ? `Search all ${data.transactions.length.toLocaleString()} purchases` : "Search"}
        </button>
      )}
    </section>
  );
}
