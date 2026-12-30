import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";

import type { TodayHome } from "@/api/home";
import { Dialog } from "@/components/shared/Dialog";
import { Segmented } from "@/components/shared/Segmented";
import { Skeleton } from "@/components/shared/Skeleton";

import { DoProvider } from "../act";
import { AddWidgetSheet } from "../board/AddWidgetSheet";
import type { Widget } from "../board/layout";
import "../home.css";
import { homesQuery, useLive } from "../live";
import { entryOf, MOST_ON_TODAY } from "./onToday";

const nothing = () => undefined;

/** The gallery of a home's cards, for Today. */
export default function AddFromHome({ open, list, onChange, onClose }: { open: boolean; list: TodayHome[]; onChange: (list: TodayHome[]) => void; onClose: () => void }) {
  const { data: homes, isError } = useQuery({ ...homesQuery, enabled: open });
  const [picked, setPicked] = useState<string | null>(null);
  const home = homes?.find((h) => h.id === picked) ?? homes?.find((h) => h.entities.length > 0) ?? homes?.[0] ?? null;
  useLive(open ? home : null);
  if (home && home.entities.length > 0)
    return (
      <DoProvider home={home} open={nothing} room={nothing}>
        <AddWidgetSheet
          open={open}
          title="From your home"
          above={homes && homes.length > 1 ? <Segmented label="Which home" size="sm" value={home.id} onChange={setPicked} options={homes.map((h) => ({ value: h.id, label: h.name }))} /> : undefined}
          home={home}
          widgets={list.filter((t) => t.home === home.id).map((t) => ({ ...t.widget, id: t.id }) as Widget)}
          editing={null}
          full={list.length >= MOST_ON_TODAY}
          today
          onClose={onClose}
          onAdd={(w) => onChange([...list, entryOf(home.id, w, list.map((t) => t.id))])}
          onTakeOff={(id) => onChange(list.filter((t) => t.id !== id))}
          onChange={nothing}
        />
      </DoProvider>
    );
  return (
    <Dialog open={open} onClose={onClose} title="From your home" size="sm">
      <div className="hm pb-2">
        {homes ? (
          <p className="hm-muted">
            {home && home.boxes.length > 0 ? "Your home can't be reached right now. Try again in a moment." : <>Connect your Home Assistant first, in <Link to="/home" className="font-medium text-[var(--text)] underline underline-offset-2">Home</Link>. Then its lights, rooms and temperatures can go on your board.</>}
          </p>
        ) : isError ? (
          <p role="alert" className="hm-muted">Couldn't load your home. Try again in a moment.</p>
        ) : (
          <Skeleton className="h-24 w-full !rounded-[24px]" />
        )}
      </div>
    </Dialog>
  );
}
