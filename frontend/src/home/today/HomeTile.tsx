import { useQuery } from "@tanstack/react-query";

import type { TodayHome } from "@/api/home";
import { Skeleton } from "@/components/shared/Skeleton";

import { HomeCard } from "../board/cards";
import type { Widget } from "../board/layout";
import "../home.css";
import { homesQuery, useLive } from "../live";
import { Windows } from "../Windows";

/** One card of a home, on Today: the same as on the Home page, and it opens the same windows, here. */
export default function HomeTile({ it, size, onRemove }: { it: TodayHome; size: { px: number; h: number }; onRemove: () => void }) {
  const { data: homes, isError, refetch } = useQuery(homesQuery);
  const home = homes?.find((h) => h.id === it.home) ?? null;
  useLive(home);
  const w = it.widget as Widget;
  if (home)
    return (
      <Windows home={home}>
        <div className="hm h-full min-w-0">
          {home.entities.length === 0 && w.type !== "automations" ? <Quiet name={w.title} says={home.boxes.length === 0 ? "Your home isn't connected now." : "Your home can't be reached right now."} /> : <HomeCard home={home} w={w} size={size} onRemove={onRemove} />}
        </div>
      </Windows>
    );
  if (homes)
    return (
      <div className="hm h-full min-w-0">
        <Quiet name={w.title} says="You're not in this home any more." act={{ words: "Take off", run: onRemove }} />
      </div>
    );
  if (isError)
    return (
      <div className="hm h-full min-w-0">
        <Quiet name={w.title} says="Couldn't load your home." act={{ words: "Try again", run: () => void refetch() }} />
      </div>
    );
  return <Skeleton className="h-full w-full !rounded-[24px]" />;
}

function Quiet({ name, says, act }: { name?: string; says: string; act?: { words: string; run: () => void } }) {
  return (
    <div className="hm-tile hm-card">
      <div className="hm-tx"><b>{name || "Your home"}</b><span className="!whitespace-normal">{says}</span></div>
      {act && <button type="button" className="hm-btn hm-up mt-auto self-start !min-h-10" onClick={act.run}>{act.words}</button>}
    </div>
  );
}
