import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronRight, Contact, Images, MapPin, Navigation, Plane, X } from "lucide-react";

import { placesApi, type Place, type PlaceSource } from "@/api/places";
import { ClusterMap, type MapPick } from "@/components/maps/ClusterMap";
import { Button } from "@/components/shared/Button";
import { Chip } from "@/components/shared/Chip";
import { EmptyState } from "@/components/shared/EmptyState";
import { PageHeader } from "@/components/shared/PageHeader";
import { Skeleton } from "@/components/shared/Skeleton";
import { useIsMobile } from "@/hooks/useIsMobile";
import { mapsPinLink } from "@/maps/links";
import { useMapsReady } from "@/maps/useMapsReady";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

/**
 * Places — where things are, across Promptly: trip stops, where your photos
 * were taken, event locations and contact addresses, grouped by town, each
 * linking back into its app. Matched offline (GeoNames); free-text places
 * that couldn't be matched are in the list but not on the map.
 */

const SOURCES: { key: PlaceSource; label: string; icon: typeof Plane }[] = [
  { key: "trip", label: "Trips", icon: Plane },
  { key: "photos", label: "Photos", icon: Images },
  { key: "event", label: "Events", icon: CalendarDays },
  { key: "contact", label: "Contacts", icon: Contact },
];
const ICON: Record<string, typeof Plane> = { trip: Plane, photos: Images, event: CalendarDays, contact: Contact };

function shortDate(when: string | null): string {
  if (!when) return "";
  const d = new Date(when.length <= 10 ? `${when}T12:00:00` : when);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
}

