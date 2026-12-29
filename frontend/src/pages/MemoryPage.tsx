import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookImage, Play, Send, EyeOff, UserRoundX } from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";

import { usePhotosPath } from "@/components/photos/photosPath";
import { memoriesApi } from "@/api/memories";
import { porchApi } from "@/api/porch";
import type { PhotoItem } from "@/api/photos";
import { PhotoTile } from "@/components/photos/PhotoTile";
import { PhotoViewer } from "@/components/photos/PhotoViewer";
import { PageHeader } from "@/components/shared/PageHeader";
import { justify } from "@/lib/justify";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { SkeletonTileGrid } from "@/components/shared/Skeleton";

/** One memory (PH-5): its photos, played from the start or opened one by
 *  one; kept as an album, or put away. */
export function MemoryPage() {
  const photosPath = usePhotosPath();
  const { memoryId = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ["photo-memory", memoryId], queryFn: () => memoriesApi.get(memoryId) });
  const items = useMemo(() => data?.items ?? [], [data]);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!box) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(box);
    return () => ro.disconnect();
  }, [box]);
  const rows = useMemo(
    () => justify(items.map((p) => ({ aspect: p.width && p.height ? p.width / p.height : null })), { width, targetHeight: width < 640 ? 110 : 200, gap: 4 }),
    [items, width],
  );
  const [viewing, setViewing] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  // "Share this memory" to Porch, for people Porch is on for (WP-P1.4).
  const { data: porch } = useQuery({ queryKey: ["porch", "available"], queryFn: porchApi.available, staleTime: 5 * 60_000 });

  const away = async (act: () => Promise<void>, done: string) => {
    try {
      await act();
      toast.success(done);
      void qc.invalidateQueries({ queryKey: ["photo-memories"] });
      navigate(photosPath());
    } catch (e) {
      toast.error(apiErrorMessage(e, "That didn't work."));
    }
  };

  if (error) return <p className="p-6 text-sm text-[var(--text-muted)]">This memory isn't there any more.</p>;
  if (!data) return <SkeletonTileGrid count={12} className="p-6" label="Loading the memory" />;
  const name = data.kind === "together" ? data.title.replace(/^You & /, "") : data.kind === "first_year" ? data.title.replace(/[’']s? first year$/, "") : null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title={data.title}
        aside={data.subtitle}
        onBack={() => navigate(photosPath())}
        backLabel="Back to Photos"
        more={[
          {
            label: "Save as album",
            icon: BookImage,
            onSelect: async () => {
          try {
            const a = await memoriesApi.saveAsAlbum(memoryId);
            void qc.invalidateQueries({ queryKey: ["albums"] });
            navigate(photosPath(`/albums/${a.id}`));
          } catch (e) {
            toast.error(apiErrorMessage(e, "Couldn't make the album."));
          }
        },
          },
          porch && items.some((p) => p.mine !== false) && { label: "Share to Porch", icon: Send, onSelect: () => navigate(`/porch/new?memory=${encodeURIComponent(memoryId)}`) },
          { type: "divider" },
          { label: "Don't show this memory", icon: EyeOff, onSelect: () => void away(() => memoriesApi.dismiss(memoryId), "You won't see this memory again.") },
          !!data.person_id && {
            label: `Don't show memories of ${name || "them"}`,
            icon: UserRoundX,
            onSelect: () => void away(() => memoriesApi.hidePerson(memoryId), `No more memories of ${name || "them"}. Undo it from Faces.`),
          },
        ]}
        action={{
          label: "Play",
          icon: Play,
          disabled: !items.length,
          onClick: () => {
            setPlaying(true);
            setViewing(items[0]?.id ?? null);
          },
        }}
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-2 sm:p-4">
        <div ref={setBox} aria-label="Memory photos" className="flex flex-col gap-1">
          {items.length === 0 ? (
            <p className="p-8 text-center text-sm text-[var(--text-muted)]">Its photos aren't in your library any more.</p>
          ) : (
            rows.map((r, ri) => (
              <div key={ri} className="flex gap-1" style={{ height: r.height }}>
                {r.items.map((idx, k) => {
                  const p = items[idx];
                  return (
                    <PhotoTile key={p.id} photo={p} width={r.widths[k]} height={r.height}
                      onOpen={(ph: PhotoItem) => {
                      setPlaying(false);
                      setViewing(ph.id);
                    }} />
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>
      {viewing && (
        <PhotoViewer items={items} startId={viewing} slideshow={playing} loadMore={async () => []} onClose={() => setViewing(null)}
          onChanged={() => void qc.invalidateQueries({ queryKey: ["photo-memory", memoryId] })} />
      )}
    </div>
  );
}
