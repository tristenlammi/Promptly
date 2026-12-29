import { cn } from "@/utils/cn";
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, ArrowUp, ArrowUpDown, BatteryCharging, Bike, Building2, Bookmark, Briefcase, Car, Check, ChevronDown, ChevronUp, Clock, CloudDownload, Copy, SlidersHorizontal, Crosshair, Footprints, GripVertical,
  Home, Layers, List, Loader2, LocateFixed, LocateOff, MapPin, Minus, MoreHorizontal, Navigation, ParkingCircle, Plus, Route as RouteIcon, Search, Share2, Smartphone, SunMoon, TrafficCone, Trash2, User, Users, X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { useIsMobile } from "@/hooks/useIsMobile";
import { PromptlyMenuButton } from "@/components/layout/PromptlyNavDrawer";
import { confirm } from "@/components/shared/ConfirmDialog";
import { apiErrorMessage } from "@/utils/apiError";
import { isAndroidDevice } from "@/lib/installPrompt";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";

import { useKeyboardInset } from "@/components/files/documents/useKeyboardInset";
import { NEARBY, mapsApi, decodeShape, formatDuration, formatKm, routeSeconds, trafficLine, type Charger, type MapsConfig, type Mode, type PlaceMore, type PreferredRoute, type Route, type SavedPlace, type SearchResult, type Spot } from "./api";
import { MAP_THEMES, saveMapTheme, savedMapTheme, useMapColours, type MapTheme } from "./daylight";
import { mapsPinLink, mapsRouteLink } from "./links";
import { phoneKey, phoneLocateLink, watchPhoneLocation } from "./phoneLocation";
import { ShareWaysSheet } from "@/components/share/ShareWaysSheet";
import { sendInRooms } from "@/rooms/incomingShare";
import { MapView, placeLook, type MapViewHandle } from "./MapView";
import type { PinHold } from "./pinView";
import { OFFLINE_KEY, OfflinePanel, saveRouteForOffline, useOffline } from "./Offline";
import { PeoplePanel, useShares } from "./People";
import { seenWords } from "./freshness";
import { PLACE_COLOURS, PLACE_ICON_SVG, PLACE_ICONS } from "./placeIcons";
import { MapNotChosen } from "./regions/MapNotChosen";
import { TimelinePanel } from "./Timeline";
import { Choice, PanelSlide, PhoneSheet, RouteSkeleton, SendToPhone, StepIcon, SwitchRow, copyText, distanceKm, usePendingRemovals, type SheetSnap } from "./ui";

type Panel = "home" | "place" | "route" | "charger" | "timeline" | "people" | "offline";

/** How far in each panel is: going deeper slides one way, coming back the other. */
const PANEL_DEPTH: Record<Panel, number> = { home: 0, route: 1, place: 2, charger: 2, timeline: 2, people: 2, offline: 2 };

const MODES: { id: Mode; label: string; icon: typeof Car }[] = [
  { id: "drive", label: "Drive", icon: Car },
  { id: "cycle", label: "Cycle", icon: Bike },
  { id: "walk", label: "Walk", icon: Footprints },
];

const PLUGS = ["Type 2", "CCS2", "CHAdeMO", "Tesla"];

const KIND_ICON: Record<string, typeof Car> = {
  home: Home, work: Briefcase, favourite: Bookmark, list: List, contact: User, recent: Clock, place: MapPin, address: MapPin, pin: MapPin,
};

interface StopRow extends Spot {
  key: string;
}

/** The same spot, near enough: within a few metres. */
const samePlace = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) =>
  Math.abs(a.lat - b.lat) < 0.0001 && Math.abs(a.lon - b.lon) < 0.0001;

const NO_PLACES: SavedPlace[] = [];

let stopKey = 0;
const asStop = (s: Spot): StopRow => ({ lat: s.lat, lon: s.lon, name: s.name, address: s.address, key: String(++stopKey) });

/** What to tell someone whose phone hasn't given a location, with the phone's own
 *  words, so a problem report says what actually happened. */
function locationProblemText(e: GeolocationPositionError): string {
  // Chrome asked the Promptly phone app for the location and got none. The app sends
  // its own location to the page these days, so this is an old app or a permission
  // that's off, not something for an admin to set on the server.
  if (/NoTwaFound|TwaNotFound|Delegation/i.test(e.message ?? "")) {
    return "Chrome couldn't get a location from the Promptly phone app. Update the app, then check it's allowed to use your location: Settings, Apps, Promptly, Permissions, Location.";
  }
  return e.code === e.TIMEOUT ? "Can't find your location yet. Check Location is on, or move near a window." : "Your phone isn't giving a location. Check Location is on in its settings.";
}

/** ``promptlyNav``: full screen on a phone but inside Promptly (not the
 *  installed Maps app), so the search bar starts with Promptly's menu. */