export function PlacesPage() {
  const { data, isLoading, error } = useQuery({ queryKey: ["places"], queryFn: placesApi.get, staleTime: 60_000 });
  const [only, setOnly] = useState<PlaceSource | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [picked, setPicked] = useState<MapPick | null>(null);
  const [focus, setFocus] = useState<{ lat: number; lon: number } | null>(null);
  const [view, setView] = useState<"list" | "map">("list");
  const mapsReady = useMapsReady();
  const phone = useIsMobile();

  const places = useMemo(
    () => (data?.places ?? []).filter((p) => !only || p.counts[only] > 0),
    [data, only],
  );
  const points = useMemo(
    () => places.filter((p) => p.lat != null && p.lon != null).map((p) => ({ id: p.key, lat: p.lat!, lon: p.lon!, weight: p.total })),
    [places],
  );
  const shown = picked ? places.filter((p) => picked.ids.includes(p.key)) : places;
  const unmapped = places.filter((p) => p.lat == null).length;

  const choose = (p: Place) => {
    setOpen((cur) => (cur === p.key ? null : p.key));
    if (p.lat != null && p.lon != null) setFocus({ lat: p.lat, lon: p.lon });
  };

  return (
    <>
      <PageHeader<"list" | "map">
        title="Places"
        aside={data ? `${data.places.length} ${data.places.length === 1 ? "place" : "places"}` : undefined}
        sections={
          phone
            ? [
                { value: "list", label: "List" },
                { value: "map", label: "Map" },
              ]
            : undefined
        }
        section={view}
        onSection={setView}
      />
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div className={cn("flex min-h-0 flex-col border-[var(--border)] md:w-[23rem] md:shrink-0", view === "map" && "hidden md:flex", "flex-1 md:flex-none")}>
          <div role="group" aria-label="What to show" className="flex gap-1.5 overflow-x-auto px-4 pb-2 [scrollbar-width:none]">
            <Chip active={!only} onClick={() => setOnly(null)}>
              All
            </Chip>
            {SOURCES.map((s) => (
              <Chip key={s.key} active={only === s.key} onClick={() => setOnly(only === s.key ? null : s.key)}>
                {s.label}
              </Chip>
            ))}
          </div>
          {picked && (
            <div className="flex items-center gap-2 mx-4 mb-2 rounded-[var(--r-box)] bg-[var(--well)] px-3 py-1.5 text-sm text-[var(--text-muted)]">
              <span className="flex-1">
                {shown.length} {shown.length === 1 ? "place" : "places"} on the map spot you picked
              </span>
              {picked.zoomTo && (
                <button type="button" onClick={picked.zoomTo} className="rounded px-1.5 py-0.5 hover:bg-[var(--hover)]">
                  Zoom in
                </button>
              )}
              <button type="button" aria-label="Show all places" onClick={() => setPicked(null)} className="rounded p-0.5 hover:bg-[var(--hover)]">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {isLoading ? (
              <div className="space-y-2 p-3">
                {Array.from({ length: 6 }).map((_, i) => (
                  <Skeleton key={i} className="h-14 w-full" />
                ))}
              </div>
            ) : error ? (
              <p role="alert" className="p-6 text-sm text-[var(--text-muted)]">
                {apiErrorMessage(error, "Couldn't load your places.")}
              </p>
            ) : !shown.length ? (
              only || picked ? (
                <EmptyState
                  icon={<MapPin className="h-5 w-5" />}
                  title={picked ? "Nothing at that spot" : `No places from ${SOURCES.find((s) => s.key === only)?.label ?? "this"} yet`}
                  description={picked ? "Pick another spot on the map, or go back to all of your places." : "Your other places are still here."}
                  action={
                    <Button
                      variant="primary"
                      onClick={() => {
                        setOnly(null);
                        setPicked(null);
                      }}
                    >
                      Show all places
                    </Button>
                  }
                />
              ) : (
                <EmptyState
                  icon={<MapPin className="h-5 w-5" />}
                  title="No places yet"
                  description="Trips with destinations, photos with a location, events with a place and contacts with an address show up here."
                />
              )
            ) : (
              <ul className="px-2">
                {shown.map((p) => (
                  <PlaceRow key={p.key} place={p} open={open === p.key} onToggle={() => choose(p)} mapsReady={mapsReady} />
                ))}
              </ul>
            )}
            {data && (
              <p className="px-3 py-3 text-xs text-[var(--text-muted)]">
                {unmapped ? `${unmapped} ${unmapped === 1 ? "place isn't" : "places aren't"} on the map, because Promptly couldn't tell where it is. ` : ""}
                {data.attribution ?? (data.gazetteer ? "" : "Town names load the first time Photos needs them. Until then only pinned places are on the map.")}
              </p>
            )}
          </div>
        </div>
        <div className={cn("relative min-h-[16rem] flex-1", view === "list" && "hidden md:block")}>
          <div className="absolute inset-0">
            {data && (
              <ClusterMap
                points={points}
                basemap={data.basemap}
                focus={focus}
                label="Map of your places"
                onPick={(pick) => {
                  setPicked(pick);
                  setView("list");
                  if (pick.ids.length === 1) setOpen(pick.ids[0]);
                }}
              />
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function PlaceRow({ place: p, open, onToggle, mapsReady }: { place: Place; open: boolean; onToggle: () => void; mapsReady: boolean }) {
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={onToggle} className={cn("flex min-h-11 w-full items-center gap-3 rounded-[var(--r-row)] px-3 py-2 text-left hover:bg-[var(--hover)]", open && "bg-[var(--active)]")}>
        <MapPin className={"h-4 w-4 shrink-0 text-[var(--text-muted)]"} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-[var(--text)]">{p.name}</span>
          {p.sub && <span className="block truncate text-xs text-[var(--text-muted)]">{p.sub}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-2 text-xs text-[var(--text-muted)]">
          {SOURCES.filter((s) => p.counts[s.key] > 0).map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1" title={`${s.label}: ${p.counts[s.key]}`}>
              <s.icon className="h-3.5 w-3.5" aria-hidden />
              <span className="sr-only">{s.label} </span>
              {p.counts[s.key]}
            </span>
          ))}
        </span>
      </button>
      {open && (
        <ul className="pb-2">
          {mapsReady && p.lat != null && p.lon != null && (
            <li>
              <Link to={mapsPinLink(p.lat, p.lon, p.name)} className="flex min-h-10 items-center gap-2.5 px-3 py-1.5 pl-10 hover:bg-[var(--hover)] md:min-h-0">
                <Navigation className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                <span className="min-w-0 flex-1 truncate text-sm">Open in Maps</span>
                <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              </Link>
            </li>
          )}
          {p.photos && (
            <li>
              <Link to={p.photos.url} className="flex items-center gap-2.5 px-3 py-1.5 pl-10 hover:bg-[var(--hover)]">
                <Images className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                <span className="min-w-0 flex-1 truncate text-sm">
                  {p.photos.count} {p.photos.count === 1 ? "photo" : "photos"}
                </span>
                <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              </Link>
            </li>
          )}
          {p.items.map((m, i) => {
            const Icon = ICON[m.source] ?? MapPin;
            return (
              <li key={`${m.url}-${i}`}>
                <Link to={m.url} className="flex items-center gap-2.5 px-3 py-1.5 pl-10 hover:bg-[var(--hover)]">
                  <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{m.title}</span>
                    <span className="block truncate text-xs text-[var(--text-muted)]">
                      {[m.detail, shortDate(m.when), m.place && m.place !== m.title ? m.place : ""].filter(Boolean).join(", ")}
                    </span>
                  </span>
                  <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                </Link>
              </li>
            );
          })}
          {p.more > 0 && <li className="px-3 pl-10 text-xs text-[var(--text-muted)]">and {p.more} more</li>}
        </ul>
      )}
    </li>
  );
}
