/**
 * Under the plus: your latest photos from Promptly, one tap each, and what
 * else can go into a message. It slides up in the keyboard's place.
 */
import { useQuery } from "@tanstack/react-query";
import { Play } from "lucide-react";
import type { ComponentType } from "react";

import { photosApi, type PhotoItem } from "@/api/photos";
import { Skeleton } from "@/components/shared/Skeleton";

export interface TrayAction {
  label: string;
  icon: ComponentType<{ className?: string }>;
  run: () => void;
}

const MOST = 10;
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long" });

export function Tray({ open, actions, chosen, onChosen, strip: photosToo = true }: { open: boolean; actions: TrayAction[]; chosen: PhotoItem[]; onChosen: (p: PhotoItem[]) => void; strip?: boolean }) {
  const q = useQuery({ queryKey: ["rooms", "own-photos"], queryFn: () => photosApi.timeline({ view: "all", limit: 30 }), enabled: open && photosToo, staleTime: 60_000 });
  const photos = (q.data?.items ?? []).filter((p) => p.thumb && p.mine !== false);
  const strip = photosToo && (q.isLoading || photos.length > 0);
  const toggle = (p: PhotoItem) => onChosen(chosen.some((x) => x.id === p.id) ? chosen.filter((x) => x.id !== p.id) : chosen.length < MOST ? [...chosen, p] : chosen);
  return (
    <div className="rm-tray" data-open={open || undefined} data-strip={strip || undefined} role="group" aria-label="Add to your message" {...(open ? {} : ({ inert: "" } as object))}>
      <div className="rm-tray-in">
        {strip && (
          <div className="rm-tray-photos" role="group" aria-label="Your latest photos">
            {q.isLoading && [1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-[92px] w-[92px] shrink-0 !rounded-[14px]" />)}
            {photos.map((p, i) => {
              const at = chosen.findIndex((x) => x.id === p.id);
              return (
                <button key={p.id} type="button" aria-pressed={at >= 0} aria-label={`${p.kind === "video" ? "Video" : "Photo"} ${i + 1}, ${day(p.taken_local)}`} onClick={() => toggle(p)}>
                  <img src={p.thumb!} alt="" loading="lazy" decoding="async" draggable={false} />
                  {p.kind === "video" && <Play className="rm-play" aria-hidden />}
                  <i aria-hidden>{at >= 0 ? at + 1 : ""}</i>
                </button>
              );
            })}
          </div>
        )}
        <div className="rm-tray-grid">
          {actions.map((a) => (
            <button key={a.label} type="button" onClick={a.run}>
              <a.icon aria-hidden />
              {a.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