export function MapsApp({ embedded = false, promptlyNav = false }: { embedded?: boolean; promptlyNav?: boolean }) {
  const qc = useQueryClient();
  const isMobile = useIsMobile();
  const keyboard = useKeyboardInset();
  const map = useRef<MapViewHandle>(null);
  const { data: config } = useQuery({
    queryKey: ["maps-config"],
    queryFn: mapsApi.config,
    staleTime: 3_600_000,
    refetchInterval: (q) => (q.state.data?.ready ? false : 30_000),
  });
  // 3D buildings: shown at once, saved for this person (their phone reads the same choice).
  const setBuildings3d = useCallback(
    (on: boolean) => {
      qc.setQueryData<MapsConfig>(["maps-config"], (c) => (c ? { ...c, buildings_3d: on } : c));
      mapsApi.setLook({ buildings_3d: on }).catch(() => {
        qc.setQueryData<MapsConfig>(["maps-config"], (c) => (c ? { ...c, buildings_3d: !on } : c));
        toast.error("Couldn't save that. Check your connection and try again.");
      });
    },
    [qc],
  );
  const { data: mine } = useQuery({ queryKey: ["maps-mine"], queryFn: mapsApi.mine });
  const refreshMine = useCallback(() => void qc.invalidateQueries({ queryKey: ["maps-mine"] }), [qc]);
  const isAdmin = useAuthStore((st) => st.user?.role === "admin");
  // Things you've removed, hidden until the Undo has passed and they're really gone.
  const removals = usePendingRemovals();
  const { data: usualRoutes } = useQuery({ queryKey: ["maps-preferred"], queryFn: mapsApi.preferred });
  const refreshUsual = useCallback(() => void qc.invalidateQueries({ queryKey: ["maps-preferred"] }), [qc]);
  const { data: shares } = useShares();
  const friends = useMemo(() => (shares?.shared_with_me ?? []).filter((p) => p.live), [shares]);

  const [panel, setPanel] = useState<Panel>("home");
  const panelRef = useRef(panel);
  panelRef.current = panel;
  // The phone's bottom sheet: a peek, half the screen, or nearly all of it.
  const [snap, setSnap] = useState<SheetSnap>(1);
  const raise = useCallback(() => setSnap((at) => (at === 0 ? 1 : at)), []);
  const lastPanel = useRef(panel);
  const goingBack = PANEL_DEPTH[panel] < PANEL_DEPTH[lastPanel.current];
  useEffect(() => {
    lastPanel.current = panel;
  }, [panel]);
  const [place, setPlace] = useState<SearchResult | null>(null);
  /** Whether the map keeps the chosen pin in sight as the panel changes size. */
  const pinHold = useRef<PinHold>("off");
  const [charger, setCharger] = useState<Charger | null>(null);

  // Where you are, while the map is open.
  const [you, setYou] = useState<{ lat: number; lon: number; accuracy: number } | null>(null);
  // The map is dark from sunset to sunrise where you are, unless you'd rather it wasn't.
  const [mapTheme, setMapTheme] = useState<MapTheme>(savedMapTheme);
  const colours = useMapColours(mapTheme, you);
  const centredOnYou = useRef(false);
  const [locationBlocked, setLocationBlocked] = useState(false);
  // Why the phone hasn't given a location, once it has said. The watch carries on.
  const [locationProblem, setLocationProblem] = useState<string | null>(null);
  const [watching, setWatching] = useState(0);
  // The map keeps you in the middle as you move, until you drag it away.
  const [following, setFollowing] = useState(false);
  const followingRef = useRef(following);
  followingRef.current = following;
  useEffect(() => {
    // In the middle of the map you can see, not under the panel.
    if (followingRef.current && you) map.current?.panTo(you.lat, you.lon, coveredNow());
  }, [you]);
  // Which way is up on the map, for the compass.
  const [bearing, setBearing] = useState(0);
  const [layersOpen, setLayersOpen] = useState(false);
  // Inside the Promptly Android app, when the browser can't say where you are, the
  // app's own GPS stands in (phoneLocation.ts). Off again once the browser can.
  const [phoneGps, setPhoneGps] = useState(false);
  const lastPhoneFix = useRef(0);
  const phoneFixIsFresh = () => Date.now() - lastPhoneFix.current < 8000;
  useEffect(() => {
    if (!navigator.geolocation) {
      if (phoneKey()) setPhoneGps(true);
      return;
    }
    let exact = false;
    const show = (p: GeolocationPosition) => {
      const here = { lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy };
      setPhoneGps(false);
      setYou(here);
      setLocationBlocked(false);
      setLocationProblem(null);
      if (!centredOnYou.current) {
        centredOnYou.current = true;
        map.current?.flyTo(here.lat, here.lon, 13, coveredNow());
      }
    };
    const id = navigator.geolocation.watchPosition(
      (p) => {
        exact = true;
        show(p);
      },
      (e) => {
        if (phoneKey()) {
          setPhoneGps(true);
          // The app is already saying where you are: the browser's "no" isn't news.
          if (phoneFixIsFresh()) return;
        }
        setLocationBlocked(e.code === e.PERMISSION_DENIED);
        setLocationProblem(e.code === e.PERMISSION_DENIED ? null : locationProblemText(e));
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 20_000 },
    );
    // GPS can take minutes to answer indoors or in a car, or not answer at all. A rough
    // position from Wi-Fi or the phone's last fix gets a route going until it does.
    let live = true;
    navigator.geolocation.getCurrentPosition(
      (p) => {
        if (live && !exact) show(p);
      },
      () => undefined,
      { enableHighAccuracy: false, maximumAge: 300_000, timeout: 10_000 },
    );
    return () => {
      live = false;
      navigator.geolocation.clearWatch(id);
    };
  }, [watching]);
  useEffect(() => {
    if (!phoneGps) return;
    return watchPhoneLocation((fix) => {
      lastPhoneFix.current = Date.now();
      const here = { lat: fix.lat, lon: fix.lon, accuracy: fix.accuracy ?? 30 };
      setYou(here);
      setLocationBlocked(false);
      setLocationProblem(null);
      if (!centredOnYou.current) {
        centredOnYou.current = true;
        map.current?.flyTo(here.lat, here.lon, 13, coveredNow());
      }
    });
  }, [phoneGps]);
  // Phones can quietly end a watch while the app's in the background, such as during
  // a drive in the navigation screen. Coming back starts a fresh one.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === "visible") setWatching((n) => n + 1);
    };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, []);
  const noLocationYet = () =>
    locationBlocked ? "Promptly isn't allowed to use your location. Turn it on in your phone's settings." : locationProblem ?? "Waiting for your location.";
  // Why the location button did nothing: a short line beside it (not a toast over the list).
  const [locationHint, setLocationHint] = useState<string | null>(null);
  useEffect(() => {
    if (!locationHint) return;
    const t = window.setTimeout(() => setLocationHint(null), 9000);
    return () => window.clearTimeout(t);
  }, [locationHint]);
  useEffect(() => {
    if (you) setLocationHint(null);
  }, [you]);

  // The day you're looking at on your timeline.
  const [dayOnMap, setDayOnMap] = useState<{ lines: [number, number][][]; stays: { lat: number; lon: number; name: string }[] } | null>(null);

  // ---- Search ----
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState(() => params.get("q") ?? "");
  const [typed, setTyped] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const searchBox = useRef<HTMLInputElement>(null);
  // The row the arrow keys are on, or -1 for none.
  const [active, setActive] = useState(-1);
  useEffect(() => setActive(-1), [query, searchFocused]);
  useEffect(() => {
    if (active >= 0) document.getElementById(`maps-option-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  useEffect(() => {
    const t = window.setTimeout(() => setTyped(query.trim()), 220);
    return () => window.clearTimeout(t);
  }, [query]);
  const { data: results, isFetching: searching, error: searchError } = useQuery({
    queryKey: ["maps-search", typed],
    queryFn: () => mapsApi.search(typed, you ?? map.current?.center() ?? null),
    enabled: typed.length > 1,
    staleTime: 60_000,
    retry: false,
  });

  const showPlace = useCallback((s: SearchResult) => {
    setPlace(s);
    setPanel("place");
    raise();
    setQuery("");
    setFollowing(false);
    pinHold.current = "centre";
    // Into the middle of the map you can still see, above the panel (once the
    // panel has slid up, so its height is the real one).
    window.setTimeout(() => map.current?.flyTo(s.lat, s.lon, undefined, coveredNow()), 260);
  }, [raise]); // eslint-disable-line react-hooks/exhaustive-deps

  const hold = useCallback(async (lat: number, lon: number) => {
    setPlace({ kind: "pin", name: "Dropped pin", lat, lon });
    // Your own spot on your own view: the map only moves if the panel would cover it.
    pinHold.current = "visible";
    setPanel("place");
    raise();
    try {
      setPlace(await mapsApi.reverse(lat, lon));
    } catch {
      /* it stays a dropped pin */
    }
  }, [raise]);

  // Another app sent you here: /maps?to=lat,lon,name (and /maps?q=text, above).
  // With &go=1 it's directions there straight away (a place card's "Directions").
  const directionsToLatest = useRef<((s: Spot) => void) | null>(null);
  useEffect(() => {
    const to = params.get("to");
    if (!to) return;
    const go = params.get("go") === "1";
    const [lat, lon, ...name] = to.split(",");
    const spot = { lat: Number(lat), lon: Number(lon), name: name.join(",") || "Dropped pin" };
    setParams({}, { replace: true });
    if (Number.isFinite(spot.lat) && Number.isFinite(spot.lon)) {
      window.setTimeout(() => {
        showPlace({ kind: "place", ...spot });
        if (go) directionsToLatest.current?.(spot);
      }, 800);
    }
    // Only the link you arrived with.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Directions ----
  const [stops, setStops] = useState<StopRow[]>([]);
  const [mode, setMode] = useState<Mode>("drive");
  const [avoid, setAvoid] = useState({ tolls: false, highways: false, ferries: false });
  const [routes, setRoutes] = useState<Route[]>([]);
  const [selected, setSelected] = useState(0);
  const [routing, setRouting] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [addingStop, setAddingStop] = useState(false);
  // Directions asked for before the phone has a fix: the trip starts from you as
  // soon as it does.
  const [findingYou, setFindingYou] = useState(false);
  const stopsRef = useRef(stops);
  stopsRef.current = stops;
  // Roads you chose to go along, as points tapped on them.
  const [via, setVia] = useState<{ lat: number; lon: number; name: string }[]>([]);
  const viaRef = useRef(via);
  viaRef.current = via;
  const [pickingVia, setPickingVia] = useState(false);
  // Choosing a stop (or where to start) by tapping the map instead of typing.
  const [pickingStop, setPickingStop] = useState(false);
  // "Directions from here": the one stop so far is the start, so the next is where to.
  const [addingEnd, setAddingEnd] = useState(false);
  const [nearMarks, setNearMarks] = useState<SearchResult[]>([]);
  const sheetRef = useRef<HTMLDivElement>(null);
  /** How much of the map the search bar and the open panel cover right now. */
  const coveredNow = () => {
    if (!isMobile) return { top: 0, bottom: 0, left: 400, right: 0 };
    const sheet = sheetRef.current?.getBoundingClientRect();
    const bottom = sheet ? Math.max(0, window.innerHeight - sheet.top) : Math.round(window.innerHeight * 0.45);
    return { top: 80, bottom: Math.min(bottom, Math.round(window.innerHeight * 0.75)), left: 0, right: 0 };
  };
  const panelPadding = useCallback(() => {
    if (!isMobile) return { top: 40, bottom: 40, left: 420, right: 40 };
    // What the sheet covers, up to half the screen: beyond that the map's mostly hidden anyway.
    const half = Math.round(window.innerHeight * 0.5);
    // A little more than the sheet, so a stop's letter at the edge isn't half under it.
    return { top: 90, bottom: Math.min(half, sheetRef.current?.offsetHeight ?? half) + 28, left: 30, right: 30 };
  }, [isMobile]);

  const runRoute = useCallback(async (rows: StopRow[], bestOrder = false) => {
    if (rows.length < 2) {
      setRoutes([]);
      return;
    }
    setRouting(true);
    setRouteError(null);
    try {
      const got = await mapsApi.route(rows, {
        mode,
        avoid_tolls: avoid.tolls,
        avoid_highways: avoid.highways,
        avoid_ferries: avoid.ferries,
        best_order: bestOrder,
        via: viaRef.current.map((v) => ({ lat: v.lat, lon: v.lon })),
      });
      if (bestOrder) setStops(got.order.map((i) => rows[i]));
      setRoutes(got.routes);
      setSelected(0);
      const line = got.routes[0].legs.flatMap((l) => decodeShape(l.shape));
      setFollowing(false);
      map.current?.fit(line, panelPadding());
    } catch (e) {
      setRoutes([]);
      setRouteError(apiErrorMessage(e, "No route between these places."));
    } finally {
      setRouting(false);
    }
  }, [mode, avoid, panelPadding]);

  useEffect(() => {
    if (panel === "route") void runRoute(stopsRef.current);
    // Changing how you travel asks again. The stops do so themselves below.
  }, [mode, avoid]); // eslint-disable-line react-hooks/exhaustive-deps

  const changeStops = (rows: StopRow[]) => {
    setStops(rows);
    void runRoute(rows);
  };

  const directionsTo = (s: Spot) => {
    // A "Clear" that's still waiting for its Undo goes first, or it would take this one too.
    void removals.settle("recents").then(() => mapsApi.recent(s)).then(refreshMine).catch(() => undefined);
    const from: StopRow[] = you ? [asStop({ lat: you.lat, lon: you.lon, name: "Your location" })] : [];
    const rows = [...from, asStop(s)];
    setPanel("route");
    raise();
    // Only ask where from when your location can't be had at all.
    const canFind = !!navigator.geolocation && !locationBlocked;
    setFindingYou(!you && canFind);
    setAddingStop(!you && !canFind);
    changeStops(rows);
  };
  directionsToLatest.current = directionsTo;

  /** A stop from the search or the map. With one stop so far, it's where from,
   *  unless that one is already the start ("Directions from here"). */
  const addStop = (s: Spot) => {
    const rows = stopsRef.current;
    changeStops(rows.length === 1 && !addingEnd ? [asStop(s), ...rows] : [...rows, asStop(s)]);
    setAddingEnd(false);
    setAddingStop(false);
    setQuery("");
  };

  /** This place is point A: ask where to next (typed, or tapped on the map). */
  const directionsFrom = (s: Spot) => {
    void removals.settle("recents").then(() => mapsApi.recent(s)).then(refreshMine).catch(() => undefined);
    setPanel("route");
    raise();
    setFindingYou(false);
    setAddingEnd(true);
    setAddingStop(true);
    changeStops([asStop(s)]);
  };

  /** A stop chosen by tapping the map: named from the address there. */
  const addStopAt = async (lat: number, lon: number) => {
    setPickingStop(false);
    const named = await mapsApi.reverse(lat, lon).catch(() => null);
    addStop({ lat, lon, name: named?.name || named?.address?.split(",")[0] || "Dropped pin", address: named?.address ?? null });
  };

  useEffect(() => {
    if (!findingYou) return;
    if (locationBlocked) {
      setFindingYou(false);
      setAddingStop(true);
    } else if (you) {
      setFindingYou(false);
      changeStops([asStop({ lat: you.lat, lon: you.lon, name: "Your location" }), ...stopsRef.current]);
    }
  }, [findingYou, you, locationBlocked]); // eslint-disable-line react-hooks/exhaustive-deps

  const changeVia = (rows: { lat: number; lon: number; name: string }[]) => {
    viaRef.current = rows;
    setVia(rows);
    void runRoute(stopsRef.current);
  };

  const addVia = async (lat: number, lon: number) => {
    setPickingVia(false);
    const named = await mapsApi.reverse(lat, lon).catch(() => null);
    const road = named?.address?.split(",")[0] || named?.name || "That road";
    changeVia([...viaRef.current, { lat, lon, name: road.replace(/^\d+\S*\s+/, "") }]);
  };

  const leaveRoute = () => {
    viaRef.current = [];
    setVia([]);
    setPickingVia(false);
    setPickingStop(false);
    setAddingEnd(false);
    setNearMarks([]);
    setStops([]);
    setRoutes([]);
    setRouteError(null);
    setAddingStop(false);
    setFindingYou(false);
    setPanel("home");
  };

  // Between these two places, always go this way.
  const preferSelected = async () => {
    const route = routes[selected];
    if (!route || stops.length !== 2) return;
    const same = routes.find((r) => r.preferred);
    if (same && same !== route) {
      const ok = await confirm({
        title: "Change your usual way?",
        message: `You usually go ${same.via_name ? `via ${same.via_name}` : "another way"} between these places. This will use ${route.via_name ? `the way via ${route.via_name}` : "this way"} instead.`,
        confirmLabel: "Change it",
      });
      if (!ok) return;
    }
    if (!route.through?.length) {
      toast.error("This trip is too short to save a way for.");
      return;
    }
    try {
      await removals.settle("usual");
      await mapsApi.prefer(stops[0], stops[1], route.through, mode);
      refreshUsual();
      toast.success("This is now your usual way");
      // It's saved, so it no longer needs the roads you picked to get there.
      viaRef.current = [];
      setVia([]);
      await runRoute(stops);
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't save that."));
    }
  };

  const stopPreferring = async (id: string) => {
    try {
      await mapsApi.unprefer(id);
      refreshUsual();
      toast.success("No longer your usual way");
      await runRoute(stops);
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't change that. Try again."));
    }
  };

  // No destination: the phone's driving map, following you, with your speed.
  const justDrive = async () => {
    // With a sign-in code, so it works on a phone that hasn't driven a trip yet.
    let link = "promptlymaps://navigate";
    try {
      const code = await mapsApi.pairCode();
      link += `?${new URLSearchParams({ server: window.location.origin, code }).toString()}`;
    } catch {
      // The phone may be signed in already.
    }
    window.location.href = link;
    window.setTimeout(() => {
      if (document.visibilityState === "visible") toast.info("Didn't open? The driving map needs the latest Promptly app, from Apps → Install apps.");
    }, 2500);
  };

  // Turn-by-turn runs on the phone. Anywhere else, hand the trip over to it.
  const [sendToPhone, setSendToPhone] = useState<{ link: string; fromHere: boolean } | null>(null);
  const startDriving = async () => {
    if (!isAndroidDevice()) {
      // From "your location" to one place: send the place, so the phone starts from where it is.
      const fromHere = stops.length === 2 && stops[0].name === "Your location";
      const path = fromHere ? mapsPinLink(stops[1].lat, stops[1].lon, stops[1].name) : mapsRouteLink(stops, mode);
      setSendToPhone({ link: `${window.location.origin}${path}`, fromHere });
      return;
    }
    try {
      const code = await mapsApi.pairCode();
      const params = new URLSearchParams({
        server: window.location.origin,
        code,
        mode,
        tolls: avoid.tolls ? "1" : "0",
        highways: avoid.highways ? "1" : "0",
        ferries: avoid.ferries ? "1" : "0",
        stops: stops.map((s) => `${s.lat},${s.lon},${s.name.replaceAll(";", " ")}`).join(";"),
      });
      // Drive the way you picked, not whichever the phone would have chosen.
      const picked = routes[selected]?.through ?? [];
      if (stops.length === 2 && picked.length) params.set("through", picked.map((p) => `${p.lat},${p.lon},${p.heading ?? ""}`).join(";"));
      window.location.href = `promptlymaps://navigate?${params.toString()}`;
      // Still here shortly after: nothing took the link.
      window.setTimeout(() => {
        if (document.visibilityState === "visible") toast.info("Didn't open? Turn-by-turn needs the latest Promptly app, from Apps → Install apps.");
      }, 2500);
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't start navigation."));
    }
  };

  // A whole trip sent from elsewhere: /maps?route=lat,lon,name;lat,lon,name&mode=.
  const runRouteLatest = useRef(runRoute);
  runRouteLatest.current = runRoute;
  useEffect(() => {
    const raw = params.get("route");
    if (!raw) return;
    const wanted = params.get("mode");
    if (wanted === "walk" || wanted === "cycle" || wanted === "drive") setMode(wanted);
    const rows = raw.split(";").map((row) => {
      const [lat, lon, ...name] = row.split(",");
      return asStop({ lat: Number(lat), lon: Number(lon), name: name.join(",") || "Stop" });
    }).filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon));
    setParams({}, { replace: true });
    if (rows.length < 2) return;
    setStops(rows);
    setPanel("route");
    window.setTimeout(() => void runRouteLatest.current(rows), 900);
    // Only the link you arrived with.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A part of P Maps asked for by name: /maps?panel=people (a shared trip's
  // notification, with &person=), or the phone's driving map opening Timeline.
  const [showPerson, setShowPerson] = useState<string | null>(null);
  useEffect(() => {
    const wanted = params.get("panel");
    if (wanted !== "people" && wanted !== "timeline" && wanted !== "offline") return;
    setShowPerson(params.get("person"));
    setParams({}, { replace: true });
    setPanel(wanted);
    // Only the link you arrived with.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Traffic across the map. Your route always shows its own traffic; this
  // layer spends requests as you look around, so it's off until you ask, and
  // turns itself off after 10 minutes. ----
  const [trafficOn, setTrafficOn] = useState(false);
  useEffect(() => {
    if (!trafficOn) return;
    const t = window.setTimeout(() => setTrafficOn(false), 600_000);
    return () => window.clearTimeout(t);
  }, [trafficOn]);

  useEffect(() => {
    if (!layersOpen) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && setLayersOpen(false);
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [layersOpen]);

  // ---- Chargers ----
  const [chargersOn, setChargersOn] = useState(false);
  const [alongRoute, setAlongRoute] = useState(false);
  const [plug, setPlug] = useState<string | null>(null);
  const [minKw, setMinKw] = useState<number | null>(null);
  const [chargers, setChargers] = useState<Charger[]>([]);
  const loadChargers = useCallback(async () => {
    if (!chargersOn) {
      setChargers([]);
      return;
    }
    const route = routes[selected];
    try {
      if (alongRoute && route) {
        setChargers(await mapsApi.chargersAlong(route.legs.map((l) => l.shape), plug, minKw));
      } else {
        const box = map.current?.bounds();
        if (box) setChargers(await mapsApi.chargers(box, plug, minKw));
      }
    } catch {
      setChargers([]);
    }
  }, [chargersOn, alongRoute, routes, selected, plug, minKw]);
  useEffect(() => {
    void loadChargers();
  }, [loadChargers]);
  const moved = useRef(loadChargers);
  moved.current = loadChargers;
  const alongRef = useRef(alongRoute);
  alongRef.current = alongRoute;
  // ---- Offline areas (maps-offline) ----
  const { data: offline } = useOffline();
  const [squares, setSquares] = useState<string[] | null>(null);
  // Bumps each time the map stops moving while the offline panel's open: its size follows the view.
  const [moves, setMoves] = useState(0);
  const offlineView = useCallback(() => {
    // What you can see of the map: past the panel on the left, or above the sheet on a phone.
    const inset = isMobile
      ? { top: 72, bottom: sheetRef.current?.offsetHeight ?? 0, left: 0, right: 0 }
      : { top: 0, bottom: 0, left: 424, right: 0 };
    return map.current?.visibleBounds(inset) ?? null;
  }, [isMobile]);
  const [savingOffline, setSavingOffline] = useState(false);
  const saveRouteOffline = async () => {
    const chosen = routes[selected];
    if (!chosen || savingOffline) return;
    setSavingOffline(true);
    try {
      if (await saveRouteForOffline(chosen, stops)) void qc.invalidateQueries({ queryKey: OFFLINE_KEY });
    } finally {
      setSavingOffline(false);
    }
  };

  const onMoved = useCallback(() => {
    setBearing(map.current?.bearing() ?? 0);
    if (!alongRef.current) void moved.current();
    if (panelRef.current === "offline") setMoves((n) => n + 1);
  }, []);

  // ---- Saving ----
  const savedOnMap = useMemo(
    () => (mine?.places ?? NO_PLACES).filter((row) => !removals.hidden.has(`place:${row.id}`)),
    [mine, removals.hidden],
  );
  const saved = useMemo(() => {
    const rows = savedOnMap;
    return {
      home: rows.find((p) => p.kind === "home"),
      work: rows.find((p) => p.kind === "work"),
      rest: rows.filter((p) => p.kind !== "home" && p.kind !== "work"),
    };
  }, [savedOnMap]);
  const recents = useMemo(() => (removals.hidden.has("recents") ? [] : mine?.recents ?? []), [mine, removals.hidden]);
  const parked = removals.hidden.has("parked") ? null : mine?.parked ?? null;
  const usual = useMemo(() => (usualRoutes ?? []).filter((r) => !removals.hidden.has(`usual:${r.id}`)), [usualRoutes, removals.hidden]);
  const reloadMine = useCallback(() => qc.invalidateQueries({ queryKey: ["maps-mine"] }), [qc]);

  const removePlace = (row: SavedPlace) =>
    removals.remove(`place:${row.id}`, {
      message: `Removed ${row.name}`,
      run: () => mapsApi.remove(row.id),
      done: reloadMine,
      failed: `Couldn't remove ${row.name}. It's still saved.`,
    });

  const save = async (s: Spot, kind: SavedPlace["kind"], listName?: string, look?: { name: string; icon: string; colour: string }) => {
    const current = kind === "home" ? saved.home : kind === "work" ? saved.work : undefined;
    if (current) {
      if (samePlace(current, s)) return;
      const word = kind === "home" ? "Home" : "Work";
      const ok = await confirm({
        title: `Replace ${word}?`,
        message: `${word} is set to ${current.address ?? "another place"}. This will change it to ${s.address ?? s.name}.`,
        confirmLabel: `Replace ${word}`,
      });
      if (!ok) return;
    }
    try {
      const name = kind === "home" ? "Home" : kind === "work" ? "Work" : look?.name || s.name;
      await mapsApi.save({ lat: s.lat, lon: s.lon, name, kind, list_name: listName ?? null, icon: look?.icon ?? null, colour: look?.colour ?? null, address: s.address ?? (kind === "home" || kind === "work" ? s.name : null) });
      refreshMine();
      toast.success(kind === "home" ? "Saved as Home" : kind === "work" ? "Saved as Work" : "Saved");
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't save that place."));
    }
  };

  const parkHere = async () => {
    if (!you) {
      toast.error(noLocationYet());
      return;
    }
    try {
      // Forgetting the last spot may still be waiting for its Undo: that goes first.
      await removals.settle("parked");
      await mapsApi.park(you.lat, you.lon);
      refreshMine();
      toast.success("Saved where you parked");
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't save where you parked. Try again."));
    }
  };

  // These run before the "not set up" return below, so the same hooks run on
  // every render: the map's settings arrive after the first one.
  // On the directions panel, results show in the panel itself.
  const showResults = panel !== "route" && query.trim().length > 1;
  // In the empty search box: where you've been lately.
  const showRecents = panel !== "route" && searchFocused && !query.trim() && recents.length > 0;
  const dropdown = showResults || showRecents;
  // The panel grew or shrank (More opened, an address arrived, you dragged it):
  // the pin goes back to the middle of the map that's left, once the panel's
  // stopped moving. Not after you've moved the map yourself.
  const pinned = panel === "place" ? place : panel === "charger" ? charger : null;
  const pinAt = useRef<{ lat: number; lon: number } | null>(null);
  pinAt.current = pinned ? { lat: pinned.lat, lon: pinned.lon } : null;
  const sheetUp = isMobile && !!pinned;
  useEffect(() => {
    const sheet = sheetRef.current;
    if (!sheetUp || !sheet || typeof ResizeObserver === "undefined") return;
    let timer: number | undefined;
    let settled = -1;
    const seen = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const at = pinAt.current;
        const height = sheet.offsetHeight;
        if (!at || Math.abs(height - settled) < 8) return;
        settled = height;
        map.current?.settlePin(at.lat, at.lon, coveredNow(), pinHold.current);
      }, 280);
    });
    seen.observe(sheet);
    return () => {
      window.clearTimeout(timer);
      seen.disconnect();
    };
    // The sheet is a new element whenever the search list has been over it.
  }, [sheetUp, dropdown]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Not set up ----
  if (config && !config.basemap) {
    return (
      <Shell embedded={embedded}>
        {promptlyNav && <PromptlyMenuButton className="absolute left-3 top-3 z-10" />}
        <div className="flex h-full items-center justify-center p-6 text-center">
          <div className="max-w-sm">
            <Navigation className="mx-auto mb-3 h-8 w-8 text-[var(--accent-text)]" />
            {config.unchosen ? (
              <MapNotChosen isAdmin={isAdmin} />
            ) : config.building ? (
              <>
                <h1 className="text-lg font-semibold text-[var(--text)]">Building your map</h1>
                <p className="mt-1 text-sm text-[var(--text-muted)]">This server is downloading and preparing the map. It takes a while the first time and carries on by itself.</p>
              </>
            ) : (
              <>
                <h1 className="text-lg font-semibold text-[var(--text)]">Maps isn't turned on yet</h1>
                <p className="mt-1 text-sm text-[var(--text-muted)]">
                  {!isAdmin
                    ? "Ask your admin to turn it on."
                    : config.failed
                      ? "The last map build stopped. The Promptly-Maps log says why."
                      : 'To turn it on, add "maps" to COMPOSE_PROFILES on the server and start it again.'}
                </p>
              </>
            )}
          </div>
        </div>
      </Shell>
    );
  }

  const route = routes[selected];
  const options: SearchResult[] = showResults ? (searchError ? [] : results ?? []) : showRecents ? recents.slice(0, 6).map((r) => ({ kind: "recent" as const, ...r })) : [];
  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!options.length) return;
      e.preventDefault();
      setActive((at) => (e.key === "ArrowDown" ? Math.min(options.length - 1, at + 1) : Math.max(-1, at - 1)));
    } else if (e.key === "Enter") {
      const pick = options[active] ?? (showResults ? options[0] : undefined);
      if (!pick) return;
      e.preventDefault();
      e.currentTarget.blur();
      showPlace(pick);
    } else if (e.key === "Escape") {
      if (query) setQuery("");
      else e.currentTarget.blur();
    }
  };
  const body = (
    <>
      {panel === "home" && (
        <HomePanel
          nearby={<NearbyPanel centre={() => you ?? map.current?.center() ?? null} onShow={(r) => showPlace(r)} onMarks={setNearMarks} />}
          home={saved.home}
          work={saved.work}
          mapTheme={mapTheme}
          onMapTheme={(t) => {
            setMapTheme(t);
            saveMapTheme(t);
          }}
          onDrive={isAndroidDevice() ? justDrive : undefined}
          places={saved.rest}
          recents={recents}
          parked={parked}
          onGo={directionsTo}
          onShow={(s) => showPlace({ kind: "place", ...s })}
          onPark={parkHere}
          onUnpark={() =>
            removals.remove("parked", {
              message: "Forgot where you parked",
              run: () => mapsApi.unpark(),
              done: reloadMine,
              failed: "Couldn't forget where you parked. Try again.",
            })}
          onRemove={removePlace}
          onClearRecents={() =>
            removals.remove("recents", {
              message: "Recent places cleared",
              run: () => mapsApi.clearRecents(),
              done: reloadMine,
              failed: "Couldn't clear your recent places. Try again.",
            })}
          onTimeline={() => setPanel("timeline")}
          onPeople={() => setPanel("people")}
          onOffline={() => {
            setPanel("offline");
            raise();
          }}
          offlineAreas={offline?.areas.length ?? 0}
          usual={usual}
          onGoUsual={(r) => {
            const rows = [asStop(r.from), asStop(r.to)];
            setMode(r.mode);
            setStops(rows);
            setPanel("route");
            window.setTimeout(() => void runRouteLatest.current(rows), 0);
          }}
          onRemoveUsual={(r) =>
            removals.remove(`usual:${r.id}`, {
              message: `Stopped using ${r.name}`,
              run: () => mapsApi.unprefer(r.id),
              done: () => qc.invalidateQueries({ queryKey: ["maps-preferred"] }),
              failed: `Couldn't remove ${r.name}. It's still one of your usual routes.`,
            })}
          onToleranceUsual={async (id, minutes) => {
            try {
              await mapsApi.editPreferred(id, { tolerance_minutes: minutes });
              refreshUsual();
            } catch (e) {
              toast.error(apiErrorMessage(e, "Couldn't change that. Try again."));
            }
          }}
          friends={friends.length}
          config={config ?? null}
        />
      )}
      {panel === "place" && place && (
        <PlacePanel
          key={`${place.lat},${place.lon}`}
          place={place}
          isHome={!!saved.home && samePlace(saved.home, place)}
          isWork={!!saved.work && samePlace(saved.work, place)}
          already={saved.rest.find((p) => samePlace(p, place))}
          you={you}
          onRemove={removePlace}
          onEdited={refreshMine}
          onClose={() => setPanel(stops.length ? "route" : "home")} onDirections={() => directionsTo(place)} onDirectionsFrom={() => directionsFrom(place)} onSave={(kind, list, look) => save(place, kind, list, look)} addTo={stops.length > 0 ? () => {
          changeStops([...stops, asStop(place)]);
          setPanel("route");
        } : undefined} />
      )}
      {panel === "charger" && charger && (
        <ChargerPanel charger={charger} onClose={() => setPanel(stops.length ? "route" : "home")} onDirections={() => directionsTo({ lat: charger.lat, lon: charger.lon, name: charger.name, address: charger.operator })} addTo={stops.length > 0 ? () => {
          const at = alongRoute && charger.along_m !== undefined ? Math.max(1, stops.length - 1) : stops.length;
          const rows = [...stops];
          rows.splice(at, 0, asStop({ lat: charger.lat, lon: charger.lon, name: charger.name }));
          changeStops(rows);
          setPanel("route");
        } : undefined} />
      )}
      {panel === "people" && (
        <PeoplePanel
          show={showPerson}
          onClose={() => {
            setShowPerson(null);
            setPanel("home");
          }}
          onShow={(p) =>
            p.live &&
            showPlace({
              kind: "contact",
              name: p.name,
              // Always how old it is: a pin from an hour ago isn't where they are.
              address: [seenWords(p.live.age_s ?? null, p.live.at), p.live.state !== "stale" && p.live.destination ? `going to ${p.live.destination}` : null].filter(Boolean).join(" · "),
              lat: p.live.lat,
              lon: p.live.lon,
            })
          }
        />
      )}
      {panel === "offline" && (
        <OfflinePanel
          view={offlineView}
          moves={moves}
          onClose={() => setPanel("home")}
          onSquares={setSquares}
          onShowArea={(a) => {
            setFollowing(false);
            map.current?.fit([[a.box.west, a.box.south], [a.box.east, a.box.north]], panelPadding());
            if (isMobile) raise();
          }}
        />
      )}
      {panel === "timeline" && (
        <TimelinePanel
          onClose={() => {
            setDayOnMap(null);
            setPanel("home");
          }}
          onShowDay={(day) => {
            setDayOnMap(day);
            const all: [number, number][] = [...day.lines.flat(), ...day.stays.map((s): [number, number] => [s.lon, s.lat])];
            setFollowing(false);
            if (all.length) map.current?.fit(all, panelPadding());
          }}
        />
      )}
      {panel === "route" && (
        <RoutePanel
          stops={stops}
          mode={mode}
          setMode={setMode}
          avoid={avoid}
          setAvoid={setAvoid}
          routes={routes}
          selected={selected}
          setSelected={setSelected}
          routing={routing}
          error={routeError}
          adding={addingStop}
          setAdding={setAddingStop}
          findingYou={findingYou}
          locationProblem={locationProblem}
          onRetryLocation={() => {
            setLocationProblem(null);
            setWatching((n) => n + 1);
          }}
          onChooseStart={() => {
            setFindingYou(false);
            setAddingStop(true);
          }}
          results={results}
          query={query}
          setQuery={setQuery}
          onClose={leaveRoute}
          onChange={changeStops}
          onBestOrder={() => void runRoute(stops, true)}
          onPrefer={() => void preferSelected()}
          onStopPreferring={(id) => void stopPreferring(id)}
          onStart={startDriving}
          onSaveOffline={offline?.enabled === false ? undefined : () => void saveRouteOffline()}
          savingOffline={savingOffline}
          via={via}
          pickingVia={pickingVia}
          onPickVia={setPickingVia}
          onRemoveVia={(i) => changeVia(via.filter((_, n) => n !== i))}
          onMarks={setNearMarks}
          onAddOnWay={(s) => changeStops([...stops.slice(0, -1), asStop(s), stops[stops.length - 1]])}
          onAddStop={addStop}
          quickStops={[
            ...(saved.home ? [{ ...saved.home, name: "Home", kind: "home" as const }] : []),
            ...(saved.work ? [{ ...saved.work, name: "Work", kind: "work" as const }] : []),
            ...(parked ? [{ kind: "place" as const, lat: parked.lat, lon: parked.lon, name: "Your car", address: parked.note }] : []),
            ...recents.slice(0, 4).map((r) => ({ kind: "recent" as const, ...r })),
          ].filter((q, i, all) => !stops.some((s) => samePlace(s, q)) && all.findIndex((o) => samePlace(o, q)) === i)}
          addingEnd={addingEnd}
          pickingStop={pickingStop}
          onPickStop={(on) => {
            setPickingStop(on);
            if (on) {
              setAddingStop(false);
              setQuery("");
            }
          }}
        />
      )}
    </>
  );

  return (
    <Shell embedded={embedded}>
      <div className="relative h-full w-full overflow-hidden">
        <MapView
          ref={map}
          basemap={config?.basemap ?? null}
          rememberView
          // Somewhere you know while the phone finds you: Home, or the last place you looked at.
          startAt={saved.home ?? recents[0] ?? saved.work ?? saved.rest[0] ?? null}
          colours={colours}
          routes={routes}
          selected={selected}
          pin={panel === "place" ? place : panel === "charger" && charger ? { lat: charger.lat, lon: charger.lon, name: charger.name } : null}
          stops={stops}
          chargers={chargers}
          parked={parked}
          you={you}
          saved={savedOnMap}
          showTraffic={!!config?.traffic && trafficOn}
          buildings3d={!!config?.buildings_3d}
          onPickIncident={(i) => showPlace({ kind: "pin", name: i.label, address: i.text !== i.label ? i.text : null, lat: i.lat, lon: i.lon })}
          marks={dayOnMap?.stays ?? nearMarks}
          onPickPoint={pickingVia ? (lat, lon) => void addVia(lat, lon) : pickingStop ? (lat, lon) => void addStopAt(lat, lon) : undefined}
          trail={dayOnMap?.lines}
          squares={panel === "offline" ? squares ?? undefined : undefined}
          onPickSaved={(p) => showPlace({ ...p })}
          friends={friends}
          onHold={hold}
          onPick={(s) => showPlace({ kind: "place", ...s })}
          onPickCharger={(c) => {
            setCharger(c);
            pinHold.current = "visible";
            setPanel("charger");
            raise();
          }}
          onPickRoute={setSelected}
          onPickParked={() => parked && showPlace({ kind: "place", lat: parked.lat, lon: parked.lon, name: "Your car", address: parked.note })}
          onMoved={onMoved}
          onDragged={() => {
            setFollowing(false);
            pinHold.current = "off";
          }}
        />

        {/* Search, and the panel beneath it on a big screen. */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-col gap-2 p-3 md:w-[400px]">
          {panel !== "route" && (
            <div className="pointer-events-auto relative">
              <div className="flex h-12 items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-3 shadow-lg">
                {promptlyNav && <PromptlyMenuButton className="-ml-1.5" />}
                {searching ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--text-muted)]" /> : <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />}
                <input
                  ref={searchBox}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onFocus={() => setSearchFocused(true)}
                  onBlur={() => setSearchFocused(false)}
                  onKeyDown={onSearchKey}
                  placeholder="Search for a place, address or person"
                  aria-label="Search the map"
                  role="combobox"
                  aria-expanded={dropdown}
                  aria-controls="maps-options"
                  aria-autocomplete="list"
                  aria-activedescendant={active >= 0 ? `maps-option-${active}` : undefined}
                  autoComplete="off"
                  className="min-w-0 flex-1 bg-transparent text-[15px] text-[var(--text)] outline-none placeholder:text-[var(--text-muted)]"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery("");
                      searchBox.current?.focus();
                    }}
                    aria-label="Clear search"
                    className="-mr-1.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--hover)] md:h-8 md:w-8"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              {dropdown && (
                // Pressing a row mustn't take the typing away from the box before the tap lands.
                <div onMouseDown={(e) => e.preventDefault()} style={{ maxHeight: `min(60dvh, calc(100dvh - 7rem - ${keyboard}px))` }} className="mt-2 overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] py-1 shadow-lg">
                  {showResults && searchError ? (
                    <p role="alert" className="px-4 py-3 text-sm text-[var(--text-muted)]">{apiErrorMessage(searchError, "Search isn't working right now. Try again in a moment.")}</p>
                  ) : showResults && results && results.length === 0 && !searching ? (
                    <div role="status" className="px-4 py-3">
                      <p className="text-sm text-[var(--text)]">Nothing found for "{query.trim()}"</p>
                      <p className="mt-0.5 text-xs text-[var(--text-muted)]">Check the spelling, or try a street address, a suburb, or a kind of place like "cafe". You can also press and hold the map to drop a pin.</p>
                    </div>
                  ) : (
                    <>
                      {!showResults && <p className="px-4 pb-1 pt-2 text-xs font-medium text-[var(--text-muted)]">Recent</p>}
                      <div id="maps-options" role="listbox" aria-label={showResults ? "Places found" : "Recent places"}>
                        {options.map((r, i) => (
                          <ResultRow
                            key={`${r.lat},${r.lon},${i}`}
                            id={`maps-option-${i}`}
                            active={i === active}
                            result={r}
                            from={you}
                            onPick={() => {
                              searchBox.current?.blur();
                              showPlace(r);
                            }}
                          />
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
          {!dropdown && !isMobile && (
            <div className="pointer-events-auto flex min-h-0 flex-col overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-lg" style={{ maxHeight: panel === "route" ? "calc(100vh - 1.5rem - var(--maps-top, 0px))" : "calc(100vh - 6rem - var(--maps-top, 0px))" }}>
              <PanelSlide name={panel} back={goingBack}>{body}</PanelSlide>
            </div>
          )}
        </div>

        {/* On a phone, the same panel rises from the bottom. */}
        {!dropdown && isMobile && (
          <PhoneSheet
            ref={sheetRef}
            snap={snap}
            onSnap={setSnap}
            bottom={keyboard}
            // Typing, or choosing a road: as tall as what's in it, and no taller than this.
            fit={
              keyboard || addingStop
                ? `calc(100% - ${keyboard}px - 3rem)`
                : panel === "route" && (pickingVia || pickingStop)
                  ? "62%"
                  // A place: as tall as what it says, so the map (and the pin) stay in view.
                  : panel === "place" || panel === "charger"
                    ? "72%"
                    : null
            }
          >
            {panel === "route" && (pickingVia || pickingStop) ? (
              // The map's what you need to see: only this, until you've tapped.
              <div className="flex items-center justify-between gap-3 px-4 pb-4 text-sm text-[var(--text)]">
                <span>{pickingVia ? "Tap the road you want to go along." : stops.length === 1 ? (addingEnd ? "Tap the map where you're going." : "Tap the map where you're starting from.") : "Tap the map to add a stop."}</span>
                <button
                  type="button"
                  onClick={() => {
                    setPickingVia(false);
                    setPickingStop(false);
                  }}
                  className="inline-flex min-h-10 shrink-0 items-center px-2 text-[var(--accent-text)] underline"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <PanelSlide name={panel} back={goingBack}>{body}</PanelSlide>
            )}
          </PhoneSheet>
        )}

        {/* Map buttons. */}
        <div className={`absolute right-3 top-[4.5rem] z-10 flex-col gap-2 md:top-3 ${isMobile && (addingStop || keyboard > 0 || dropdown) ? "hidden" : "flex"}`}>
          <MapButton
            label={locationBlocked && !phoneGps ? "Promptly isn't allowed to use your location" : following ? "The map is following you" : you ? "Go to your location" : "Waiting for your location"}
            active={following}
            onClick={() => {
              // The app's GPS has gone quiet (it stops a minute after the map was last in
              // front) or was never started: a tap is what lets the app start it.
              if (phoneGps && !phoneFixIsFresh()) {
                if (!you) setLocationHint("Asking the Promptly app where you are…");
                window.location.href = phoneLocateLink();
                if (!you) return;
              }
              if (!you) {
                setLocationHint(noLocationYet());
                // Ask again: the phone may have an answer by now.
                if (!locationBlocked) setWatching((n) => n + 1);
                return;
              }
              setFollowing(true);
              map.current?.flyTo(you.lat, you.lon, 15, coveredNow());
            }}
          >
            {locationBlocked && !phoneGps ? (
              <LocateOff className="h-5 w-5 text-[var(--danger,#c0392b)]" />
            ) : following ? (
              <LocateFixed className="h-5 w-5" />
            ) : (
              <Crosshair className={`h-5 w-5 ${you ? "" : "opacity-50"}`} />
            )}
          </MapButton>
          {locationHint && !you && (
            <div role="status" className="absolute right-full top-0 mr-2 flex w-64 max-w-[calc(100vw-5rem)] items-start gap-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] py-2 pl-3 pr-1 text-xs text-[var(--text)] shadow-lg">
              <span className="min-w-0 flex-1">{locationHint}</span>
              <button type="button" onClick={() => setLocationHint(null)} aria-label="Close" className="-my-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--hover)]"><X className="h-3.5 w-3.5" /></button>
            </div>
          )}
          <div className="relative">
            <MapButton label="Map layers" active={chargersOn || trafficOn} expanded={layersOpen} onClick={() => setLayersOpen((v) => !v)}>
              <Layers className="h-5 w-5" />
            </MapButton>
            {layersOpen && (
              <>
                <button type="button" tabIndex={-1} aria-label="Close map layers" onClick={() => setLayersOpen(false)} className="fixed inset-0 z-10 cursor-default" />
                <div role="group" aria-label="Map layers" className="absolute right-full top-0 z-20 mr-2 w-64 max-w-[calc(100vw-5rem)] rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 shadow-lg">
                  <SwitchRow checked={chargersOn} onChange={setChargersOn}>
                    <span className="flex items-center gap-2 text-sm text-[var(--text)]"><BatteryCharging className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />Charging stations</span>
                  </SwitchRow>
                  <SwitchRow checked={!!config?.buildings_3d} onChange={setBuildings3d}>
                    <span className="flex items-center gap-2 text-sm text-[var(--text)]"><Building2 className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />3D buildings</span>
                    <span className="block pl-6 text-xs text-[var(--text-muted)]">When you zoom in close. On your phone too.</span>
                  </SwitchRow>
                  {config?.traffic && (
                    <SwitchRow checked={trafficOn} onChange={setTrafficOn}>
                      <span className="flex items-center gap-2 text-sm text-[var(--text)]"><TrafficCone className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />Traffic</span>
                      <span className="block pl-6 text-xs text-[var(--text-muted)]">Turns itself off after 10 minutes</span>
                    </SwitchRow>
                  )}
                </div>
              </>
            )}
          </div>
          {Math.abs(bearing) > 1 && (
            <MapButton label="Turn the map so north is up" onClick={() => map.current?.resetNorth()}>
              <ArrowUp className="h-5 w-5" style={{ transform: `rotate(${-bearing}deg)` }} />
            </MapButton>
          )}
          {/* A mouse has no pinch: zoom buttons on a big screen. */}
          <div className="hidden flex-col overflow-hidden rounded-full border border-[var(--border)] bg-[var(--surface)] shadow-lg md:flex">
            <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => map.current?.zoomIn()} className="flex h-10 w-[42px] items-center justify-center text-[var(--text)] hover:bg-[var(--hover)]">
              <Plus className="h-5 w-5" />
            </button>
            <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => map.current?.zoomOut()} className="flex h-10 w-[42px] items-center justify-center border-t border-[var(--border)] text-[var(--text)] hover:bg-[var(--hover)]">
              <Minus className="h-5 w-5" />
            </button>
          </div>
        </div>
        {chargersOn && (
          <div className="absolute right-14 top-[4.5rem] z-10 flex max-w-[calc(100%-5rem)] flex-wrap justify-end gap-1 md:top-3 md:right-16">
            {PLUGS.map((p) => (
              <Chip key={p} on={plug === p} onClick={() => setPlug(plug === p ? null : p)}>{p}</Chip>
            ))}
            <Chip on={minKw === 50} onClick={() => setMinKw(minKw === 50 ? null : 50)}>Fast (50 kW+)</Chip>
            {route && <Chip on={alongRoute} onClick={() => setAlongRoute((v) => !v)}>On my route</Chip>}
          </div>
        )}
        <SendToPhone link={sendToPhone?.link ?? null} fromHere={sendToPhone?.fromHere ?? false} onClose={() => setSendToPhone(null)} />
      </div>
    </Shell>
  );
}

function Shell({ embedded, children }: { embedded: boolean; children: React.ReactNode }) {
  return <div className={embedded ? "h-full w-full" : "fixed inset-0 bg-[var(--bg)]"}>{children}</div>;
}

function MapButton({ label, active, expanded, onClick, children }: { label: string; active?: boolean; /** It opens a menu: whether that's open. */ expanded?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={expanded === undefined ? active : undefined}
      aria-expanded={expanded}
      className={`flex h-11 w-11 items-center justify-center rounded-full border shadow-lg transition ${active ? "border-transparent bg-[var(--accent-strong)] text-white" : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--hover)]"}`}
    >
      {children}
    </button>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className={`inline-flex min-h-10 items-center rounded-full border px-3 text-xs shadow md:min-h-0 md:px-2.5 md:py-1 ${on ? "border-transparent bg-[var(--accent-strong)] font-medium text-white" : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--hover)]"}`}>
      {children}
    </button>
  );
}

function ResultRow({ result, onPick, id, active, from }: { result: SearchResult; onPick: () => void; /** In a list the arrow keys move through. */ id?: string; active?: boolean; /** Where you are, to say how far each is. */ from?: { lat: number; lon: number } | null }) {
  const Icon = KIND_ICON[result.kind] ?? MapPin;
  const away = from ? distanceKm(from, result) : null;
  return (
    <button type="button" id={id} role={id ? "option" : undefined} aria-selected={id ? !!active : undefined} tabIndex={id ? -1 : undefined} onClick={onPick} className={`flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-[var(--hover)] ${active ? "bg-[var(--hover)]" : ""}`}>
      <Icon className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
      <span className="min-w-0">
        <span className="block truncate text-sm text-[var(--text)]">{result.name}</span>
        {result.address && <span className="block truncate text-xs text-[var(--text-muted)]">{result.address}</span>}
      </span>
      {away != null && away >= 0.1 && <span className="ml-auto shrink-0 pl-2 text-xs text-[var(--text-muted)]">{formatKm(away)}</span>}
    </button>
  );
}

function Row({ icon: Icon, look, title, detail, onClick, trailing }: { icon: typeof Car; look?: { colour: string; svg: string }; title: string; detail?: string | null; onClick?: () => void; trailing?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1 pr-2 hover:bg-[var(--hover)]">
      <button type="button" onClick={onClick} className="flex min-w-0 flex-1 items-center gap-3 px-4 py-2.5 text-left">
        {look ? (
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke={look.colour} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0" dangerouslySetInnerHTML={{ __html: look.svg }} />
        ) : (
          <Icon className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
        )}
        <span className="min-w-0">
          <span className="block truncate text-sm text-[var(--text)]">{title}</span>
          {detail && <span className="block truncate text-xs text-[var(--text-muted)]">{detail}</span>}
        </span>
      </button>
      {trailing}
    </div>
  );
}

function SmallIcon({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)] md:h-8 md:w-8">
      {children}
    </button>
  );
}

function Heading({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between px-4 pb-1 pt-3">
      <h2 className="text-xs font-medium text-[var(--text-muted)]">{children}</h2>
      {action}
    </div>
  );
}

function HomePanel(p: {
  nearby: React.ReactNode;
  home?: SavedPlace;
  work?: SavedPlace;
  mapTheme: MapTheme;
  onMapTheme: (theme: MapTheme) => void;
  /** On a phone with the app: open the driving map with nowhere to go. */
  onDrive?: () => void;
  places: SavedPlace[];
  recents: Spot[];
  parked: { lat: number; lon: number; note: string | null; at: string } | null;
  onGo: (s: Spot) => void;
  onShow: (s: Spot) => void;
  onPark: () => void;
  onUnpark: () => void;
  onRemove: (row: SavedPlace) => void;
  onClearRecents: () => void;
  onTimeline: () => void;
  onPeople: () => void;
  onOffline: () => void;
  offlineAreas: number;
  usual: PreferredRoute[];
  onGoUsual: (r: PreferredRoute) => void;
  onRemoveUsual: (r: PreferredRoute) => void;
  onToleranceUsual: (id: string, minutes: number) => void;
  friends: number;
  config: { attribution: string; osm_data: string | null; built_at: string | null } | null;
}) {
  const lists = useMemo(() => {
    const out = new Map<string, SavedPlace[]>();
    for (const row of p.places) {
      const name = row.kind === "list" && row.list_name ? row.list_name : "Favourites";
      out.set(name, [...(out.get(name) ?? []), row]);
    }
    return [...out.entries()];
  }, [p.places]);
  return (
    <div className="pb-3">
      <div className="grid grid-cols-2 gap-2 p-3">
        <Shortcut icon={Home} label="Home" detail={p.home?.address ?? p.home?.name ?? "Search, then save as Home"} onClick={p.home ? () => p.onGo({ ...p.home!, name: "Home" }) : undefined} />
        <Shortcut icon={Briefcase} label="Work" detail={p.work?.address ?? p.work?.name ?? "Search, then save as Work"} onClick={p.work ? () => p.onGo({ ...p.work!, name: "Work" }) : undefined} />
      </div>
      {p.onDrive && <Row icon={Navigation} title="Just drive" detail="Follow the map with your speed, no destination" onClick={p.onDrive} />}
      {p.parked ? (
        <Row
          icon={ParkingCircle}
          title="Your car"
          detail={`Parked ${new Date(p.parked.at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`}
          onClick={() => p.onGo({ lat: p.parked!.lat, lon: p.parked!.lon, name: "Your car" })}
          trailing={<SmallIcon label="Forget where you parked" onClick={p.onUnpark}><X className="h-4 w-4" /></SmallIcon>}
        />
      ) : (
        <Row icon={ParkingCircle} title="Save where you parked" onClick={p.onPark} />
      )}
      {p.nearby}
      <Row icon={Clock} title="Your timeline" detail="Where you've been, by day" onClick={p.onTimeline} />
      <Row icon={Users} title="Live location" detail={p.friends ? `${p.friends} sharing with you` : "Share where you are with family"} onClick={p.onPeople} />
      <Row
        icon={CloudDownload}
        title="Offline areas"
        detail={p.offlineAreas ? `${p.offlineAreas} ${p.offlineAreas === 1 ? "area" : "areas"} kept on your phone for no signal` : "Keep the map on your phone for no signal"}
        onClick={p.onOffline}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
        <SunMoon className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-[var(--text)]">Map colours</span>
          <span className="block truncate text-xs text-[var(--text-muted)]">{p.mapTheme === "auto" ? "Dark from sunset to sunrise where you are" : "Stays this way day and night"}</span>
        </span>
        <Choice label="Map colours" value={p.mapTheme} onChange={p.onMapTheme} options={MAP_THEMES} className="pl-7" />
      </div>
      {p.usual.length > 0 && (
        <div>
          <Heading>Your usual routes</Heading>
          {p.usual.map((r) => (
            <div key={r.id}>
              <Row icon={RouteIcon} title={r.name} onClick={() => p.onGoUsual(r)} trailing={<SmallIcon label={`Stop using ${r.name}`} onClick={() => p.onRemoveUsual(r)}><Trash2 className="h-4 w-4" /></SmallIcon>} />
              <div className="px-4 pb-2 pl-11">
                <p className="mb-1 text-xs text-[var(--text-muted)]">Suggest another way if it saves</p>
                <Choice
                  label={`Suggest another way than ${r.name} if it saves`}
                  value={r.tolerance_minutes}
                  onChange={(m) => p.onToleranceUsual(r.id, m)}
                  options={[...new Set([5, 10, 15, 20, 30, r.tolerance_minutes])].sort((a, b) => a - b).map((m) => ({ value: m, label: `${m} min` }))}
                />
              </div>
            </div>
          ))}
        </div>
      )}
      {lists.map(([name, rows]) => (
        <div key={name}>
          <Heading>{name}</Heading>
          {rows.map((row) => (
            <Row key={row.id} icon={row.kind === "list" ? List : Bookmark} look={placeLook(row)} title={row.name} detail={row.address} onClick={() => p.onShow(row)} trailing={<SmallIcon label={`Remove ${row.name}`} onClick={() => p.onRemove(row)}><Trash2 className="h-4 w-4" /></SmallIcon>} />
          ))}
        </div>
      ))}
      {p.recents.length > 0 && (
        <>
          <Heading action={<button type="button" onClick={p.onClearRecents} className="-my-2 -mr-2 inline-flex min-h-10 items-center px-2 text-xs text-[var(--text-muted)] hover:text-[var(--text)] md:min-h-8">Clear</button>}>Recent</Heading>
          {p.recents.slice(0, 6).map((r) => (
            <Row key={`${r.lat},${r.lon}`} icon={Clock} title={r.name} detail={r.address} onClick={() => p.onShow(r)} />
          ))}
        </>
      )}
      {p.config?.built_at && (
        <p className="px-4 pt-3 text-xs text-[var(--text-muted)]">
          Map data from {new Date(p.config.osm_data || p.config.built_at).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })}. {p.config.attribution}
        </p>
      )}
    </div>
  );
}

