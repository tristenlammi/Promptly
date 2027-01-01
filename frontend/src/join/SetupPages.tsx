import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";

import { joinApi, JOIN_SETUP_KEY, type MySetup, type OfferKey, type StepKey } from "@/api/invites";
import { openedByAndroidApp } from "@/lib/appLaunch";
import { isStandaloneDisplay } from "@/lib/installPrompt";
import { useAuthStore } from "@/store/authStore";

import { Frame, Main, Page, Quiet, Tick, Words } from "./parts";
import { answeredHere, needsApp, planFor, thisDevice, type Here, type Screen } from "./plan";
import { AppStep, HiStep, NotificationsStep, PasswordsStep, PhoneStep, PhotosStep, PictureStep } from "./steps";

/** Long enough to see the tick draw, short enough not to wait for it. */
const TICK_MS = 1100;

const OFFERS: OfferKey[] = ["photos", "passwords", "notifications"];

/** What the server said about it goes with the account too, so the first
 *  landing knows without asking. */
function useKeep() {
  const qc = useQueryClient();
  return useCallback(
    (next: MySetup) => {
      qc.setQueryData(JOIN_SETUP_KEY, next);
      useAuthStore.getState().patchSettings({ joining: next.joining ?? undefined });
      return next;
    },
    [qc]
  );
}

function useHere(): Here {
  const [here] = useState<Here>(() => {
    const device = thisDevice();
    return {
      device,
      // Opened from its own icon: then the app is on this phone.
      inApp: device !== "computer" && (isStandaloneDisplay() || openedByAndroidApp()),
      secure: window.isSecureContext,
    };
  });
  return here;
}

/**
 * ``/welcome``: getting set up after joining, one thing on each page: your
 * picture, notifications, saying hi. Every page can be left for later. What's
 * done is kept by the server, so it goes on where it was on whichever device
 * they open next.
 *
 * ``/welcome?for=photos`` (or passwords, notifications): the one thing Today
 * offered, on the same kind of page.
 */
export function SetupPages() {
  const [params] = useSearchParams();
  const { data, isLoading } = useQuery({
    queryKey: JOIN_SETUP_KEY,
    queryFn: joinApi.setup,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  if (isLoading) return <Frame>{null}</Frame>;
  // Someone whose account was made another way, or nothing to be had.
  if (!data) return <Navigate to="/today" replace />;
  const offer = params.get("for") as OfferKey | null;
  if (offer) return OFFERS.includes(offer) && data.offers[offer] ? <Offer key={offer} what={offer} data={data} /> : <Navigate to="/today" replace />;
  return <Pages data={data} />;
}

/** One thing ticked off, for as long as the tick takes to draw. */
function useTick(after: (k: Screen) => void) {
  const [ticked, setTicked] = useState<Screen | null>(null);
  const timer = useRef<number>();
  const then = useRef(after);
  then.current = after;
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const tick = useCallback((k: Screen) => {
    setTicked(k);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setTicked(null);
      then.current(k);
    }, TICK_MS);
  }, []);
  return [ticked, tick] as const;
}

const Ticked = ({ what }: { what: Screen }) => <Page id={`${what}-done`} badge={<Tick />} title={TICKED[what]} />;

