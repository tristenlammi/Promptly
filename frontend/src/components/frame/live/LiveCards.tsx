import { useMemo, useRef } from "react";

import { Popover } from "@/components/shared/Popover";
import { cn } from "@/utils/cn";

import { useFrame } from "../dockState";
import { actionClass, LiveCard, runAction, TONE_CLASS } from "./LiveCard";
import { sortCards, useLiveStore } from "./store";
import type { LiveCardData } from "./types";

export function useLiveCards(): LiveCardData[] {
  const byFeed = useLiveStore((s) => s.byFeed);
  return useMemo(() => sortCards(byFeed), [byFeed]);
}

/**
 * "Happening now", in the dock: the call you're in, uploads, what's up next.
 * It shows the most important one with its quick buttons (Mute, Leave), and
 * all of them when it's pressed. Nothing at all when nothing is happening.
 */
export function LivePill({ cards, small }: { cards: LiveCardData[]; small?: boolean }) {
  const open = useFrame((s) => s.panel === "live");
  const set = useFrame((s) => s.open);
  const box = useRef<HTMLDivElement>(null);
  const top = cards[0];
  if (!top) return null;
  const Icon = top.icon;
  const more = cards.length - 1;
  const name = `Happening now: ${top.detail ? `${top.title}, ${top.detail}` : top.title}${more ? ` and ${more} more` : ""}`;
  const quick = small ? [] : (top.actions?.filter((a) => a.quick) ?? []);
  return (
    <>
      <div ref={box} className={small ? "relative flex-none" : "dock-live"} data-testid="live-pill">
        <button
          type="button"
          onClick={() => set(open ? null : "live")}
          aria-label={name}
          title={small ? undefined : name}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={small ? "dk" : "dock-live-open"}
        >
          <span className={cn(small ? "dk-face" : "grid h-7 w-7 flex-none place-items-center rounded-[9px]", TONE_CLASS[top.tone ?? "plain"])}>
            <Icon className={small ? "h-[21px] w-[21px]" : "h-4 w-4"} aria-hidden />
          </span>
          {!small && (
            <span className="min-w-0 truncate text-[13px] font-medium">
              {top.title}
              {more > 0 && <span className="ui-small ml-1.5 font-normal">+{more}</span>}
            </span>
          )}
        </button>
        {quick.map((a) => {
          const ActionIcon = a.icon;
          return (
            <button key={a.id} type="button" onClick={() => runAction(top, a)} title={a.label} aria-label={a.label} aria-pressed={a.pressed} className={cn(actionClass(a), "mr-1")}>
              <ActionIcon className="h-4 w-4" aria-hidden />
            </button>
          );
        })}
      </div>
      <Popover open={open} onClose={() => set(null)} anchor={box.current} placement="top-start" offset={18} role="dialog" aria-label="Happening now" className="flex w-80 max-w-[calc(100vw-24px)] flex-col gap-1.5 overflow-y-auto p-2">
        {cards.map((card) => (
          <LiveCard key={card.id} card={card} onOpened={() => set(null)} />
        ))}
      </Popover>
    </>
  );
}