function Shortcut({ icon: Icon, label, detail, onClick }: { icon: typeof Car; label: string; detail: string; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} disabled={!onClick} className="rounded-xl border border-[var(--border)] p-3 text-left transition enabled:hover:bg-[var(--hover)]">
      <span className="flex items-center gap-2 text-sm font-medium text-[var(--text)]"><Icon className="h-4 w-4 text-[var(--accent-text)]" />{label}</span>
      <span className="mt-0.5 block truncate text-xs text-[var(--text-muted)]">{detail}</span>
    </button>
  );
}

function PanelHeader({ title, detail, onClose }: { title: string; detail?: string | null; onClose: () => void }) {
  return (
    <div className="flex items-start gap-2 px-4 pt-3">
      <div className="min-w-0 flex-1">
        <h1 className="text-base font-semibold text-[var(--text)]">{title}</h1>
        {detail && <p className="mt-0.5 text-sm text-[var(--text-muted)]">{detail}</p>}
      </div>
      <SmallIcon label="Close" onClick={onClose}><X className="h-4 w-4" /></SmallIcon>
    </div>
  );
}

function PrimaryButton({ icon: Icon, children, onClick, className }: { icon: typeof Car; children: React.ReactNode; onClick: () => void; className?: string }) {
  return (
    <button type="button" onClick={onClick} className={cn("inline-flex h-10 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-[var(--accent-strong)] px-4 text-sm font-medium text-white hover:opacity-90", className)}>
      <Icon className="h-4 w-4 shrink-0" />{children}
    </button>
  );
}

