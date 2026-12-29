/**
 * Where you are, in a chat: one spot, or live for a while or until you're
 * there. ``LiveCard`` shows somebody on the map while it's on; whoever shares
 * stops it there with one tap, and it's over by itself.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Flag, MapPin, Navigation, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { roomsApi, type LiveMeta, type RoomUser, type SharedPlace } from "@/api/rooms";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { SearchField } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { ListRow } from "@/components/shared/ListRow";
import { mapsApi, type SearchResult } from "@/maps/api";
import { seenWords } from "@/maps/freshness";
import { mapsDirectionsLink, mapsPinLink } from "@/maps/links";
import { useMapsReady } from "@/maps/useMapsReady";
import { hasAndroidCallsApp } from "@/rtc/voice/androidApp";
import { useThemeStore } from "@/store/themeStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { sendMessage } from "../actions";
import { newClientId } from "../format";
import { keptPreview, placePreview } from "../placePreview";
import { useRoomsStore } from "../store";
import { isLive, MY_LIVE_KEY, whereAmI, whyNot, type Fix } from "../whereabouts";
import { useDebounced } from "./Search";
import { UserAvatar } from "./ui";

/** A still picture of this server's own map around a place, once it's in
 *  view. ``null`` where P Maps isn't set up: the card is the same without. */
function useMapPicture(lat: number | undefined, lon: number | undefined): { box: React.RefObject<HTMLDivElement>; img: string | null; hasMap: boolean } {
  const theme = useThemeStore((s) => s.resolved());
  const { data: config } = useQuery({ queryKey: ["maps-config"], queryFn: mapsApi.config, staleTime: 3_600_000, retry: false });
  const basemap = config?.ready ? config.basemap : null;
  const box = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  const [img, setImg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el || seen) return;
    if (typeof IntersectionObserver === "undefined") return setSeen(true);
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setSeen(true), { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  useEffect(() => {
    if (lat === undefined || lon === undefined) return;
    const have = keptPreview(theme, lat, lon);
    if (have) setImg(have);
    setFailed(false);
    if (have || !seen || !basemap) return;
    let on = true;
    void placePreview(basemap, theme, lat, lon).then((url) => {
      if (!on) return;
      if (url) setImg(url);
      else setFailed(true);
    });
    return () => {
      on = false;
    };
  }, [seen, basemap, theme, lat, lon]);
  return { box, img, hasMap: !!basemap && !failed };
}

function Pin() {
  return (
    <span className="rm-map-pin" aria-hidden>
      <svg width="30" height="38" viewBox="0 0 30 38">
        <path d="M15 1.5c-7.2 0-13 5.7-13 12.8 0 9.3 10.6 20.2 12.1 21.7a1.3 1.3 0 0 0 1.8 0C17.4 34.5 28 23.6 28 14.3 28 7.2 22.2 1.5 15 1.5Z" fill="var(--accent)" stroke="#fff" strokeWidth="2" />
        <circle cx="15" cy="14.3" r="4.6" fill="#fff" />
      </svg>
    </span>
  );
}

/** A place: a small map with a pin, its name, and the way there. */
export function PlaceCard({ place }: { place: SharedPlace }) {
  const { box, img, hasMap } = useMapPicture(place.lat, place.lon);
  const pin = mapsPinLink(place.lat, place.lon, place.name);
  return (
    <div ref={box} className="rm-card" role="group" aria-label={`Place: ${place.name}`}>
      {hasMap && (
        <Link to={pin} aria-label={`${place.name} on the map`} className="rm-map" draggable={false}>
          {img && <img src={img} alt="" draggable={false} />}
          <Pin />
          {img && <small>© OpenStreetMap</small>}
        </Link>
      )}
      <Link to={pin} className="flex items-start gap-2.5">
        {!hasMap && <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-[var(--text-muted)]" aria-hidden />}
        <span className="min-w-0 flex-1">
          <span className="rm-card-title line-clamp-2 block break-words">{place.name}</span>
          {place.address && place.address !== place.name && <span className="ui-small line-clamp-2 block break-words">{place.address}</span>}
        </span>
      </Link>
      <Link to={mapsDirectionsLink(place.lat, place.lon, place.name)} className="ui-btn ui-reach mt-3 w-full" data-variant="secondary">
        <Navigation className="h-4 w-4" aria-hidden /> Show me the way
      </Link>
    </div>
  );
}

/** "12 km to go", "800 m to go". */
export function toGoWords(m: number): string {
  if (m < 150) return "Nearly there";
  return m < 1000 ? `${Math.round(m / 50) * 50} m to go` : `${m < 10_000 ? (m / 1000).toFixed(1) : Math.round(m / 1000)} km to go`;
}

const clockAt = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

export function LiveCard({ messageId, live, own, user, name }: { messageId: string; live: LiveMeta; own: boolean; user: RoomUser | undefined; name: string }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  const on = isLive(live);
  // Over by itself: drawn so without a word from the server.
  useEffect(() => {
    if (!on) return;
    const t = window.setTimeout(() => tick((n) => n + 1), Math.min(Date.parse(live.until) - Date.now() + 500, 2_000_000_000));
    return () => window.clearTimeout(t);
  }, [on, live.until]);
  const q = useQuery({ queryKey: ["rooms", "live", messageId], queryFn: () => roomsApi.liveWhere(messageId), enabled: on, refetchInterval: on ? 15_000 : false, staleTime: 10_000, retry: false });
  const at = on && q.data?.live !== false ? (q.data?.at ?? null) : null;
  const { box, img, hasMap } = useMapPicture(at ? Math.round(at.lat * 500) / 500 : undefined, at ? Math.round(at.lon * 500) / 500 : undefined);

  if (!on || q.data?.live === false) {
    return (
      <div className="rm-card flex items-center gap-3">
        {live.arrived ? <Flag className="h-5 w-5 shrink-0 text-[var(--text-muted)]" aria-hidden /> : <MapPin className="h-5 w-5 shrink-0 text-[var(--text-muted)]" aria-hidden />}
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{live.arrived ? `${own ? "You" : name} got to ${live.to}` : own ? "You shared where you were" : `${name} shared where they were`}</span>
          <span className="ui-small block">{live.arrived ? "Not shared any more" : "This is over"}</span>
        </span>
      </div>
    );
  }
  const stop = async () => {
    setBusy(true);
    try {
      useRoomsStore.getState().upsertMessage(await roomsApi.stopLive(messageId));
      toast.success("Nobody sees where you are any more");
    } catch (err) {
      toast.error(apiErrorMessage(err, "That couldn't be stopped. Try again."));
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: MY_LIVE_KEY });
    }
  };
  const title = own ? "You're sharing where you are" : live.to ? `${name} is on the way to ${live.to}` : `Where ${name} is`;
  const line = [live.to && q.data?.to_go_m !== undefined ? toGoWords(q.data.to_go_m) : null, live.to ? `Until ${own ? "you're" : "they're"} there` : `Until ${clockAt(live.until)}`, own ? "only this chat" : null].filter(Boolean).join(", ");
  return (
    <div ref={box} className="rm-card" role="group" aria-label={title} data-live={messageId}>
      {hasMap && at && (
        <Link to={mapsPinLink(at.lat, at.lon, own ? "You" : name)} aria-label={`${own ? "You" : name} on the map`} className="rm-map" draggable={false}>
          {img && <img src={img} alt="" draggable={false} />}
          <span className="rm-map-face">
            <UserAvatar user={user} size={38} />
          </span>
          {img && <small>© OpenStreetMap</small>}
        </Link>
      )}
      <span className="flex items-center gap-2.5">
        {!(hasMap && at) && <UserAvatar user={user} size={38} />}
        <span className="min-w-0 flex-1">
          <span className="rm-card-title block break-words">{title}</span>
          <span className="ui-small block">{line}</span>
        </span>
      </span>
      {(at || q.data) && <p className="ui-small mt-1">{at ? seenWords(at.age_s, null) : own ? "Waiting for your phone or this page to say where you are" : "Waiting for their phone"}</p>}
      {own ? (
        <Button block className="mt-3" loading={busy} onClick={() => void stop()}>
          Stop sharing
        </Button>
      ) : (
        at && (
          <Link to={mapsPinLink(at.lat, at.lon, name)} className="ui-btn ui-reach mt-3 w-full" data-variant="secondary">
            Open the map
          </Link>
        )
      )}
    </div>
  );
}

