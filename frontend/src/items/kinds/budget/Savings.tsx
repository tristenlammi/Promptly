import { Plus } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { Dialog } from "@/components/shared/Dialog";
import { Field, Select, TextInput } from "@/components/shared/Field";
import { ToggleRow } from "@/components/shared/Toggle";

import type { Now, Saving } from "./api";
import type { H } from "./common";
import { currencySymbol, goalProgress, money, parseMoney } from "./logic";
import type { BudgetTools } from "./useBudget";

/** What's being saved for, and how far it is. */
export function Savings({ item, now, tools, onOpen, onAdd }: { item: H; now: Now | undefined; tools: BudgetTools; onOpen: (id: string) => void; onAdd: () => void }) {
  const cur = item.data.settings.currency;
  const w = (c: number) => money(c, cur, { whole: true });
  const goals = (now?.savings ?? []).filter((s) => s.id);
  const loose = (now?.savings ?? []).filter((s) => !s.id);
  const away = item.data.goals.filter((g) => g.done);
  const [old, setOld] = useState(false);
  const each = goals.reduce((n, g) => n + g.each_pay_cents, 0);
  const put = (g: Saving, cents: number) => tools.act("put_in_goal", { id: g.id, amount: cents / 100 }, { undo: () => void tools.act("put_in_goal", { id: g.id, amount: -cents / 100 }, { said: null }) });
  return (
    <div className="bu-pane">
      <p className="bu-say">{each > 0 ? `${w(each)} of every pay goes here before you see what's free.` : goals.length ? "Put something in whenever there's some left." : "Something to save for? A bit of every pay goes to it, before you see what's free."}</p>
      <div className="mt-3">
        {goals.map((g) => (
          <div key={g.id} className="flex items-center gap-2">
            <button type="button" className="bu-kind min-w-0 flex-1" onClick={() => onOpen(g.id!)}>
              <span>
                <span className="truncate">{g.name}</span>
                <b className="font-medium">
                  {w(g.have_cents)}
                  {g.target_cents > 0 && <span className="font-normal text-[var(--text-muted)]"> of {w(g.target_cents)}</span>}
                </b>
              </span>
              {g.target_cents > 0 && (
                <span className="bu-bar !block" data-acc>
                  <i style={{ width: `${Math.min(100, Math.max(1.5, (g.have_cents / g.target_cents) * 100))}%` }} />
                </span>
              )}
              <small>
                {g.target_cents > 0 && g.have_cents >= g.target_cents ? "All there. Lovely." : [g.each_pay_cents > 0 && `${w(g.each_pay_cents)} each pay`, g.there && `there by ${g.there}`].filter(Boolean).join(", ") || "Nothing goes in by itself yet"}
              </small>
            </button>
            {item.canEdit && !(g.target_cents > 0 && g.have_cents >= g.target_cents) && <Chip onClick={() => void put(g, 5000)}>+{w(5000)}</Chip>}
          </div>
        ))}
        {loose.map((a) => (
          <button key={a.account_id} type="button" className="bu-kind" onClick={() => onOpen(`a:${a.account_id}`)}>
            <span>
              <span className="truncate">{a.name}</span>
              <b className="font-medium">{w(a.have_cents)}</b>
            </span>
            <small>{a.holds === "bills" ? "At your bank, for the bills" : "At your bank"}</small>
          </button>
        ))}
      </div>
      {item.canEdit && (
        <Button className="mt-3" leftIcon={<Plus className="h-4 w-4" />} onClick={onAdd}>
          Something to save for
        </Button>
      )}
      {away.length > 0 && (
        <div className="mt-3">
          <Button variant="ghost" className="-ml-2.5" aria-expanded={old} onClick={() => setOld(!old)}>
            {old ? "Hide the ones put away" : `${away.length} put away`}
          </Button>
          {old &&
            away.map((g) => (
              <div key={g.id} className="flex min-h-[48px] items-center justify-between gap-3">
                <span className="min-w-0 truncate">
                  {g.name} <span className="text-[var(--text-muted)]">{w(goalProgress(item.data, g.account_id, g.saved_cents))}</span>
                </span>
                {item.canEdit && (
                  <Button variant="ghost" onClick={() => void tools.act("update_goal", { id: g.id, done: false }, { said: `${g.name} is back` })}>
                    Bring back
                  </Button>
                )}
              </div>
            ))}
        </div>
      )}
    </div>
  );
}