function PlacePanel({ place, isHome, isWork, already, you, onRemove, onEdited, onClose, onDirections, onDirectionsFrom, onSave, addTo }: {
  place: SearchResult;
  isHome: boolean;
  isWork: boolean;
  already?: SavedPlace;
  you: { lat: number; lon: number } | null;
  onRemove: (row: SavedPlace) => void;
  onEdited: () => void;
  onClose: () => void;
  onDirections: () => void;
  /** Use this place as the start instead of where you are. */
  onDirectionsFrom: () => void;
  onSave: (kind: SavedPlace["kind"], list?: string, look?: { name: string; icon: string; colour: string }) => void;
  addTo?: () => void;
}) {
  const [picking, setPicking] = useState<"save" | "list" | null>(null);
  const [more, setMore] = useState(false);
  const [shareWays, setShareWays] = useState(false);
  const navigate = useNavigate();
  const title = already?.name ?? place.name;
  const away = you ? distanceKm(you, place) : null;
  const share = async () => {
    const url = `${window.location.origin}${mapsPinLink(place.lat, place.lon, title)}`;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title, text: place.address ? `${title}, ${place.address}` : title, url });
        return;
      } catch (e) {
        // Closed without sharing: nothing more to do.
        if (e instanceof DOMException && e.name === "AbortError") return;
      }
    }
    await copyText(url, "Link copied. It opens this place for anyone signed in to this Promptly.");
  };
  return (
    <div className="pb-4">
      <PanelHeader title={title} detail={place.address ?? already?.address ?? (place.category ? place.category.replaceAll("_", " ") : null)} onClose={onClose} />
      {away != null && away >= 0.05 && <p className="px-4 pt-0.5 text-xs text-[var(--text-muted)]">{formatKm(away)} from you, in a straight line</p>}
      <div className="flex gap-2 px-4 pt-3">
        <PrimaryButton icon={Navigation} onClick={onDirections}>Directions</PrimaryButton>
        {!addTo && (
          <button type="button" onClick={onDirectionsFrom} title="Directions from here" className="inline-flex h-10 shrink-0 items-center gap-2 rounded-xl border border-[var(--border)] px-3 text-sm text-[var(--text)] hover:bg-[var(--hover)]">
            <MapPin className="h-4 w-4" />From here
          </button>
        )}
        {addTo && (
          <button type="button" onClick={addTo} className="inline-flex h-10 items-center gap-2 rounded-xl border border-[var(--border)] px-3 text-sm text-[var(--text)] hover:bg-[var(--hover)]">
            <Plus className="h-4 w-4" />Add stop
          </button>
        )}
      </div>
      {/* One row: what it already is (Home, Work, Saved) reads as a fact with a tick;
          the rest are things you can do, and the rarer ones are under More. */}
      <div className="flex items-center gap-2 px-4 pt-3">
        {isHome || isWork ? (
          <SavedMark icon={isHome ? Home : Briefcase}>{isHome ? "Home" : "Work"}</SavedMark>
        ) : already ? (
          <SavedMark icon={Check} onEdit={() => setPicking(picking === "save" ? null : "save")} label={`Saved${already.kind === "list" && already.list_name ? ` in ${already.list_name}` : ""}. Change its name or icon, or remove it`}>
            {already.kind === "list" && already.list_name ? already.list_name : "Saved"}
          </SavedMark>
        ) : (
          <SaveButton icon={Bookmark} on={picking === "save"} onClick={() => setPicking(picking === "save" ? null : "save")}>Save</SaveButton>
        )}
        <SaveButton icon={Share2} onClick={() => setShareWays(true)}>Share</SaveButton>
        <ShareWaysSheet
          open={shareWays}
          onClose={() => setShareWays(false)}
          title="Share this place"
          what={title}
          onRooms={() => sendInRooms(navigate, { place: { name: title, address: place.address ?? already?.address ?? null, lat: place.lat, lon: place.lon } })}
          onOther={() => void share()}
        />
        <button
          type="button"
          onClick={() => setMore((v) => !v)}
          aria-expanded={more}
          className={`ml-auto inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs hover:bg-[var(--hover)] md:h-8 ${more ? "border-[var(--highlight)] text-[var(--accent-text)]" : "border-[var(--border)] text-[var(--text)]"}`}
        >
          <MoreHorizontal className="h-3.5 w-3.5" />More
        </button>
      </div>
      {more && (
        <div className="pt-1">
          {!already && !isHome && !isWork && (
            <MoreRow icon={List} onClick={() => {
              setPicking("list");
              setMore(false);
            }}>Add to a list</MoreRow>
          )}
          {!isHome && <MoreRow icon={Home} onClick={() => {
            onSave("home");
            setMore(false);
          }}>Set as Home</MoreRow>}
          {!isWork && <MoreRow icon={Briefcase} onClick={() => {
            onSave("work");
            setMore(false);
          }}>Set as Work</MoreRow>}
          <MoreRow icon={Copy} onClick={() => void copyText(`${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}`, "Coordinates copied")}>Copy coordinates</MoreRow>
        </div>
      )}
      <MoreDetails place={place} />
      {picking && (
        <SavePicker
          place={place}
          already={already}
          withList={picking === "list" || already?.kind === "list"}
          onDone={() => setPicking(null)}
          onRemove={onRemove}
          onEdited={onEdited}
          onSave={(list, look) => {
            onSave(list ? "list" : "favourite", list, look);
            setPicking(null);
          }}
        />
      )}
    </div>
  );
}

