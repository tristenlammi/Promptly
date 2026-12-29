import { useMemo } from "react";

import { Button } from "@/components/shared/Button";
import { ListRow } from "@/components/shared/ListRow";

import { CashFlowBars } from "./CashFlow";
import { useMoney, type H } from "./common";
import { ACCOUNT_LABEL, cashflowMonths, currentMonth } from "./logic";

/** In and out by month, and what there is altogether. */
export function Charts({ item, today, isPhone, ask, onAccounts }: { item: H; today: string; isPhone: boolean; ask: (text: string) => void; onAccounts: () => void }) {
  const { data } = item;
  const fmt = useMoney(item);
  const month = currentMonth(data, today);
  const flow = useMemo(() => cashflowMonths(data, month, isPhone ? 6 : 12), [data, isPhone, month]);
  const accounts = data.accounts.filter((a) => !a.archived);
  const net = accounts.reduce((n, a) => n + a.balance_cents, 0);
  // Full months only: this one isn't over yet.
  const done = flow.slice(0, -1).filter((f) => f.in > 0);
  const inn = done.reduce((n, f) => n + f.in, 0);
  const out = done.reduce((n, f) => n + f.out, 0);
  return (
    <div className="mx-auto flex max-w-[720px] flex-col gap-10 px-5 py-6">
      <section>
        <h2 className="text-[20px] font-semibold tracking-[-0.01em]">In and out</h2>
        <p className="bu-say mb-5 mt-1">
          {done.length > 1 ? (inn >= out ? `Over the last ${done.length} full months, ${fmt(Math.round((inn - out) / done.length), { whole: true })} a month stayed with you.` : `Over the last ${done.length} full months, ${fmt(Math.round((out - inn) / done.length), { whole: true })} a month more went out than came in.`) : "Grey came in, terracotta went out."}
        </p>
        <CashFlowBars months={flow} current={month} fmt={fmt} height={isPhone ? 150 : 200} />
        <Button variant="ghost" className="-ml-2.5 mt-3" onClick={() => ask("Look at my last month: where did my money go, and what changed?")}>
          Talk last month through
        </Button>
      </section>
      <section>
        <h2 className="text-[20px] font-semibold tracking-[-0.01em]">Everything together</h2>
        {accounts.length ? (
          <>
            <p className="bu-big mt-1">{fmt(net, { whole: true })}</p>
            <p className="bu-say">What's in your accounts, less what you owe.</p>
            <div className="ui-list mt-4">
              {accounts.map((a) => (
                <ListRow key={a.id} title={a.name} subtitle={ACCOUNT_LABEL[a.type] ?? a.type} trailing={<span className="text-[15px] font-medium text-[var(--text)]">{fmt(a.balance_cents)}</span>} onClick={onAccounts} />
              ))}
            </div>
          </>
        ) : (
          <>
            <p className="bu-say mb-3 mt-1">Add your accounts, and a house or a loan if you like, to see what there is altogether.</p>
            <Button onClick={onAccounts}>Add an account</Button>
          </>
        )}
      </section>
    </div>
  );
}