/** One goal: change it, put something in, take it back out ("new" adds one; "a:<id>" is a saver at the bank). */
export function GoalSheet({ id, onClose, onOpen, item, tools, savings }: { savings?: Saving[]; id: string | null; onClose: () => void; onOpen: (id: string) => void; item: H; tools: BudgetTools }) {
  const { data } = item;
  const cur = data.settings.currency;
  const sym = currencySymbol(cur);
  const saver = id?.startsWith("a:") ? data.accounts.find((a) => a.id === id.slice(2)) : undefined;
  const g = id && !saver && id !== "new" ? data.goals.find((x) => x.id === id) : undefined;
  const savers = data.accounts.filter((a) => a.type === "saver" && !a.archived);
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [each, setEach] = useState("");
  const [saved, setSaved] = useState("");
  const [account, setAccount] = useState("");
  const [amount, setAmount] = useState("50");
  const [busy, setBusy] = useState(false);
  const plain = (c?: number) => (c ? (c % 100 ? (c / 100).toFixed(2) : String(c / 100)) : "");
  useEffect(() => {
    if (!id) return;
    setName(g?.name ?? "");
    setTarget(plain(g?.target_cents));
    setEach(plain(g?.each_pay_cents));
    setSaved(plain(g?.saved_cents));
    setAccount(g?.account_id ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const cents = (s: string) => (s.trim() ? parseMoney(s) : 0);
  const ok = !!name.trim() && cents(target) >= 0 && cents(each) >= 0 && cents(saved) >= 0;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    const r = await fn();
    setBusy(false);
    if (r) onClose();
  };
  const save = () =>
    run(async () => {
      if (!g) return tools.act("add_goal", { name: name.trim(), target: cents(target) / 100, each_pay: cents(each) / 100, saved: account ? 0 : cents(saved) / 100, ...(account ? { account_id: account } : {}) }, { said: `Saving for ${name.trim()}` });
      const args: Record<string, unknown> = { id: g.id };
      if (name.trim() !== g.name) args.name = name.trim();
      if (cents(target) !== g.target_cents) args.target = cents(target) / 100;
      if (cents(each) !== (g.each_pay_cents ?? 0)) args.each_pay = cents(each) / 100;
      if (!account && cents(saved) !== g.saved_cents) args.saved = cents(saved) / 100;
      if (account !== (g.account_id ?? "")) args.account_id = account;
      return Object.keys(args).length > 1 ? tools.act("update_goal", args, { said: `${name.trim()} is changed` }) : true;
    });

  if (saver)
    return (
      <Dialog
        open
        onClose={onClose}
        title={saver.name}
        widthClass="max-w-[420px]"
        footer={
          item.canEdit && (
            <Button
              variant="primary"
              loading={busy}
              onClick={async () => {
                setBusy(true);
                const r = await tools.act("add_goal", { name: saver.name, account_id: saver.id }, { said: null });
                setBusy(false);
                if (r) onOpen((r.result as { id: string }).id);
              }}
            >
              Save for something with it
            </Button>
          )
        }
      >
        <div className="flex flex-col gap-4">
          <p className="bu-big">{money(saver.balance_cents, cur)}</p>
          <p className="bu-say">Moving money between this and your everyday account is never counted as spending.</p>
          {item.canEdit && (
            <div className="ui-list">
              <ToggleRow
                title="It's for the bills"
                detail="Then what goes in isn't counted as saved a second time"
                checked={savings?.find((x) => x.account_id === saver.id)?.holds === "bills"}
                onChange={(v) => void tools.act("update_account", { id: saver.id, holds: v ? "bills" : "savings" }, { said: null })}
              />
            </div>
          )}
        </div>
      </Dialog>
    );

  const have = g ? goalProgress(data, g.account_id, g.saved_cents) : 0;
  const move = (sign: 1 | -1) => run(() => tools.act("put_in_goal", { id: g!.id, amount: (sign * cents(amount)) / 100 }, { undo: () => void tools.act("put_in_goal", { id: g!.id, amount: (-sign * cents(amount)) / 100 }, { said: null }) }));
  return (
    <Dialog
      open={!!id && (id === "new" || !!g)}
      onClose={onClose}
      title={g ? g.name : "Something to save for"}
      widthClass="max-w-[440px]"
      footer={
        item.canEdit && (
          <>
            {g && (
              <Button variant="ghost" className="mr-auto" disabled={busy} onClick={() => void run(() => tools.act("update_goal", { id: g.id, done: true }, { said: `${g.name} is put away`, undo: () => void tools.act("update_goal", { id: g.id, done: false }, { said: null }) }))}>
                Put it away
              </Button>
            )}
            <Button variant="primary" loading={busy} disabled={!ok} onClick={() => void save()}>
              {g ? "Save" : "Add it"}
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
        {g && (
          <div>
            <p className="bu-big">{money(have, cur)}</p>
            {item.canEdit && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <TextInput aria-label={`Amount (${sym})`} inputMode="decimal" className="!w-24" value={amount} onChange={(e) => setAmount(e.target.value)} />
                <Button disabled={busy || !(cents(amount) > 0)} onClick={() => void move(1)}>
                  Put in
                </Button>
                <Button variant="ghost" disabled={busy || !(cents(amount) > 0) || have <= 0} onClick={() => void move(-1)}>
                  Take out
                </Button>
              </div>
            )}
          </div>
        )}
        <Field label="What for?">
          <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Japan" maxLength={80} disabled={!item.canEdit} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={`How much it takes (${sym})`}>
            <TextInput inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="6000" disabled={!item.canEdit} />
          </Field>
          <Field label={`From each pay (${sym})`}>
            <TextInput inputMode="decimal" value={each} onChange={(e) => setEach(e.target.value)} placeholder="250" disabled={!item.canEdit} />
          </Field>
        </div>
        {savers.length > 0 && (
          <Field label="Where is it?" hint={account ? "What's in it follows the bank. Promptly never moves money: do that in your bank's app." : undefined}>
            <Select value={account} onChange={(e) => setAccount(e.target.value)} disabled={!item.canEdit}>
              <option value="">I keep count here</option>
              {savers.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {!account && (
          <Field label={g ? `In it now (${sym})` : `Already saved (${sym})`}>
            <TextInput inputMode="decimal" value={saved} onChange={(e) => setSaved(e.target.value)} placeholder="0" disabled={!item.canEdit} />
          </Field>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