/** Hours, phone and website, from TomTom. Only when you ask: it tells TomTom which place. */
function MoreDetails({ place }: { place: SearchResult }) {
  const { data: config } = useQuery({ queryKey: ["maps-config"], queryFn: mapsApi.config, staleTime: 3_600_000 });
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  const [more, setMore] = useState<PlaceMore | null>(null);
  if (!config?.traffic || place.kind === "pin") return null;
  const ask = async () => {
    setState("loading");
    try {
      setMore(await mapsApi.placeMore(place.name, place.lat, place.lon));
      setState("idle");
    } catch {
      setState("failed");
    }
  };
  if (!more) {
    return (
      <div className="px-4 pt-3">
        <button type="button" onClick={() => void ask()} disabled={state === "loading"} className="text-xs text-[var(--accent-text)] hover:underline disabled:opacity-60">
          {state === "loading" ? "Looking it up…" : state === "failed" ? "Couldn't get details. Try again" : "More details"}
        </button>
        <span className="block text-xs text-[var(--text-muted)]">Hours, phone and website. Asks TomTom about this place.</span>
      </div>
    );
  }
  if (!more.found) return <p className="px-4 pt-3 text-xs text-[var(--text-muted)]">TomTom has no details for this place.</p>;
  const today = new Date().toLocaleDateString("en-CA");
  const hours = (more.hours ?? []).find((h) => h.date === today);
  return (
    <dl className="space-y-1 px-4 pt-3 text-sm">
      <div className="flex justify-between gap-3">
        <dt className="text-[var(--text-muted)]">Today</dt>
        <dd className="text-[var(--text)]">{hours ? `${hours.opens} to ${hours.closes}` : more.hours?.length ? "Closed" : "Hours not known"}</dd>
      </div>
      {more.phone && (
        <div className="flex justify-between gap-3">
          <dt className="text-[var(--text-muted)]">Phone</dt>
          <dd><a href={`tel:${more.phone.replace(/[^\d+]/g, "")}`} className="text-[var(--accent-text)] hover:underline">{more.phone}</a></dd>
        </div>
      )}
      {more.url && (
        <div className="flex justify-between gap-3">
          <dt className="text-[var(--text-muted)]">Website</dt>
          <dd className="min-w-0 truncate"><a href={more.url} target="_blank" rel="noreferrer noopener" className="text-[var(--accent-text)] hover:underline">{more.url.replace(/^https?:\/\//, "")}</a></dd>
        </div>
      )}
    </dl>
  );
}

/** Name it, and choose how it looks on your map. */
function SavePicker({ place, already, withList, onDone, onRemove, onEdited, onSave }: {
  place: SearchResult;
  already?: SavedPlace;
  withList: boolean;
  onDone: () => void;
  onRemove: (row: SavedPlace) => void;
  onEdited: () => void;
  onSave: (list: string | undefined, look: { name: string; icon: string; colour: string }) => void;
}) {
  const [name, setName] = useState(already?.name ?? place.name);
  const [listName, setListName] = useState(already?.list_name ?? "");
  const [icon, setIcon] = useState(already?.icon ?? (withList ? "star" : "bookmark"));
  const [colour, setColour] = useState(already?.colour ?? PLACE_COLOURS[1]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || (withList && !listName.trim())) return;
    if (!already) {
      onSave(withList ? listName.trim() : undefined, { name: name.trim(), icon, colour });
      return;
    }
    try {
      await mapsApi.editPlace(already.id, { name: name.trim(), icon, colour, ...(withList ? { list_name: listName.trim() } : {}) });
      onEdited();
      onDone();
    } catch (err) {
      toast.error(apiErrorMessage(err, "Couldn't save that."));
    }
  };
  const remove = () => {
    if (!already) return;
    onRemove(already);
    onDone();
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="mx-4 mt-3 space-y-3 rounded-xl border border-[var(--border)] p-3">
      <label className="block text-xs text-[var(--text-muted)]">
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} className="mt-1 h-10 w-full rounded-lg border border-[var(--border)] bg-transparent px-3 text-sm text-[var(--text)] outline-none" />
      </label>
      {withList && (
        <label className="block text-xs text-[var(--text-muted)]">
          List
          <input value={listName} onChange={(e) => setListName(e.target.value)} maxLength={80} placeholder="Places to try" className="mt-1 h-10 w-full rounded-lg border border-[var(--border)] bg-transparent px-3 text-sm text-[var(--text)] outline-none" />
        </label>
      )}
      <fieldset>
        <legend className="mb-1 text-xs text-[var(--text-muted)]">Icon</legend>
        <div className="grid grid-cols-5 gap-1">
          {PLACE_ICONS.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => setIcon(option.id)}
              aria-label={option.label}
              aria-pressed={icon === option.id}
              title={option.label}
              className="flex h-10 items-center justify-center rounded-lg border hover:bg-[var(--hover)] md:h-9"
              style={{ borderColor: icon === option.id ? colour : "transparent", color: icon === option.id ? colour : "var(--text-muted)" }}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" dangerouslySetInnerHTML={{ __html: PLACE_ICON_SVG[option.id] }} />
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-1 text-xs text-[var(--text-muted)]">Colour</legend>
        <div className="flex flex-wrap gap-2">
          {PLACE_COLOURS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setColour(c)}
              aria-label={`Colour ${c}`}
              aria-pressed={colour === c}
              className="h-10 w-10 rounded-full border-2 md:h-7 md:w-7"
              style={{ backgroundColor: c, borderColor: colour === c ? "var(--text)" : "transparent" }}
            />
          ))}
        </div>
      </fieldset>
      <div className="flex items-center gap-2">
        <button type="submit" className="h-10 rounded-lg bg-[var(--accent-strong)] md:h-9 px-4 text-sm font-medium text-white hover:opacity-90">{already ? "Save changes" : "Save"}</button>
        <button type="button" onClick={onDone} className="h-10 rounded-lg px-3 md:h-9 text-sm text-[var(--text)] hover:bg-[var(--hover)]">Cancel</button>
        {already && <button type="button" onClick={remove} className="ml-auto h-10 rounded-lg md:h-9 px-3 text-sm text-[var(--danger,#c0392b)] hover:bg-[var(--hover)]">Remove</button>}
      </div>
    </form>
  );
}

