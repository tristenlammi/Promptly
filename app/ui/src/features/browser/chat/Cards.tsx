import { CalendarCheck, CreditCard, Download, ExternalLink, Hand, IdCard, KeyRound, Link2, LogIn, MousePointerClick } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button, Checkbox } from "@/components/ui";
import type { PpWebState } from "@/lib/shell";
import { web } from "../store";
import { answer, said, showPage, useAsks, type Ask, type Card } from "./asks";

const ICONS: Record<Ask["why"], ReactNode> = {
  confirm: <MousePointerClick />,
  sign_in: <LogIn />,
  pay: <CreditCard />,
  other: <Hand />,
  details: <IdCard />,
  unlock: <KeyRound />,
  address: <Link2 />,
  download: <Download />,
  app: <ExternalLink />,
  file: <Hand />,
  apps: <CalendarCheck />,
};

/** What a chat's agent has to ask the person first, or hand over to them. */
export function Cards({ threadId, state }: { threadId: string; state: PpWebState }) {
  const cards = useAsks((s) => s.cards);
  const own = cards.filter((c) => c.thread === threadId);
  return (
    <div className="flex flex-col gap-2 px-4 pb-1 empty:hidden" aria-live="polite">
      {own.map((c) => (
        <AskCard key={c.id} card={c} state={state} />
      ))}
    </div>
  );
}

function AskCard({ card, state }: { card: Card; state: PpWebState }) {
  const { ask, busy } = card;
  const [always, setAlways] = useState(false);
  const [person, setPerson] = useState(ask.people?.[0]?.id);
  const words = said(ask);
  const here = ask.tab === null || state.active === ask.tab;
  const unlock = ask.why === "unlock";

  // Unlocking is done in Passwords; then this one goes on by itself.
  const open = state.unlocked;
  useEffect(() => {
    if (unlock && open && !busy) void answer(card, { yes: true });
  }, [unlock, open, busy, card]);

  const yes = () => (unlock ? void web("panel", { text: "site" }) : void answer(card, { yes: true, always, person }));
  return (
    <section className="ask" aria-label={words.title}>
      <span className="mark">{ICONS[ask.why]}</span>
      <div className="min-w-0 flex-1">
        <h3>{words.title}</h3>
        {words.text ? <p className="whitespace-pre-line break-words">{words.text}</p> : null}
        {ask.why === "details" && ask.people && ask.people.length > 0 ? (
          <fieldset className="mt-2 flex flex-col gap-1" disabled={busy}>
            <legend className="sr-only">Whose details</legend>
            {ask.people.map((p) => (
              <label key={p.id} className="flex min-w-0 items-center gap-2">
                <input type="radio" name={card.id} checked={person === p.id} onChange={() => setPerson(p.id)} className="accent-[var(--accent)]" />
                <span className="min-w-0 truncate text-fg">{p.title || p.name}</span>
                {p.name && p.name !== p.title ? <span className="min-w-0 truncate text-fg-subtle">{p.name}</span> : null}
              </label>
            ))}
          </fieldset>
        ) : null}
        {ask.why === "confirm" ? (
          <Checkbox className="mt-2" checked={always} onChange={setAlways} disabled={busy} label="Don't ask again on this site in this chat" />
        ) : null}
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Button size="sm" variant="primary" loading={busy} onClick={yes}>
            {words.yes}
          </Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void answer(card, { yes: false })}>
            {words.no}
          </Button>
          {here ? null : (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => showPage(card)}>
              Show the page
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
