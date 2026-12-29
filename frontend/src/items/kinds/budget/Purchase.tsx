import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { Dialog } from "@/components/shared/Dialog";
import { Field, TextInput } from "@/components/shared/Field";
import { ToggleRow } from "@/components/shared/Toggle";

import { budgetApi, type BudgetPerson, type Receipt } from "./api";
import type { H } from "./common";
import { KindIcon, kindsFor, likely, needsKind } from "./kinds";
import { currencySymbol, money, parseMoney } from "./logic";
import type { Line } from "./say";
import { sayDay, whoseIs } from "./Spending";
import type { Category, Txn } from "./types";
import { failed, sayIt, type BudgetTools } from "./useBudget";

export function KindChips({ kinds, value, onPick, disabled }: { kinds: Category[]; value: string | null; onPick: (id: string) => void; disabled?: boolean }) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="What kind">
      {kinds.map((c) => (
        <Chip key={c.id} active={c.id === value} icon={<KindIcon cat={c} className="h-4 w-4" />} onClick={disabled ? undefined : () => onPick(c.id)}>
          {c.name}
        </Chip>
      ))}
    </div>
  );
}

/** One purchase. What you change is changed at once; the rest is under More. */
export function Purchase({ t, onClose, onMore, item, tools, people, today }: { t: Txn | null; onClose: () => void; onMore: (t: Txn) => void; item: H; tools: BudgetTools; people: BudgetPerson[]; today: string }) {
  const { data } = item;
  const cur = data.settings.currency;
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [always, setAlways] = useState(false);
  const own = t?.source === "manual";
  const others = useMemo(() => (t ? data.transactions.filter((x) => x.id !== t.id && !x.transfer && x.payee.toLowerCase() === t.payee.toLowerCase()).length : 0), [data.transactions, t]);
  useEffect(() => {
    if (!t) return;
    setName(t.payee);
    setAmount((Math.abs(t.amount_cents) / 100).toFixed(2));
    setAlways(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t?.id]);
  if (!t) return <Dialog open={false} onClose={onClose} label="Purchase" />;
  const who = whoseIs(t, people);
  const edit = (fn: (x: Txn) => void) =>
    tools.change((d) => {
      const x = d.transactions.find((y) => y.id === t.id);
      if (x) fn(x);
    });
  const saveAmount = () => {
    const c = parseMoney(amount);
    if (!(c > 0)) return setAmount((Math.abs(t.amount_cents) / 100).toFixed(2));
    const signed = t.amount_cents < 0 ? -c : c;
    if (signed !== t.amount_cents) edit((x) => void (x.amount_cents = signed));
  };
  const saveName = () => {
    const n = name.trim();
    if (!n) return setName(t.payee);
    if (n !== t.payee)
      edit((x) => {
        x.payee = n;
        x.payee_by = "user";
      });
  };
  const pick = (id: string) => {
    if (always) void tools.act("categorise", { ids: [t.id], category_id: id, always_for_payee: true });
    else tools.setKind([t.id], id);
  };
  const remove = () => {
    const was = item.data.transactions.find((x) => x.id === t.id) ?? t;
    tools.remove([t.id]);
    onClose();
    sayIt("Removed", () => tools.putBack([was]));
  };
  // The bank would only send it again: it's left out instead.
  const leave = () => {
    edit((x) => {
      x.transfer = true;
      x.transfer_by = "user";
      x.category_id = null;
    });
    onClose();
    sayIt(`${t.payee || "It"} doesn't count`, () =>
      edit((x) => {
        x.transfer = false;
        x.transfer_by = "user";
        x.category_id = t.category_id;
      }),
    );
  };
  return (
    <Dialog
      open
      onClose={() => {
        saveAmount();
        saveName();
        onClose();
      }}
      title={t.payee || "Purchase"}
      widthClass="max-w-[440px]"
      footer={
        <>
          {item.canEdit && (
            <Button variant="ghost" onClick={t.source === "up" ? leave : remove}>
              {t.source === "up" ? "Don't count it" : "Remove"}
            </Button>
          )}
          <Button variant="ghost" className="mr-auto" onClick={() => onMore(t)}>
            More
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              saveAmount();
              saveName();
              onClose();
            }}
          >
            Done
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div>
          {own && item.canEdit ? (
            <label className="bu-bigfield">
              <span className="sr-only">Amount</span>
              {currencySymbol(cur)}
              <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} onBlur={saveAmount} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
            </label>
          ) : (
            <p className="bu-big">{money(Math.abs(t.amount_cents), cur)}</p>
          )}
          <p className="bu-say">
            {[t.amount_cents > 0 && "Money in", sayDay(t.date, today), who && (who.you ? "added by you" : `added by ${who.name}`), t.pending && "on its way: the amount can still change", t.source === "up" && "from Up"].filter(Boolean).join(", ")}
          </p>
          {t.review && <p className="mt-2 text-[15px]">{t.review}</p>}
        </div>
        {item.canEdit && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Name" className={own ? undefined : "col-span-2"}>
              <TextInput value={name} maxLength={120} onChange={(e) => setName(e.target.value)} onBlur={saveName} />
            </Field>
            {own && (
              <Field label="Day">
                <TextInput type="date" value={t.date} max={today} onChange={(e) => /^\d{4}-\d{2}-\d{2}$/.test(e.target.value) && moveTo(tools, t.id, e.target.value)} />
              </Field>
            )}
          </div>
        )}
        {t.splits.length > 0 ? (
          <p className="bu-say">It's split over {t.splits.length} kinds. Change that under More.</p>
        ) : t.transfer ? (
          <p className="bu-say">
            It doesn't count as spending.{" "}
            {item.canEdit && (
              <button type="button" className="font-medium text-[var(--text)] underline underline-offset-4" onClick={() => edit((x) => { x.transfer = false; x.transfer_by = "user"; })}>
                Count it
              </button>
            )}
          </p>
        ) : (
          <>
            <KindChips kinds={kindsFor(data, t.amount_cents > 0)} value={t.category_id} onPick={pick} disabled={!item.canEdit} />
            {item.canEdit && others > 0 && t.payee && (
              <div className="ui-list">
                <ToggleRow
                  title={`Always for ${t.payee}`}
                  detail={`${others} other${others === 1 ? "" : "s"} too, and the next ones`}
                  checked={always}
                  onChange={(v) => {
                    setAlways(v);
                    if (v && t.category_id) void tools.act("categorise", { ids: [t.id], category_id: t.category_id, always_for_payee: true });
                  }}
                />
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

function moveTo(tools: BudgetTools, id: string, day: string) {
  tools.change((d) => {
    const at = d.transactions.findIndex((x) => x.id === id);
    if (at < 0) return;
    const [x] = d.transactions.splice(at, 1);
    x.date = day;
    const to = d.transactions.findIndex((y) => y.date <= day);
    d.transactions.splice(to < 0 ? d.transactions.length : to, 0, x);
  });
}

/** "What was this?", one at a time, with the answers it most likely is. */
export function Sorter({ ids, onClose, item, tools, today }: { ids: string[] | null; onClose: () => void; item: H; tools: BudgetTools; today: string }) {
  const { data } = item;
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [all, setAll] = useState(false);
  const [did, setDid] = useState(0);
  // What was just answered. It's said in here: a message at the bottom would lie over the next answers.
  const [last, setLast] = useState<{ text: string; undo: () => void } | null>(null);
  useEffect(() => {
    if (ids) {
      setLast(null);
      setSkip(new Set());
      setDid(0);
      setAll(false);
    }
  }, [ids]);
  const left = useMemo(() => {
    const want = new Set(ids ?? []);
    return data.transactions.filter((t) => want.has(t.id) && needsKind(t) && !skip.has(t.id));
  }, [data.transactions, ids, skip]);
  const t = left[0];
  const same = t ? tools.same(t) : [];
  const answer = (id: string) => {
    const rows = same.map((x) => x.id);
    tools.setKind(rows, id);
    setDid((n) => n + 1);
    setAll(false);
    setLast({
      text: `${t.payee || "That"}: ${tools.cats.get(id)?.name}`,
      undo: () => {
        tools.setKind(rows, null);
        setDid((n) => Math.max(0, n - 1));
        setLast(null);
      },
    });
  };
  const kinds = t ? (all ? kindsFor(data, t.amount_cents > 0) : likely(data, t)) : [];
  return (
    <Dialog open={!!ids} onClose={onClose} title={t ? "What was this?" : "All done"} description={t && left.length > 1 ? `${left.length} to go` : undefined} widthClass="max-w-[440px]" footer={t ? undefined : <Button variant="primary" onClick={onClose}>Done</Button>}>
      {t ? (
        <div key={t.id} className="bu-sort bu-slide">
          <p className="bu-say">
            {same.length > 1 ? `${same.length} times, last ${sayDay(t.date, today).toLowerCase()}` : sayDay(t.date, today)}
          </p>
          <p className="bu-big my-1">{money(Math.abs(t.amount_cents), data.settings.currency)}</p>
          <p className="text-[17px] font-medium [overflow-wrap:anywhere]">{t.payee || t.description}</p>
          {t.description && t.description !== t.payee && <p className="bu-say mt-0.5 [overflow-wrap:anywhere]">{t.description}</p>}
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            {kinds.map((c) => (
              <Chip key={c.id} className="!min-h-[44px] !px-4 !text-[15px]" icon={<KindIcon cat={c} className="h-4 w-4" />} onClick={() => answer(c.id)}>
                {c.name}
              </Chip>
            ))}
            {!all && kindsFor(data, t.amount_cents > 0).length > kinds.length && (
              <Chip className="!min-h-[44px] !px-4 !text-[15px]" onClick={() => setAll(true)}>
                Something else
              </Chip>
            )}
          </div>
          <div className="mt-5 flex justify-center gap-1">
            <Button variant="ghost" onClick={() => setSkip(new Set([...skip, ...same.map((x) => x.id)]))}>
              Later
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                const rows = new Set(same.map((x) => x.id));
                tools.change((d) => {
                  for (const x of d.transactions)
                    if (rows.has(x.id)) {
                      x.transfer = true;
                      x.transfer_by = "user";
                    }
                });
              }}
            >
              Don't count it
            </Button>
          </div>
        </div>
      ) : (
        <div className="bu-sort">
          <p className="text-[17px]">{did ? "Next time they'll sort themselves." : "Nothing is waiting."}</p>
        </div>
      )}
      {last && (
        <p className="mt-3 flex items-center justify-center gap-1 border-t border-[var(--line)] pt-2 text-[14px] text-[var(--text-muted)]" role="status">
          <span className="min-w-0 truncate">{last.text}</span>
          <Button variant="ghost" size="sm" onClick={last.undo}>
            Undo
          </Button>
        </p>
      )}
    </Dialog>
  );
}

/** A photo of a receipt: what it says, to look over and add. */
export function ReceiptSheet({ photo, onClose, onAdd, item, today }: { photo: File | null; onClose: () => void; onAdd: (l: Line, chosen: string | null) => void; item: H; today: string }) {
  const { data } = item;
  const [src, setSrc] = useState<string>();
  const [got, setGot] = useState<Receipt | null>(null);
  const [why, setWhy] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [day, setDay] = useState(today);
  const [kind, setKind] = useState<string | null>(null);
  useEffect(() => {
    if (!photo) return;
    const url = URL.createObjectURL(photo);
    let live = true;
    setSrc(url);
    setGot(null);
    setWhy(null);
    setName("");
    setAmount("");
    setDay(today);
    setKind(null);
    budgetApi
      .receipt(item.fileId, photo)
      .then((r) => {
        if (!live) return;
        setGot(r);
        setName(r.name);
        setAmount(r.amount_cents ? (Math.abs(r.amount_cents) / 100).toFixed(2) : "");
        setDay(r.date);
        setKind(r.kind);
      })
      .catch((e) => {
        if (!live) return;
        const d = (e as { response?: { data?: { detail?: unknown } } }).response?.data?.detail;
        setWhy(typeof d === "string" ? d : "The photo couldn't be read just now. Type the total instead.");
        if (typeof d !== "string") failed(e, "The photo couldn't be read just now.");
      });
    return () => {
      live = false;
      URL.revokeObjectURL(url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo]);
  const cents = parseMoney(amount);
  const reading = !got && !why;
  const ok = cents > 0 && !!name.trim() && !!day;
  return (
    <Dialog
      open={!!photo}
      onClose={onClose}
      title={reading ? "Reading it" : "Receipt"}
      widthClass="max-w-[420px]"
      footer={
        !reading && (
          <Button
            variant="primary"
            disabled={!ok}
            onClick={() => {
              onAdd({ name: name.trim(), amount_cents: -cents, date: day, kind }, kind);
              onClose();
            }}
          >
            Add it
          </Button>
        )
      }
    >
      {src && (
        <div className="bu-photo" data-busy={reading || undefined}>
          <img src={src} alt="Your receipt" />
        </div>
      )}
      {!reading && (
        <div className="motion-rise-in flex flex-col gap-4">
          {why && (
            <p className="bu-say" role="alert">
              {why}
            </p>
          )}
          <label className="bu-bigfield">
            <span className="sr-only">Total</span>
            {currencySymbol(data.settings.currency)}
            <input inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Shop">
              <TextInput value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Day">
              <TextInput type="date" value={day} max={today} onChange={(e) => setDay(e.target.value)} />
            </Field>
          </div>
          <KindChips kinds={kindsFor(data)} value={kind} onPick={setKind} />
          <p className="bu-say">The photo isn't kept.</p>
        </div>
      )}
    </Dialog>
  );
}
