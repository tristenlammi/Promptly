import { lazy, Suspense, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { House } from "lucide-react";

import { homeApi, type TodayHome } from "@/api/home";
import type { BoardTile } from "@/components/board/Board";
import { Skeleton } from "@/components/shared/Skeleton";

import { limitsOf, startOf } from "../board/sizes";

/**
 * A home's cards on Today, for its board: which they are and how large. What
 * draws them (and the home itself) is only fetched for who has one there.
 */

const HomeTile = lazy(() => import("./HomeTile"));
const AddFromHome = lazy(() => import("./AddFromHome"));

const WORDS: Partial<Record<TodayHome["widget"]["type"], string>> = { room: "A room", scenes: "Scenes", group: "Group", music: "Music", lights: "Lights", doors: "Doors and locks", batteries: "Batteries", automations: "Home automations" };

/** Half rows, in pixels: the gap below the last one isn't part of it. */
export const highOf = (h: number) => h * 84 - 14;

export function homeTiles(list: TodayHome[], onRemove: (id: string) => void): BoardTile[] {
  return list.map((it): BoardTile => {
    const { w, h, phone } = startOf(it.widget, it.widget.type === "scenes" ? 4 : (it.widget.items?.length ?? 2));
    return {
      key: it.id,
      label: it.widget.title || WORDS[it.widget.type] || "From your home",
      w,
      h,
      phone,
      full: phone.w === 2,
      limits: limitsOf(it.widget),
      body: (room) => {
        // On a phone nobody arranged a tile is as high as what is in it; these say how high that is.
        const high = room.phone && !room.set ? phone.h : room.h;
        return (
          <div className="min-w-0" style={{ height: room.phone && !room.set ? highOf(high) : "100%" }}>
            <Suspense fallback={<Skeleton className="h-full w-full !rounded-[24px]" />}>
              <HomeTile it={it} size={{ px: room.px, h: high }} onRemove={() => onRemove(it.id)} />
            </Suspense>
          </div>
        );
      },
    };
  });
}

/** In Today's Customise: choose a card from a home. Not there where Promptly Home isn't on. */
export function FromHome({ list, onChange }: { list: TodayHome[]; onChange: (list: TodayHome[]) => void }) {
  const { data: on } = useQuery({ queryKey: ["home", "available"], queryFn: homeApi.available, staleTime: 5 * 60_000 });
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState(false);
  if (!on) return null;
  return (
    <>
      <button type="button" className="ui-chip" aria-haspopup="dialog" onClick={() => { setAsked(true); setOpen(true); }}>
        <House className="h-3.5 w-3.5" />
        From your home
      </button>
      {asked && (
        <Suspense fallback={null}>
          <AddFromHome open={open} list={list} onChange={onChange} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}
