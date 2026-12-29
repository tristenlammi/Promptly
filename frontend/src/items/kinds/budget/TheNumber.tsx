import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { Button } from "@/components/shared/Button";
import { cn } from "@/utils/cn";

import type { SumLine, TheNumber as Num } from "./api";
import { money } from "./logic";
import { useCount } from "./useBudget";

/** The number and its days. The sum comes from the server, already made. */
export function TheNumber({ n, onLine, onHelp, busy }: { n: Num; onLine: (l: SumLine, item?: NonNullable<SumLine["items"]>[number]) => boolean; onHelp: () => void; busy?: boolean }) {
  const [open, setOpen] = useState(false);
  const free = n.free_cents ?? 0;
  const at = useCount(free);
  const over = at < 0;
  // Never more than there is: down to the dollar, and up when it's over.
  const text = money((over ? Math.ceil(-at / 100) : Math.floor(at / 100)) * 100, n.currency, { whole: true });
  const [bump, setBump] = useState(0);
  const was = useRef(free);
  useEffect(() => {
    if (was.current !== free) setBump((b) => b + 1);
    was.current = free;
  }, [free]);
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  return (
    <section aria-label="Free to spend">
      <p className="bu-lab">{over ? "Over by" : "Free to spend"}</p>
      <button type="button" className="bu-num" data-bump={bump ? bump % 2 : undefined} data-long={text.length > 7 || undefined} aria-expanded={open} aria-controls="bu-sum" aria-label={`${n.say} ${open ? "Hide" : "Show"} how it's worked out`} onClick={() => setOpen(!open)}>
        {text}
      </button>
      <p className="bu-sub" aria-live="polite">
        {n.late ? (
          <>Your pay was due {n.payday_text} and isn't here yet</>
        ) : free < 0 || n.per_day_cents < 100 || n.days < 2 ? (
          <>
            {free < 0 ? "Payday is" : "Until payday,"} {n.payday_text}
          </>
        ) : (
          <>
            <b>{n.per_day_text} a day</b> until payday, {n.payday_text}
          </>
        )}
      </p>
      {n.length <= 35 && !n.late && (
        <div className="bu-dots" data-many={n.length > 16 || undefined} aria-hidden>
          {Array.from({ length: n.length }, (_, i) => (
            <i key={i} data-gone={i < n.gone || undefined} />
          ))}
          <i data-pay />
        </div>
      )}
      <div className="bu-fold" data-open={open || undefined}>
        <div>
          <div className="bu-sum" id="bu-sum">
            {n.lines.map((l, i) => (
              <Line key={l.key} l={l} cur={n.currency} at={i} onLine={onLine} />
            ))}
            <p className="bu-total" style={{ "--i": n.lines.length } as CSSProperties}>
              <span>{free < 0 ? "Over by" : "Free to spend"}</span>
              <span>{money(Math.abs(free), n.currency)}</span>
            </p>
            {n.pot_cents > 0 && <p className="bu-note">{money(n.pot_cents, n.currency)} stays put aside for bills after payday, {cap(n.payday_text)}.</p>}
          </div>
        </div>
      </div>
      {n.help && (
        <div className="bu-help">
          <p>{n.help.text}</p>
          {n.help.button && (
            <Button loading={busy} onClick={onHelp}>
              {n.help.button}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function Line({ l, cur, at, onLine }: { l: SumLine; cur: string; at: number; onLine: (l: SumLine, item?: NonNullable<SumLine["items"]>[number]) => boolean }) {
  const [open, setOpen] = useState(false);
  const items = l.items ?? [];
  const goes = l.key === "spent" || l.key === "before";
  const more = items.length > 0;
  const body = (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="truncate">{l.label}</span>
        {more && <ChevronDown aria-hidden className={cn("h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform", open && "rotate-180")} />}
        {l.key === "spent" && <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />}
      </span>
      <span>{money(l.cents, cur)}</span>
    </>
  );
  return (
    <div style={{ "--i": at } as CSSProperties} className="bu-line">
      {more || goes ? (
        <button type="button" aria-expanded={more ? open : undefined} onClick={() => (more ? setOpen(!open) : onLine(l))}>
          {body}
        </button>
      ) : (
        <p>{body}</p>
      )}
      {more && (
        <div className="bu-fold" data-open={open || undefined}>
          <div>
            {items.map((x) => {
              const words = (
                <>
                  <span className="min-w-0">
                    <span className="block truncate">{x.label}</span>
                    {x.note && <small>{x.note}</small>}
                  </span>
                  <span>{money(x.cents, cur)}</span>
                </>
              );
              return l.key === "pay" || (l.key === "bills" && x.id !== "later" && x.id !== "pot") ? (
                <button key={x.id + (x.day ?? "")} type="button" className="bu-part" onClick={() => onLine(l, x)}>
                  {words}
                </button>
              ) : (
                <p key={x.id + (x.day ?? "")} className="bu-part">
                  {words}
                </p>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