/** What this place already is: a fact with a tick, not something to press. A
 *  saved place can still be opened to rename or remove (the small "Edit"). */
function SavedMark({ icon: Icon, children, onEdit, label }: { icon: typeof Car; children: React.ReactNode; onEdit?: () => void; label?: string }) {
  return (
    <span className="inline-flex h-10 min-w-0 items-center gap-1.5 rounded-full bg-[color-mix(in_srgb,var(--text)_9%,transparent)] pl-3 pr-1 text-xs font-medium text-[var(--accent-text)] md:h-8">
      <Icon className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 truncate pr-2">{children}</span>
      {onEdit && (
        <button type="button" onClick={onEdit} aria-label={label} className="inline-flex h-8 shrink-0 items-center rounded-full px-2 text-xs font-normal text-[var(--text-muted)] underline hover:text-[var(--text)] md:h-6">
          Edit
        </button>
      )}
    </span>
  );
}

function MoreRow({ icon: Icon, children, onClick }: { icon: typeof Car; children: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left text-sm text-[var(--text)] hover:bg-[var(--hover)] md:min-h-9">
      <Icon className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />{children}
    </button>
  );
}

function SaveButton({ icon: Icon, on, children, onClick }: { icon: typeof Car; on?: boolean; children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on === undefined ? undefined : on}
      className={`inline-flex h-10 items-center gap-1.5 rounded-full border px-3 text-xs hover:bg-[var(--hover)] md:h-8 ${on ? "border-[var(--highlight)] font-medium text-[var(--accent-text)]" : "border-[var(--border)] text-[var(--text)]"}`}
    >
      <Icon className="h-3.5 w-3.5" />{children}
    </button>
  );
}