function Pages({ data }: { data: MySetup }) {
  const me = useAuthStore((s) => s.user);
  const keep = useKeep();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const here = useHere();

  // Decided once, so the bar along the top never jumps about.
  const [handedOver] = useState(() => params.get("phone") === "1" && here.device !== "computer");
  const [plan] = useState(() => planFor(data.steps, here, handedOver));
  const [hello] = useState(() => params.get("hello") === "1" && !me?.avatar_url);
  const [picture, setPicture] = useState(hello);
  const [passed, setPassed] = useState<ReadonlySet<Screen>>(new Set());
  const [phone, setPhone] = useState(false);
  const pass = useCallback((k: Screen) => setPassed((p) => new Set(p).add(k)), []);
  const [ticked, tick] = useTick(pass);

  useEffect(() => {
    if (here.inApp && data.steps.some((s) => s.key === "app" && s.state !== "done")) {
      void joinApi.step("app", "done").then(keep, () => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const current = picture ? null : plan.find((k) => !passed.has(k));
  // Gone from the list once it's finished with: then there's nothing to say.
  const say = useCallback(
    (k: StepKey, state: "done" | "skipped") => {
      if (data.steps.some((s) => s.key === k)) void joinApi.step(k, state).then(keep, () => {});
    },
    [data.steps, keep]
  );
  const done = useCallback(
    (k: StepKey) => {
      tick(k);
      say(k, "done");
    },
    [tick, say]
  );

  // Done on another device, or noticed by the server, while this page was open.
  const noticed = !handedOver && current && data.steps.find((s) => s.key === current)?.state === "done";
  useEffect(() => {
    if (noticed && !ticked) done(current);
  }, [noticed, ticked, current, done]);

  const leave = async () => {
    try {
      keep(await joinApi.finish());
    } catch {
      // Not saved: they see these pages again next time, nothing is lost.
      useAuthStore.getState().patchSettings({ joining: undefined });
    }
    navigate("/today", { replace: true });
  };

  // Coming back to it (after the phone dropped the page), what they had
  // already been through still counts.
  const [before] = useState(() => (data.finished || handedOver ? 0 : answeredHere(data.steps, here)));
  // Their picture is a page like the others.
  const first = data.finished || handedOver ? 0 : 1;
  const total = first + before + plan.length;
  const bar = { filled: (picture ? 0 : first) + before + plan.filter((k) => passed.has(k) || k === ticked).length, total };
  const aside =
    current || picture ? (
      <button type="button" onClick={() => void leave()} className="shrink-0 rounded-lg py-2 text-sm text-[var(--text-muted)] hover:text-[var(--text)]">
        Skip
      </button>
    ) : undefined;

  if (picture) {
    return (
      <Frame {...bar} aside={aside}>
        <PictureStep
          onNext={() => {
            setPicture(false);
            navigate("/welcome", { replace: true }); // asked once, also after a reload
          }}
        />
      </Frame>
    );
  }

  if (ticked) {
    return (
      <Frame {...bar} aside={aside}>
        <Ticked what={ticked} />
      </Frame>
    );
  }

  if (phone) {
    return (
      <Frame>
        <PhoneStep onDone={() => void leave()} onBack={() => setPhone(false)} />
      </Frame>
    );
  }

  if (!current) {
    return (
      <Frame {...bar}>
        <Page
          id="end"
          badge={<Tick />}
          title={`You’re in, ${me?.username ?? ""}`}
          actions={
            <>
              <Main onClick={() => void leave()}>Go to Promptly</Main>
              {here.device === "computer" && <Quiet onClick={() => setPhone(true)}>Put it on your phone too</Quiet>}
            </>
          }
        >
          <Words>Your day, your messages and everyone here are one tap away.</Words>
        </Page>
      </Frame>
    );
  }

  const props = {
    onDone: () => done(current),
    onKnown: () => {
      say(current, "done");
      pass(current);
    },
    onLater: () => {
      say(current, "skipped");
      pass(current);
      // On such an address only the app gets them.
      if (current === "app" && !here.secure) pass("notifications");
    },
    setup: data,
    device: here.device,
    inApp: here.inApp,
  };
  return (
    <Frame {...bar} aside={aside}>
      {current === "app" && <AppStep {...props} />}
      {current === "notifications" && <NotificationsStep {...props} />}
      {current === "hi" && <HiStep {...props} />}
    </Frame>
  );
}

/** What Today offered: one page (the app first, where photos need it). */
function Offer({ what, data }: { what: OfferKey; data: MySetup }) {
  const keep = useKeep();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const here = useHere();
  const appFirst = !here.inApp && (what === "photos" ? here.device === "android" : what === "notifications" && needsApp(here));
  const [app, setApp] = useState(appFirst);

  const go = useCallback(
    async (to = "/today") => {
      await qc.invalidateQueries({ queryKey: ["today"], refetchType: "none" });
      navigate(to, { replace: true });
    },
    [qc, navigate]
  );
  const [ticked, tick] = useTick((k) => (k === "app" ? setApp(false) : void go()));
  const answer = useCallback(
    async (said: "done" | "later") => {
      try {
        keep(await joinApi.offer(what, said));
      } catch {
        /* it's offered again */
      }
    },
    [keep, what]
  );
  // Made, paired or allowed: the server sees that by itself, also when they
  // come back here from the Passwords page.
  const has = data.offers[what] === "done";
  useEffect(() => {
    if (has && !ticked) tick(what);
    // Once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [has]);

  const later = () => void answer("later").then(() => go());
  const props = { onLater: later, setup: data, device: here.device, inApp: here.inApp, offered: true };
  if (ticked) {
    return (
      <Frame>
        <Ticked what={ticked} />
      </Frame>
    );
  }
  if (has) return <Frame>{null}</Frame>;
  if (app) {
    return (
      <Frame>
        <AppStep {...props} onDone={() => tick("app")} onKnown={() => setApp(false)} />
      </Frame>
    );
  }
  const done = () => {
    tick(what);
    void answer("done");
  };
  return (
    <Frame>
      {what === "photos" && <PhotosStep {...props} onDone={done} onKnown={() => void answer("done").then(() => go("/photos"))} />}
      {what === "passwords" && <PasswordsStep {...props} onDone={done} onKnown={done} />}
      {what === "notifications" && <NotificationsStep {...props} onDone={done} onKnown={done} />}
    </Frame>
  );
}

const TICKED: Record<Screen, string> = {
  app: "The app is ready",
  photos: "Your photos are safe",
  notifications: "Notifications are on",
  passwords: "Your vault is ready",
  hi: "Sent",
};
