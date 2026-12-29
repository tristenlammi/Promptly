import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";

import { joinApi, JOIN_SETUP_KEY, type MySetup, type StepKey } from "@/api/invites";
import { isStandaloneDisplay } from "@/lib/installPrompt";
import { openedByAndroidApp } from "@/lib/appLaunch";
import { useAuthStore } from "@/store/authStore";

import { Frame, Main, Page, Tick, Words } from "./parts";
import { answeredHere, planFor, thisDevice, type Screen } from "./plan";
import { AppStep, CalendarStep, HiStep, NotificationsStep, PasswordsStep, PhoneStep, PhotosStep, PictureStep } from "./steps";

/** Long enough to see the tick draw, short enough not to wait for it. */
const TICK_MS = 1100;

/** What the server said about it goes with the account too, so the card on
 *  Today and the first landing know without asking. */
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

/**
 * ``/welcome``: getting set up after joining, one thing on each page. Every
 * page can be left for later. What's done is kept by the server, so it goes on
 * where it was on whichever device they open next.
 */
export function SetupPages() {
  const { data, isLoading } = useQuery({
    queryKey: JOIN_SETUP_KEY,
    queryFn: joinApi.setup,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  if (isLoading) return <Frame>{null}</Frame>;
  // Someone whose account was made another way, or nothing to be had.
  if (!data) return <Navigate to="/today" replace />;
  return <Pages data={data} />;
}

function Pages({ data }: { data: MySetup }) {
  const me = useAuthStore((s) => s.user);
  const keep = useKeep();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const device = thisDevice();
  // Opened from its own icon: then the app is on this phone.
  const inApp = device !== "computer" && (isStandaloneDisplay() || openedByAndroidApp());

  // Decided once, so the bar along the top never jumps about.
  const [plan] = useState<Screen[]>(() => {
    const steps = inApp ? data.steps.map((s) => (s.key === "app" ? { ...s, state: "done" as const } : s)) : data.steps;
    return planFor(steps, device, data.finished);
  });
  const [picture, setPicture] = useState(() => params.get("hello") === "1" && !me?.avatar_url);
  const [passed, setPassed] = useState<ReadonlySet<Screen>>(new Set());
  const [ticked, setTicked] = useState<Screen | null>(null);
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);

  useEffect(() => {
    if (inApp && data.steps.some((s) => s.key === "app" && s.state !== "done")) {
      void joinApi.step("app", "done").then(keep, () => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const current = picture ? null : plan.find((k) => !passed.has(k));
  const pass = (k: Screen) => setPassed((p) => new Set(p).add(k));

  const done = useCallback(
    (k: Screen) => {
      setTicked(k);
      if (k !== "phone") void joinApi.step(k, "done").then(keep, () => {});
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        setTicked(null);
        setPassed((p) => new Set(p).add(k));
      }, TICK_MS);
    },
    [keep]
  );
  const later = (k: Screen) => {
    if (k !== "phone") void joinApi.step(k, "skipped").then(keep, () => {});
    pass(k);
    // Without the app there's nothing to back photos up with (planFor).
    if (k === "app" && device === "android") pass("photos");
  };

  // Done on another device, or noticed by the server (the phone's backup was
  // linked, the vault made) while this page was open.
  const noticed = current && current !== "phone" && data.steps.find((s) => s.key === current)?.state === "done";
  useEffect(() => {
    if (noticed && !ticked) done(current as StepKey);
  }, [noticed, ticked, current, done]);

  const leave = async () => {
    try {
      keep(await joinApi.finish());
    } catch {
      // Not saved: they see these pages again next time, nothing is lost.
      useAuthStore.getState().patchSettings({ joining: "later" });
    }
    navigate("/today", { replace: true });
  };

  // Coming back to it (from making the vault, or after the phone dropped the
  // page), what they had already been through still counts.
  const [before] = useState(() => (data.finished ? 0 : answeredHere(data.steps, device)));
  const total = before + plan.length;
  const behind = before + plan.filter((k) => passed.has(k) || k === ticked).length;
  const bar = { filled: behind, total };
  const aside =
    current || picture ? (
      <button
        type="button"
        onClick={() => void leave()}
        className="shrink-0 rounded-lg py-2 text-sm text-[var(--text-muted)] hover:text-[var(--text)]"
      >
        Finish later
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
        <Page id={`${ticked}-done`} badge={<Tick />} title={TICKED[ticked]} />
      </Frame>
    );
  }

  if (!current) {
    const rest = data.steps.some((s) => s.state !== "done");
    return (
      <Frame {...bar}>
        <Page
          id="end"
          badge={<Tick />}
          title={rest ? "You’re in" : `All set, ${me?.username ?? ""}`}
          actions={<Main onClick={() => void leave()}>Go to Promptly</Main>}
        >
          <Words>
            {rest
              ? "What you left for later is waiting on your Today page, whenever you like."
              : "Your day, your messages and everyone here are one tap away."}
          </Words>
        </Page>
      </Frame>
    );
  }

  const known = (k: Screen) => {
    if (k !== "phone") void joinApi.step(k, "done").then(keep, () => {});
    pass(k);
  };
  const props = { onDone: () => done(current), onKnown: () => known(current), onLater: () => later(current), setup: data, device, inApp };
  return (
    <Frame {...bar} aside={aside}>
      {current === "phone" && <PhoneStep {...props} onDone={() => void leave()} />}
      {current === "app" && <AppStep {...props} />}
      {current === "photos" && <PhotosStep {...props} />}
      {current === "notifications" && <NotificationsStep {...props} />}
      {current === "passwords" && <PasswordsStep {...props} />}
      {current === "calendar" && <CalendarStep {...props} />}
      {current === "hi" && <HiStep {...props} />}
    </Frame>
  );
}

const TICKED: Record<Screen, string> = {
  phone: "On your phone now",
  app: "The app is ready",
  photos: "Your photos are safe",
  notifications: "Notifications are on",
  passwords: "Your vault is ready",
  calendar: "Your calendar is ready",
  hi: "Sent",
};