function ChargerPanel({ charger, onClose, onDirections, addTo }: { charger: Charger; onClose: () => void; onDirections: () => void; addTo?: () => void }) {
  return (
    <div className="pb-4">
      <PanelHeader title={charger.name} detail={charger.operator !== charger.name ? charger.operator : null} onClose={onClose} />
      <div className="flex gap-2 px-4 pt-3">
        <PrimaryButton icon={Navigation} onClick={onDirections}>Directions</PrimaryButton>
        {addTo && (
          <button type="button" onClick={addTo} className="inline-flex h-10 items-center gap-2 rounded-xl border border-[var(--border)] px-3 text-sm text-[var(--text)] hover:bg-[var(--hover)]">
            <Plus className="h-4 w-4" />Add stop
          </button>
        )}
      </div>
      <dl className="space-y-1.5 px-4 pt-3 text-sm">
        {charger.sockets.length === 0 && <p className="text-[var(--text-muted)]">Plug types aren't recorded for this station.</p>}
        {charger.sockets.map((s) => (
          <div key={s.type} className="flex justify-between gap-3">
            <dt className="text-[var(--text)]">{s.type}{s.count ? ` × ${s.count}` : ""}</dt>
            <dd className="text-[var(--text-muted)]">{s.kw ? `${s.kw} kW` : ""}</dd>
          </div>
        ))}
        {charger.hours && <div className="flex justify-between gap-3"><dt className="text-[var(--text-muted)]">Hours</dt><dd className="text-right text-[var(--text)]">{charger.hours}</dd></div>}
        {charger.fee && <div className="flex justify-between gap-3"><dt className="text-[var(--text-muted)]">Costs money</dt><dd className="text-[var(--text)]">{charger.fee === "no" ? "No" : charger.fee === "yes" ? "Yes" : charger.fee}</dd></div>}
      </dl>
      <p className="px-4 pt-3 text-xs text-[var(--text-muted)]">Whether it's free right now isn't known.</p>
    </div>
  );
}

function SortableStop({ stop, index, total, onRemove }: { stop: StopRow; index: number; total: number; onRemove?: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id: stop.key });
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className="flex items-center gap-2 bg-[var(--surface)] py-0.5">
      <button type="button" aria-label={`Move ${stop.name}`} className="-ml-2 flex h-10 w-8 shrink-0 cursor-grab touch-none items-center justify-center text-[var(--text-muted)] md:h-8" {...attributes} {...listeners}>
        <GripVertical className="h-4 w-4" />
      </button>
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-strong)] text-xs font-semibold text-white">{String.fromCharCode(65 + index)}</span>
      <span className="min-w-0 flex-1 truncate text-sm text-[var(--text)]">{stop.name}</span>
      {total > 2 && onRemove && <SmallIcon label={`Remove ${stop.name}`} onClick={onRemove}><X className="h-4 w-4" /></SmallIcon>}
    </li>
  );
}

/** What can be looked for, as a row of small buttons. */
function NearbyChips({ on, onPick }: { on: string | null; onPick: (id: string | null) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {NEARBY.map((c) => (
        <Chip key={c.id} on={on === c.id} onClick={() => onPick(on === c.id ? null : c.id)}>{c.label}</Chip>
      ))}
    </div>
  );
}