/** Always in sight at the top of a chat while you share where you are in it. */
export function LiveBar({ messageId, to, until }: { messageId: string; to: string | null; until: string }) {
  const qc = useQueryClient();
  const stop = async () => {
    try {
      useRoomsStore.getState().upsertMessage(await roomsApi.stopLive(messageId));
      toast.success("Nobody sees where you are any more");
    } catch (err) {
      toast.error(apiErrorMessage(err, "That couldn't be stopped. Try again."));
    }
    void qc.invalidateQueries({ queryKey: MY_LIVE_KEY });
  };
  return (
    <div className="rm-strip" role="status" data-testid="live-bar">
      <Navigation className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden />
      <span className="min-w-0 flex-1 truncate">You're sharing where you are {to ? `until you're at ${to}` : `until ${clockAt(until)}`}</span>
      <Button size="sm" onClick={() => void stop()}>
        Stop
      </Button>
    </div>
  );
}

const LONG: { minutes: number; label: string }[] = [
  { minutes: 15, label: "15 minutes" },
  { minutes: 60, label: "An hour" },
  { minutes: 480, label: "8 hours" },
];

/** The plus button's "Location": this spot, a while, or until you're there. */
export function WhereSheet({ open, onClose, roomId, chatTitle }: { open: boolean; onClose: () => void; roomId: string; chatTitle: string }) {
  const qc = useQueryClient();
  const mapsReady = useMapsReady(open);
  const [busy, setBusy] = useState<string | null>(null);
  const [there, setThere] = useState(false);
  const [q, setQ] = useState("");
  const [here, setHere] = useState<Fix | null>(null);
  const asked = useDebounced(q.trim(), 300);
  const found = useQuery({ queryKey: ["rooms", "where-to", asked], queryFn: ({ signal }) => mapsApi.search(asked, here, signal), enabled: there && asked.length > 1, staleTime: 60_000 });
  useEffect(() => {
    if (!open) return;
    setBusy(null);
    setThere(false);
    setQ("");
  }, [open]);

  const locate = async (what: string): Promise<Fix | null> => {
    setBusy(what);
    try {
      const fix = await whereAmI();
      setHere(fix);
      return fix;
    } catch (err) {
      toast.error(whyNot(err));
      setBusy(null);
      return null;
    }
  };
  const spot = async () => {
    const fix = await locate("spot");
    if (!fix) return;
    const near = mapsReady ? await mapsApi.reverse(fix.lat, fix.lon).catch(() => null) : null;
    void sendMessage(qc, roomId, { body: "", reply_to_id: null, attachments: [], place: { name: near?.name || "Where I am", address: near?.address ?? null, ...fix } });
    onClose();
  };
  const live = async (what: string, body: { minutes?: number; to?: { name: string; lat: number; lon: number } }) => {
    // The Promptly app sends it from the phone itself, so there it also goes
    // without this page knowing.
    let fix: Fix | null = null;
    setBusy(what);
    try {
      fix = await whereAmI();
    } catch (err) {
      if (!hasAndroidCallsApp()) {
        toast.error(whyNot(err));
        setBusy(null);
        return;
      }
    }
    try {
      useRoomsStore.getState().upsertMessage(await roomsApi.startLive(roomId, { ...body, ...(fix ?? {}), client_id: newClientId() }));
      void qc.invalidateQueries({ queryKey: MY_LIVE_KEY });
      onClose();
      if (hasAndroidCallsApp()) {
        const { openPhoneTracking } = await import("@/maps/Timeline");
        await openPhoneTracking().catch(() => undefined);
      }
    } catch (err) {
      toast.error(apiErrorMessage(err, "That couldn't be shared. Try again."));
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={there ? "Where are you going?" : "Where you are"} size="sm">
      {there ? (
        <div className="flex flex-col gap-2">
          <SearchField data-autofocus value={q} onChange={setQ} label="Search a place" placeholder="Nan's, the station, an address" />
          <ul className="-mx-2 min-h-[120px]" aria-label="Places">
            {(found.data ?? []).slice(0, 7).map((r: SearchResult, i) => (
              <li key={`${r.lat},${r.lon},${i}`}>
                <ListRow leading={<MapPin className="h-5 w-5" />} title={r.name} subtitle={r.address ?? undefined} disabled={!!busy} onClick={() => void live("there", { to: { name: r.name.slice(0, 120), lat: r.lat, lon: r.lon } })} />
              </li>
            ))}
            {asked.length > 1 && found.data?.length === 0 && <li className="ui-small px-3 py-5 text-center">No place by that name.</li>}
          </ul>
          <p className="ui-small">Only {chatTitle} sees you. It stops by itself as soon as you're there, or after 8 hours.</p>
        </div>
      ) : (
        <div className="-mx-2 flex flex-col pb-1">
          <ListRow leading={<MapPin className="h-5 w-5" />} title="Send this spot" subtitle={busy === "spot" ? "Finding where you are…" : "Once, as a pin on the map"} disabled={!!busy} onClick={() => void spot()} />
          {mapsReady && <ListRow leading={<Flag className="h-5 w-5" />} title="Until I'm there" subtitle="They see you on the way, and it stops when you arrive" disabled={!!busy} onClick={() => setThere(true)} />}
          {LONG.map((l) => (
            <ListRow key={l.minutes} leading={<Clock className="h-5 w-5" />} title={`For ${l.label.toLowerCase()}`} subtitle={busy === l.label ? "Finding where you are…" : undefined} disabled={!!busy} onClick={() => void live(l.label, { minutes: l.minutes })} />
          ))}
          <p className="ui-small px-3 pt-2">Only {chatTitle} sees it, and you can stop at any time.</p>
        </div>
      )}
    </Dialog>
  );
}

/** A place waiting above the box you type in: sent with your next message. */
export function AttachedPlace({ place, onRemove }: { place: SharedPlace; onRemove: () => void }) {
  return (
    <div className="rm-with" role="group" aria-label="Place attached to your message">
      <MapPin className="h-5 w-5 shrink-0 text-[var(--text-muted)]" aria-hidden />
      <span className="min-w-0 flex-1">
        <b>{place.name}</b>
        <small>{place.address && place.address !== place.name ? place.address : "A place on the map"}</small>
      </span>
      <IconButton label="Remove the place" icon={X} onClick={onRemove} />
    </div>
  );
}

