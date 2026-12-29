import { ArrowDown, ArrowUp, Check, GripVertical } from "lucide-react";
import { useRef, useState } from "react";

import { IconButton } from "@/components/shared/IconButton";
import { cn } from "@/utils/cn";

import { Md } from "../ui/Md";
import { ReadAloud } from "../ui/Voice";
import { clearPair, isReady, moveItem, setPair } from "./answers";
import { Ask, CheckButton, type StepProps } from "./parts";
import { tick } from "./sound";

/* Putting things where they belong: an order, pairs, the words of a sentence. */

export function OrderStep({ step, draft, setDraft, locked, sending, onCheck, missed }: StepProps<"order_steps">) {
  const p = step.public;
  const r = step.reveal;
  const byId = new Map(p.items.map((i) => [i.id, i]));
  const mine = draft.order.length === p.items.length ? draft.order : p.items.map((i) => i.id);
  const order = r ? r.order : mine;
  const kept = r ? 0 : ((missed?.kept?.first ?? 0) as number);
  const list = useRef<HTMLOListElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [moved, setMoved] = useState("");
  const latest = useRef(order);
  latest.current = order;

  const move = (from: number, to: number) => {
    const next = moveItem(latest.current, from, Math.max(kept, to));
    if (next === latest.current) return;
    setMoved(`${byId.get(latest.current[from])?.text ?? "Step"}, now number ${Math.max(kept, to) + 1} of ${next.length}`);
    latest.current = next;
    tick({});
    setDraft({ ...draft, order: next });
  };
  // The row changes places with whichever one the finger is over.
  const drag = (e: React.PointerEvent, id: string) => {
    if (dragging !== id || !list.current) return;
    const rows = Array.from(list.current.children) as HTMLElement[];
    const from = latest.current.indexOf(id);
    let to = from;
    rows.forEach((row, i) => {
      const b = row.getBoundingClientRect();
      if (e.clientY >= b.top && e.clientY <= b.bottom) to = i;
    });
    if (e.clientY < rows[0].getBoundingClientRect().top) to = 0;
    if (e.clientY > rows[rows.length - 1].getBoundingClientRect().bottom) to = rows.length - 1;
    if (to !== from) move(from, to);
  };
  return (
    <>
      <Ask text={p.prompt_md} how={r ? undefined : "First at the top. Drag them, or use the arrows."} />
      <ol ref={list} className="grid gap-2">
        {order.map((id, i) => {
          const item = byId.get(id);
          if (!item) return null;
          const stays = i < kept || !!r;
          return (
            <li key={id} className={cn("sc-opt flex items-center gap-2 !py-1.5 !pl-1.5 !pr-1.5", dragging === id && "z-10 !border-[var(--highlight)] shadow-[var(--shadow-md)]")} data-yes={r ? "" : undefined}>
              {stays ? (
                <span className="grid h-11 w-9 shrink-0 place-items-center">{i < kept ? <Check aria-hidden className="h-5 w-5 text-[var(--success)]" /> : <span className="tabular-nums">{i + 1}</span>}</span>
              ) : (
                <span
                  aria-hidden
                  onPointerDown={(e) => {
                    if (locked) return;
                    e.preventDefault();
                    e.currentTarget.setPointerCapture?.(e.pointerId);
                    setDragging(id);
                  }}
                  onPointerMove={(e) => drag(e, id)}
                  onPointerUp={() => setDragging(null)}
                  onPointerCancel={() => setDragging(null)}
                  className="grid h-11 w-9 shrink-0 cursor-grab touch-none place-items-center rounded-lg text-[var(--text-muted)] active:cursor-grabbing"
                >
                  <GripVertical className="h-5 w-5" />
                </span>
              )}
              <span className="min-w-0 flex-1 py-1.5">
                <Md text={item.text} line />
              </span>
              {!stays && (
                <span className="flex shrink-0">
                  <IconButton label={`Move "${item.text}" up`} icon={ArrowUp} disabled={locked || i <= kept} onClick={() => move(i, i - 1)} />
                  <IconButton label={`Move "${item.text}" down`} icon={ArrowDown} disabled={locked || i === order.length - 1} onClick={() => move(i, i + 1)} />
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <p aria-live="polite" className="sr-only">
        {moved}
      </p>
      {!r && <CheckButton ready={isReady(step, draft)} sending={sending} onClick={() => onCheck()} />}
    </>
  );
}

export function MatchStep({ step, draft, setDraft, locked, sending, onCheck, missed }: StepProps<"match_pairs">) {
  const p = step.public;
  const r = step.reveal;
  const [active, setActive] = useState<string | null>(null);
  const kept = r ? [] : (missed?.kept?.pairs ?? []);
  const right = new Map(p.right.map((x) => [x.id, x]));
  const pairs = r ? r.pairs : draft.pairs;
  const used = new Set(Object.values(pairs));
  // The next one still without a partner is the one a tap below fills.
  const target = active ?? p.left.find((l) => !pairs[l.id])?.id ?? null;
  return (
    <>
      <Ask text={p.prompt_md} how={r ? undefined : "Tap what goes with the one that's marked."} />
      <ul className="grid gap-2">
        {p.left.map((l) => {
          const rid = pairs[l.id];
          const stays = kept.includes(l.id);
          const on = !r && target === l.id;
          return (
            <li key={l.id} className="grid grid-cols-2 items-stretch gap-2">
              <button type="button" className="sc-opt !min-h-[52px] !py-2.5" data-on={on ? "" : undefined} disabled={locked || stays} aria-pressed={on} onClick={() => setActive(l.id)}>
                <Md text={l.text} line />
              </button>
              {rid ? (
                <button
                  type="button"
                  className="sc-opt study-pop flex items-center justify-between gap-2 !min-h-[52px] !py-2.5"
                  data-yes={r ? "" : undefined}
                  disabled={locked || stays}
                  aria-label={r || stays ? undefined : `${l.text} goes with ${right.get(rid)?.text}. Tap to take it back.`}
                  onClick={() => {
                    setDraft({ ...draft, pairs: clearPair(draft.pairs, l.id) });
                    setActive(l.id);
                  }}
                >
                  <Md text={right.get(rid)?.text ?? ""} line />
                  {stays && <Check aria-hidden className="h-5 w-5 shrink-0 text-[var(--success)]" />}
                </button>
              ) : (
                <span aria-hidden className={cn("rounded-2xl border border-dashed", on ? "border-[var(--text)]" : "border-[var(--border)]")} />
              )}
            </li>
          );
        })}
      </ul>
      {!r && (
        <>
          <div role="group" aria-label="Goes with" className="sw-bank mt-6">
            {p.right.map((x) => (
              <button
                key={x.id}
                type="button"
                className="sw-tile"
                data-used={used.has(x.id) ? "" : undefined}
                disabled={locked || !target}
                onClick={() => {
                  if (!target) return;
                  tick({});
                  setDraft({ ...draft, pairs: setPair(draft.pairs, target, x.id) });
                  setActive(null);
                }}
              >
                <Md text={x.text} line />
              </button>
            ))}
          </div>
          <CheckButton ready={isReady(step, draft)} sending={sending} onClick={() => onCheck()} />
        </>
      )}
    </>
  );
}

export function SentenceStep({ step, draft, setDraft, locked, sending, onCheck, missed }: StepProps<"build_sentence">) {
  const p = step.public;
  const r = step.reveal;
  const text = new Map(p.tiles.map((t) => [t.id, t.text]));
  const kept = r ? 0 : ((missed?.kept?.first ?? 0) as number);
  const right = step.grade?.outcome === "correct";
  const lang = p.lang || undefined;
  const put = (id: string) => {
    tick({});
    setDraft({ ...draft, tiles: [...draft.tiles, id] });
  };
  return (
    <>
      <Ask text={p.prompt_md} how={r ? undefined : "Tap the words in order."} />
      <div className="sw-line" data-won={r ? "" : undefined} role="group" aria-label="Your sentence" lang={lang}>
        {r && !right
          ? r.right[0].map((w, i) => (
              <span key={i} className="sw-tile grid place-items-center">
                {w}
              </span>
            ))
          : draft.tiles.map((id, i) => (
              <button key={id} type="button" className="sw-tile" data-kept={i < kept ? "" : undefined} disabled={locked || i < kept} aria-label={r ? undefined : `${text.get(id)}, take it back`} onClick={() => setDraft({ ...draft, tiles: draft.tiles.filter((x) => x !== id) })}>
                {text.get(id)}
              </button>
            ))}
      </div>
      {r ? (
        <ReadAloud text={right ? draft.tiles.map((t) => text.get(t)).join(" ") : r.answer} speakKey={step.id} auto={false} label="Listen" />
      ) : (
        <>
          <div className="sw-bank" role="group" aria-label="Words" lang={lang}>
            {p.tiles.map((t) => (
              <button key={t.id} type="button" className="sw-tile" data-used={draft.tiles.includes(t.id) ? "" : undefined} aria-hidden={draft.tiles.includes(t.id) || undefined} disabled={locked || draft.tiles.includes(t.id)} onClick={() => put(t.id)}>
                {t.text}
              </button>
            ))}
          </div>
          <CheckButton ready={isReady(step, draft) && draft.tiles.length > kept} sending={sending} onClick={() => onCheck()} />
        </>
      )}
    </>
  );
}