/** Fuel, food and so on around you, closest first. */
function NearbyPanel({ centre, onShow, onMarks }: { centre: () => { lat: number; lon: number } | null; onShow: (r: SearchResult) => void; onMarks: (rows: SearchResult[]) => void }) {
  const [category, setCategory] = useState<string | null>(null);
  const [at, setAt] = useState<{ lat: number; lon: number } | null>(null);
  const { data, isFetching, isError } = useQuery({
    queryKey: ["maps-nearby", category, at?.lat, at?.lon],
    queryFn: () => mapsApi.nearby(category!, at!.lat, at!.lon),
    enabled: !!category && !!at,
    staleTime: 300_000,
  });
  useEffect(() => onMarks(category ? (data ?? []) : []), [category, data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onMarks([]), []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="px-3 pb-2">
      <NearbyChips on={category} onPick={(id) => {
        setAt(centre());
        setCategory(id);
      }} />
      {category && (
        <div className="-mx-3 mt-1">
          {isFetching && <p className="px-4 py-2 text-xs text-[var(--text-muted)]">Looking nearby…</p>}
          {isError && <p className="px-4 py-2 text-xs text-[var(--text-muted)]">Couldn't look that up.</p>}
          {!isFetching && !isError && data?.length === 0 && <p className="px-4 py-2 text-xs text-[var(--text-muted)]">Nothing close to here.</p>}
          {(data ?? []).slice(0, 8).map((r, i) => (
            <button key={i} type="button" onClick={() => onShow(r)} className="flex w-full items-center justify-between gap-3 px-4 py-2 text-left hover:bg-[var(--hover)]">
              <span className="min-w-0">
                <span className="block truncate text-sm text-[var(--text)]">{r.name}</span>
                {r.address && <span className="block truncate text-xs text-[var(--text-muted)]">{r.address}</span>}
              </span>
              {r.distance_m != null && <span className="shrink-0 text-xs text-[var(--text-muted)]">{formatKm(r.distance_m / 1000)}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** What's on the way, with how long stopping there adds. */
function OnTheWay({ route, stops, mode, onAdd, onMarks }: { route: Route; stops: StopRow[]; mode: Mode; onAdd: (r: SearchResult) => void; onMarks: (rows: SearchResult[]) => void }) {
  const [category, setCategory] = useState<string | null>(null);
  const shapes = route.legs.map((l) => l.shape);
  const { data, isFetching, isError } = useQuery({
    queryKey: ["maps-on-the-way", category, shapes.join("|").length, stops[0]?.lat, stops[stops.length - 1]?.lat],
    queryFn: () => mapsApi.nearbyAlong(category!, shapes, stops[0], stops[stops.length - 1], mode),
    enabled: !!category,
    staleTime: 300_000,
  });
  useEffect(() => onMarks(category ? (data ?? []) : []), [category, data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onMarks([]), []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="px-4 pt-3">
      <p className="mb-1.5 text-xs text-[var(--text-muted)]">Or stop on the way</p>
      <NearbyChips on={category} onPick={setCategory} />
      {category && (
        <div className="-mx-4 mt-1">
          {isFetching && <p className="px-4 py-2 text-xs text-[var(--text-muted)]">Looking along your route…</p>}
          {isError && <p className="px-4 py-2 text-xs text-[var(--text-muted)]">Couldn't look that up.</p>}
          {!isFetching && !isError && data?.length === 0 && <p className="px-4 py-2 text-xs text-[var(--text-muted)]">Nothing close to this route.</p>}
          {(data ?? []).map((r, i) => (
            <button key={i} type="button" onClick={() => {
              setCategory(null);
              onAdd(r);
            }} className="flex w-full items-center justify-between gap-3 px-4 py-2 text-left hover:bg-[var(--hover)]">
              <span className="min-w-0">
                <span className="block truncate text-sm text-[var(--text)]">{r.name}</span>
                {r.address && <span className="block truncate text-xs text-[var(--text-muted)]">{r.address}</span>}
              </span>
              {r.adds_seconds != null && (
                <span className="shrink-0 text-xs text-[var(--text-muted)]">{r.adds_seconds < 60 ? "No extra time" : `+${formatDuration(r.adds_seconds)}`}</span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function RoutePanel(p: {
  via: { lat: number; lon: number; name: string }[];
  pickingVia: boolean;
  onPickVia: (on: boolean) => void;
  onRemoveVia: (index: number) => void;
  onMarks: (rows: SearchResult[]) => void;
  onAddOnWay: (r: SearchResult) => void;
  stops: StopRow[];
  mode: Mode;
  setMode: (m: Mode) => void;
  avoid: { tolls: boolean; highways: boolean; ferries: boolean };
  setAvoid: (a: { tolls: boolean; highways: boolean; ferries: boolean }) => void;
  routes: Route[];
  selected: number;
  setSelected: (i: number) => void;
  routing: boolean;
  error: string | null;
  adding: boolean;
  setAdding: (v: boolean) => void;
  findingYou: boolean;
  locationProblem: string | null;
  onRetryLocation: () => void;
  onChooseStart: () => void;
  results?: SearchResult[];
  query: string;
  setQuery: (q: string) => void;
  onClose: () => void;
  onChange: (rows: StopRow[]) => void;
  onBestOrder: () => void;
  onPrefer: () => void;
  onStopPreferring: (id: string) => void;
  onStart: () => void;
  /** Save this route's roads as an offline area (absent when the server has offline maps off). */
  onSaveOffline?: () => void;
  savingOffline: boolean;
  onAddStop: (s: Spot) => void;
  /** Places one tap away when choosing a start or a stop: Home, Work, the car, recent ones. */
  quickStops: SearchResult[];
  /** The one stop so far is the start ("Directions from here"). */
  addingEnd: boolean;
  /** Waiting for a tap on the map to add a stop. */
  pickingStop: boolean;
  onPickStop: (on: boolean) => void;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const [showSteps, setShowSteps] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [shareWays, setShareWays] = useState(false);
  const navigate = useNavigate();
  const route = p.routes[p.selected];
  const avoiding = Object.values(p.avoid).filter(Boolean).length;
  const android = isAndroidDevice();
  // Worth saying only when there's a choice.
  const fastest = p.routes.length > 1 ? p.routes.reduce((best, r, i) => (routeSeconds(r) < routeSeconds(p.routes[best]) ? i : best), 0) : -1;
  const arriving = (r: Route) => new Date(Date.now() + routeSeconds(r) * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  // "On my way": the words and a link to the place, through the phone's own share
  // sheet (a message, P Rooms, anything), or copied where there isn't one.
  const arrivalWords = () => {
    const to = p.stops[p.stops.length - 1];
    return route && to ? `On my way to ${to.name}. I should get there about ${arriving(route)}.` : null;
  };
  // The same words into a Rooms conversation, with the place as a card.
  const arrivalInRooms = () => {
    const to = p.stops[p.stops.length - 1];
    const text = arrivalWords();
    if (!to || !text) return;
    sendInRooms(navigate, { text, place: { name: to.name, address: to.address ?? null, lat: to.lat, lon: to.lon } });
  };
  const shareArrival = async () => {
    const to = p.stops[p.stops.length - 1];
    const text = arrivalWords();
    if (!route || !to || !text) return;
    const url = `${window.location.origin}${mapsPinLink(to.lat, to.lon, to.name)}`;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ text, url });
        return;
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") return;
      }
    }
    await copyText(`${text} ${url}`, "Copied. Paste it into a message.");
  };
  const drop = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = p.stops.findIndex((s) => s.key === e.active.id);
    const to = p.stops.findIndex((s) => s.key === e.over!.id);
    p.onChange(arrayMove(p.stops, from, to));
  };
  // Adding a stop is the whole panel: what you type, and what it found, above the keyboard.
  if (p.adding) {
    return (
      <div className="pb-4">
        <div className="sticky top-0 z-10 flex items-center gap-2 bg-[var(--surface)] px-3 pb-1 pt-2">
          <SmallIcon label="Back to the route" onClick={() => {
            p.setQuery("");
            p.setAdding(false);
          }}><ArrowLeft className="h-4 w-4" /></SmallIcon>
          <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border border-[var(--border)] px-2">
            <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
            <input autoFocus value={p.query} onChange={(e) => p.setQuery(e.target.value)} placeholder={p.stops.length === 1 ? (p.addingEnd ? "Where to?" : "Start from where?") : "Add a stop"} aria-label="Add a stop" className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text)] outline-none placeholder:text-[var(--text-muted)]" />
          </div>
        </div>
        <button type="button" onClick={() => p.onPickStop(true)} className="flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left text-sm text-[var(--text)] hover:bg-[var(--hover)]">
          <MapPin className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
          <span className="min-w-0 flex-1">Choose on the map</span>
        </button>
        {p.query.trim().length > 1 ? (
          (p.results ?? []).slice(0, 8).map((r, i) => <ResultRow key={i} result={r} onPick={() => p.onAddStop(r)} />)
        ) : !route ? (
          // Nothing typed, no route yet: the places you most likely mean.
          p.quickStops.map((r, i) => <ResultRow key={i} result={r} onPick={() => p.onAddStop(r)} />)
        ) : p.mode !== "walk" && (
          <OnTheWay route={route} stops={p.stops} mode={p.mode} onMarks={p.onMarks} onAdd={(r) => {
            p.onAddOnWay(r);
            p.setAdding(false);
          }} />
        )}
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center gap-2 px-3 pt-1 md:pt-3">
        <SmallIcon label="Back" onClick={p.onClose}><ArrowLeft className="h-4 w-4" /></SmallIcon>
        <div role="radiogroup" aria-label="How you're travelling" className="flex flex-1 gap-1">
          {MODES.map((m) => (
            <button key={m.id} type="button" role="radio" aria-checked={p.mode === m.id} onClick={() => p.setMode(m.id)} className={`inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg text-sm md:h-9 ${p.mode === m.id ? "bg-[var(--hover)] font-medium text-[var(--text)]" : "text-[var(--text-muted)] hover:bg-[var(--hover)]"}`}>
              <m.icon className="h-4 w-4" />{m.label}
            </button>
          ))}
        </div>
      </div>

      <div className="px-4 pt-2">
        {p.pickingStop && (
          <div role="status" className="mb-1 flex items-center gap-2 rounded-lg bg-[color-mix(in_srgb,var(--text)_7%,transparent)] px-3 py-2 text-sm text-[var(--accent-text)]">
            <MapPin className="h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1">{p.stops.length === 1 ? (p.addingEnd ? "Tap the map where you're going." : "Tap the map where you're starting from.") : "Tap the map to add a stop."}</span>
            <button type="button" onClick={() => p.onPickStop(false)} className="inline-flex min-h-10 items-center px-1 text-xs underline md:min-h-0">Cancel</button>
          </div>
        )}
        {p.findingYou && (
          <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1 text-sm text-[var(--text-muted)]">
            <span className="min-w-0 flex-1 basis-40">{p.locationProblem ?? "Finding your location…"}</span>
            {p.locationProblem && (
              <button type="button" onClick={p.onRetryLocation} className="inline-flex min-h-10 items-center text-xs font-medium text-[var(--accent-text)] md:min-h-0">Try again</button>
            )}
            <button type="button" onClick={p.onChooseStart} className="inline-flex min-h-10 items-center text-xs font-medium text-[var(--accent-text)] md:min-h-0">Start somewhere else</button>
          </div>
        )}
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={drop}>
          <SortableContext items={p.stops.map((s) => s.key)} strategy={verticalListSortingStrategy}>
            <ul>
              {p.stops.map((s, i) => (
                <SortableStop key={s.key} stop={s} index={i} total={p.stops.length} onRemove={() => p.onChange(p.stops.filter((x) => x.key !== s.key))} />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
        {p.via.map((v, i) => (
          <div key={i} className="flex items-center justify-between gap-2 text-xs text-[var(--text)]">
            <span className="min-w-0 truncate">Via {v.name}</span>
            <SmallIcon label={`Stop going via ${v.name}`} onClick={() => p.onRemoveVia(i)}><X className="h-3.5 w-3.5" /></SmallIcon>
          </div>
        ))}
        <div className="mt-1 flex flex-wrap gap-2">
          {p.stops.length < 20 && <SaveButton icon={Plus} onClick={() => p.setAdding(true)}>Add stop</SaveButton>}
          {p.stops.length > 1 && <SaveButton icon={ArrowUpDown} onClick={() => p.onChange([...p.stops].reverse())}>{p.stops.length === 2 ? "Swap" : "Reverse"}</SaveButton>}
          {p.stops.length > 3 && <SaveButton icon={Navigation} onClick={p.onBestOrder}>Best order</SaveButton>}
          {p.mode !== "walk" && (
            <SaveButton icon={SlidersHorizontal} on={avoiding > 0} onClick={() => setShowOptions((v) => !v)}>
              {avoiding > 0 ? `Options (${avoiding})` : "Options"}
            </SaveButton>
          )}
        </div>
      </div>

      {showOptions && p.mode !== "walk" && (
        <div className="space-y-2 px-4 pt-2">
          <div>
            {([["tolls", "Avoid tolls"], ...(p.mode === "drive" ? [["highways", "Avoid highways"]] : []), ["ferries", "Avoid ferries"]] as [keyof typeof p.avoid, string][]).map(([key, label]) => (
              <SwitchRow key={key} checked={p.avoid[key]} onChange={(on) => p.setAvoid({ ...p.avoid, [key]: on })}>
                <span className="text-sm text-[var(--text)]">{label}</span>
              </SwitchRow>
            ))}
          </div>
          {p.stops.length === 2 && (
            <div className="flex flex-wrap items-center gap-2">
              {p.pickingVia ? (
                <div className="flex items-center gap-2 text-xs text-[var(--accent-text)]">
                  <span>Tap the road you want to go along.</span>
                  <button type="button" onClick={() => p.onPickVia(false)} className="inline-flex min-h-10 items-center px-1 underline md:min-h-0">Cancel</button>
                </div>
              ) : p.via.length < 5 && (
                <SaveButton icon={MapPin} onClick={() => p.onPickVia(true)}>Go via a road</SaveButton>
              )}
              {route && !p.routing && (route.preferred ? (
                <button type="button" onClick={() => p.onStopPreferring(route.preferred!.id)} className="inline-flex min-h-10 items-center text-xs text-[var(--text-muted)] hover:underline md:min-h-0">Stop using this as your usual way</button>
              ) : (
                <SaveButton icon={RouteIcon} onClick={p.onPrefer}>Always go this way</SaveButton>
              ))}
            </div>
          )}
        </div>
      )}

      {p.routing && <RouteSkeleton />}
      {p.error && <p className="px-4 pt-3 text-sm text-[var(--danger,#c0392b)]">{p.error}</p>}

      {!p.routing && p.routes.length > 0 && (
        <ul className="pt-2">
          {p.routes.map((r, i) => (
            <li key={i}>
              <button type="button" onClick={() => p.setSelected(i)} aria-pressed={i === p.selected} className={`flex min-h-11 w-full items-center justify-between gap-3 px-4 py-1.5 text-left ${i === p.selected ? "bg-[var(--hover)]" : "hover:bg-[var(--hover)]"}`}>
                <span className="min-w-0">
                  <span className="text-[15px] font-semibold text-[var(--text)]">{formatDuration(routeSeconds(r))}</span>
                  <span className="ml-2 text-sm text-[var(--text-muted)]">{formatKm(r.km)} · Arrive {arriving(r)}</span>
                  {i === fastest && <span className="ml-2 inline-block rounded-full border border-[var(--highlight)] px-1.5 align-middle text-xs font-medium text-[var(--accent-text)]">Fastest</span>}
                  {r.avoids?.length ? <span className="block text-xs font-medium text-[#2F9E6E]">Goes around a closed road: {r.avoids.join(", ")}</span> : null}
                  {r.incidents?.some((i) => i.closed) && <span className="block text-xs font-medium text-[#C62828]">Road closed on this way</span>}
                  {r.preferred && <span className="block text-xs font-medium text-[var(--accent-text)]">Your usual way{(r.slower_seconds ?? 0) >= 60 ? `, ${formatDuration(r.slower_seconds ?? 0)} slower today` : ""}</span>}
                  <span className="block truncate text-xs text-[var(--text-muted)]">
                    {[r.via_name && `via ${r.via_name}`, r.toll && "Tolls", r.ferry && "Ferry"].filter(Boolean).join(" · ")}
                    {trafficLine(r) && (
                      <span className={(r.traffic?.adds_seconds ?? 0) >= 60 ? "text-[#D9730D] dark:text-[#F2B01E]" : undefined}>
                        {r.via_name || r.toll || r.ferry ? " · " : ""}{trafficLine(r)}
                      </span>
                    )}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {route && !p.routing && (
        <>
          {!route.traffic && <p className="px-4 pt-1 text-xs text-[var(--text-muted)]">Times come from road speeds, without live traffic.</p>}
          {(route.incidents?.length ?? 0) > 0 && (
            <ul className="px-4 pt-1">
              {route.incidents!.slice(0, 3).map((i) => (
                <li key={i.id} className="flex gap-2 py-0.5 text-xs">
                  <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full font-bold text-white ${i.closed || i.category === 1 ? "bg-[#C62828]" : "bg-[#EF8A1A]"}`}>!</span>
                  <span className="min-w-0 text-[var(--text)]">
                    {i.label}{i.from ? ` on ${i.from}` : ""}, {formatKm(i.along_km)} ahead{i.delay_seconds >= 60 ? `, adds ${formatDuration(i.delay_seconds)}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {showSteps && (
            <ol className="px-4 pt-3 text-sm">
              {route.legs.flatMap((l, li) => l.steps.map((s, si) => (
                <li key={`${li}-${si}`} className="flex gap-3 border-b border-[var(--border)] py-2 last:border-0">
                  <StepIcon type={s.type} />
                  <span className="min-w-0 flex-1 text-[var(--text)]">{s.text}</span>
                  {s.km > 0 && <span className="shrink-0 text-xs text-[var(--text-muted)]">{formatKm(s.km)}</span>}
                </li>
              )))}
            </ol>
          )}
          {/* Always there: everything above scrolls under it. */}
          <div className="sticky bottom-0 flex flex-wrap gap-2 bg-[var(--surface)] px-4 pb-3 pt-2" data-testid="route-actions">
            {/* Turn-by-turn runs in the Android app: anywhere else, the trip goes to your phone.
                "Send to my phone" is too long to share a line with the other three, so it gets its own. */}
            <PrimaryButton icon={android ? Navigation : Smartphone} onClick={p.onStart} className={android ? undefined : "basis-full"}>{android ? "Start" : "Send to my phone"}</PrimaryButton>
            {p.onSaveOffline && (
              <button type="button" onClick={p.onSaveOffline} disabled={p.savingOffline} aria-label="Save for offline" title="Save this route's roads for offline, on your phone" className={cn("inline-flex h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--border)] px-3 text-sm text-[var(--text)] hover:bg-[var(--hover)] disabled:opacity-50", !android && "flex-1")}>
                {p.savingOffline ? <Loader2 className="h-4 w-4 animate-spin" /> : <CloudDownload className="h-4 w-4" />}
                <span className="hidden sm:inline">Save for offline</span>
                <span className="sm:hidden">Offline</span>
              </button>
            )}
            <ShareWaysSheet
              open={shareWays}
              onClose={() => setShareWays(false)}
              title="Tell someone when you'll arrive"
              what={arrivalWords()}
              onRooms={arrivalInRooms}
              onOther={() => void shareArrival()}
            />
            <button type="button" onClick={() => setShareWays(true)} aria-label="Tell someone when you'll arrive" title="Tell someone when you'll arrive" className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] text-[var(--text)] hover:bg-[var(--hover)]">
              <Share2 className="h-4 w-4" />
            </button>
            <button type="button" onClick={() => setShowSteps((v) => !v)} aria-expanded={showSteps} className={cn("inline-flex h-10 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl border border-[var(--border)] px-3 text-sm text-[var(--text)] hover:bg-[var(--hover)]", !android && !p.onSaveOffline && "flex-1")}>
              Steps{showSteps ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
