import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { MapPin } from "lucide-react";
import { Link, useParams, useNavigate } from "react-router-dom";

import { usePhotosPath } from "@/components/photos/photosPath";
import { photosApi, type PhotoItem } from "@/api/photos";
import { CardGridSkeleton } from "@/components/photos/PhotoSkeletons";
import { PhotoTile } from "@/components/photos/PhotoTile";
import { PhotoViewer } from "@/components/photos/PhotoViewer";
import { Button } from "@/components/shared/Button";
import { EmptyState } from "@/components/shared/EmptyState";
import { PageHeader } from "@/components/shared/PageHeader";
import { Segmented } from "@/components/shared/Segmented";
import { justify } from "@/lib/justify";
import { apiErrorMessage } from "@/utils/apiError";

/** Places (PH-5): the countries your photos were taken in, then a
 *  country's towns, then the photos taken there — most photos first. */
export function PhotoPlacesPage() {
  const { country, placeId } = useParams();
  if (country && placeId) return <PlacePhotos country={country} placeId={Number(placeId)} />;
  return <PlaceList country={country} />;
}

/** The places as a list, or on the map. */
export function PlacesSwitch({ on, aside }: { on: "list" | "map"; aside?: string }) {
  const photosPath = usePhotosPath();
  const navigate = useNavigate();
  return (
    <div className="flex items-center gap-3 px-4 pb-2">
      <Segmented
        tabs
        size="sm"
        label="Places as"
        value={on}
        onChange={(v) => navigate(photosPath(v === "map" ? "/map" : "/places"))}
        options={[
          { value: "list", label: "List" },
          { value: "map", label: "Map" },
        ]}
      />
      {aside && <span className="ui-small">{aside}</span>}
    </div>
  );
}

function PlaceList({ country }: { country?: string }) {
  const photosPath = usePhotosPath();
  const navigate = useNavigate();
  const { data, isLoading, error } = useQuery({ queryKey: ["photo-places", country ?? ""], queryFn: () => photosApi.places(country) });
  const cards = country
    ? (data?.places ?? []).map((p) => ({ key: String(p.id), to: photosPath(`/places/${country}/${p.id}`), name: p.name, sub: p.admin1, count: p.count, cover: p.cover }))
    : (data?.countries ?? []).map((c) => ({ key: c.code, to: photosPath(`/places/${c.code}`), name: c.name, sub: null, count: c.count, cover: c.cover }));
  return (
    <div className="flex h-full min-h-0 flex-col">
      {country ? (
        <PageHeader title={data?.country?.name ?? ""} onBack={() => navigate(photosPath("/places"))} backLabel="Back to places" />
      ) : (
        <PlacesSwitch on="list" />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {isLoading ? (
          <CardGridSkeleton label="Loading places" />
        ) : error ? (
          <p role="alert" className="text-sm text-[var(--text-muted)]">{apiErrorMessage(error, "Couldn't load your places.")}</p>
        ) : !cards.length ? (
          <EmptyState icon={<MapPin className="h-5 w-5" />} title="No places yet" description="Photos that know where they were taken show up here, by country and town." />
        ) : (
          <ul aria-label={country ? "Towns" : "Countries"} className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
            {cards.map((c) => (
              <li key={c.key}>
                <Link to={c.to} className="group block">
                  <div className="aspect-square overflow-hidden rounded-lg bg-[var(--hover)] transition group-hover:opacity-90">
                    {c.cover?.thumb && <img src={c.cover.thumb} alt="" className="h-full w-full object-cover" loading="lazy" />}
                  </div>
                  <p className="mt-1.5 truncate text-sm font-medium text-[var(--text)]">{c.name}</p>
                  <p className="truncate text-xs text-[var(--text-muted)]">
                    {c.count.toLocaleString()} {c.count === 1 ? "photo" : "photos"}
                    {c.sub ? `, ${c.sub}` : ""}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function PlacePhotos({ country, placeId }: { country: string; placeId: number }) {
  const photosPath = usePhotosPath();
  const navigate = useNavigate();
  const { data: towns } = useQuery({ queryKey: ["photo-places", country], queryFn: () => photosApi.places(country) });
  const town = towns?.places?.find((p) => p.id === placeId);
  const pages = useInfiniteQuery({
    queryKey: ["photo-places", country, placeId, "items"],
    queryFn: ({ pageParam }) => photosApi.timeline({ view: "all", before: pageParam, place: placeId, limit: 150 }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
  });
  const items = useMemo(() => pages.data?.pages.flatMap((p) => p.items) ?? [], [pages.data]);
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
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title={town?.name ?? "Photos"}
        aside={[town?.admin1, towns?.country?.name].filter(Boolean).join(", ")}
        onBack={() => navigate(photosPath(`/places/${country}`))}
        backLabel={`Back to ${towns?.country?.name ?? "the country"}`}
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-2 sm:p-4">
        <div ref={setBox} aria-label="Photos taken here" className="flex flex-col gap-1">
          {rows.map((r, ri) => (
            <div key={ri} className="flex gap-1" style={{ height: r.height }}>
              {r.items.map((idx, k) => {
                const p = items[idx];
                return (
                  <PhotoTile key={p.id} photo={p} width={r.widths[k]} height={r.height}
                    onOpen={(ph: PhotoItem) => setViewing(ph.id)} />
                );
              })}
            </div>
          ))}
        </div>
        {pages.hasNextPage && (
          <div className="mt-4 flex justify-center">
            <Button size="sm" variant="secondary" onClick={() => void pages.fetchNextPage()} loading={pages.isFetchingNextPage}>
              Show more
            </Button>
          </div>
        )}
      </div>
      {viewing && (
        <PhotoViewer
          items={items}
          startId={viewing}
          loadMore={async (dir) => {
            if (dir !== 1 || !pages.hasNextPage) return [];
            const got = await pages.fetchNextPage();
            return got.data?.pages.at(-1)?.items ?? [];
          }}
          onClose={() => setViewing(null)}
          onChanged={() => void pages.refetch()}
        />
      )}
    </div>
  );
}
