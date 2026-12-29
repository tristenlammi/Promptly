import { useQuery } from "@tanstack/react-query";
import { Bell, Camera, Smartphone } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { authApi } from "@/api/auth";
import { calendarApi } from "@/api/calendar";
import { devicesApi } from "@/api/devices";
import { joinApi, type MySetup } from "@/api/invites";
import { notificationsApi } from "@/api/notifications";
import { roomsApi } from "@/api/rooms";
import { IosHomeScreenSteps } from "@/components/layout/WelcomeDialog";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { usePushSubscription } from "@/hooks/usePushSubscription";
import { nativePushLink, rememberNativePush, syncNativePushCover } from "@/lib/androidPush";
import { useInstallPrompt } from "@/lib/installPrompt";
import { useAuthStore } from "@/store/authStore";
import { apiErrorMessage } from "@/utils/apiError";

import { AppBadge, IconBadge, Main, Page, Quiet, Steps, Trouble, Words } from "./parts";
import { squarePicture } from "./picture";
import { rememberJoining } from "./comeBack";
import type { Device } from "./plan";

export interface StepProps {
  onDone: () => void;
  /** Read and understood: nothing was set up, so nothing to celebrate. */
  onKnown: () => void;
  onLater: () => void;
  setup: MySetup;
  device: Device;
  /** This is the app on the phone, not a page in its browser. */
  inApp: boolean;
}

const stepDone = (setup: MySetup, key: string) => setup.steps.some((s) => s.key === key && s.state === "done");
const hostName = (setup: MySetup) => setup.invited_by?.username ?? "the person who runs Promptly";

/** Ask again every couple of seconds while the page is open and looked at. */
function usePolling(on: boolean, look: () => Promise<void>, every = 2500) {
  const latest = useRef(look);
  latest.current = look;
  useEffect(() => {
    if (!on) return;
    let live = true;
    let t: number;
    const go = async () => {
      if (!live) return;
      if (document.visibilityState === "visible") {
        try {
          await latest.current();
        } catch {
          /* the next one */
        }
      }
      if (live) t = window.setTimeout(() => void go(), every);
    };
    t = window.setTimeout(() => void go(), every);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [on, every]);
}

/** After a link that hands over to the app: did anything open? The page is
 *  hidden within a moment when it did; a phone without the app does nothing. */
function whenHandedOver(yes: () => void, no: () => void) {
  const stop = () => {
    window.clearTimeout(t);
    document.removeEventListener("visibilitychange", onHide);
  };
  const onHide = () => {
    if (document.visibilityState !== "hidden") return;
    stop();
    yes();
  };
  const t = window.setTimeout(() => {
    stop();
    no();
  }, 3000);
  document.addEventListener("visibilitychange", onHide);
}

// ------------------------------------------------------------------ picture

export function PictureStep({ onNext }: { onNext: () => void }) {
  const me = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const has = !!me?.avatar_url;

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      setUser(await authApi.uploadAvatar(await squarePicture(file)));
    } catch (e) {
      setError(apiErrorMessage(e, "That picture didn’t work. Try another one."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page
      id="picture"
      badge={
        <button
          type="button"
          onClick={() => input.current?.click()}
          aria-label="Choose a picture"
          className="relative block rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-4 focus-visible:ring-offset-[var(--bg)]"
        >
          <UserAvatar
            name={me?.username ?? "?"}
            userId={me?.id}
            avatarUrl={me?.avatar_url}
            color={me?.avatar_color}
            size={136}
            initialsCount={2}
          />
          <span className="absolute bottom-0 right-0 flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-md)]">
            <Camera className="h-5 w-5" aria-hidden />
          </span>
        </button>
      }
      title={has ? "Looking good" : `Nice to meet you, ${me?.username ?? ""}`}
      actions={
        has ? (
          <Main onClick={onNext}>Next</Main>
        ) : (
          <>
            <Main onClick={() => input.current?.click()} loading={busy}>
              Add a picture
            </Main>
            <Quiet onClick={onNext} disabled={busy}>
              Not now
            </Quiet>
          </>
        )
      }
    >
      <Words>{has ? "Tap it to try another one." : "A picture of you, so everyone knows who’s talking."}</Words>
      {error && <Trouble>{error}</Trouble>}
      <input
        ref={input}
        type="file"
        accept="image/*"
        className="hidden"
        data-testid="join-picture"
        onChange={(e) => {
          void pick(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </Page>
  );
}

// ------------------------------------------------------------------ on a computer: go on with the phone

export function PhoneStep({ onDone, onLater }: StepProps) {
  const [code, setCode] = useState<{ code: string; qr: string } | null>(null);
  const [state, setState] = useState<"waiting" | "used" | "expired">("waiting");
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(false);

  const make = useCallback(async () => {
    setError(null);
    setCode(null);
    setState("waiting");
    try {
      setCode(await joinApi.phoneStart());
    } catch (e) {
      setError(apiErrorMessage(e, "Couldn’t make a code just now."));
    }
  }, []);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void make();
  }, [make]);

  usePolling(!!code && state === "waiting", async () => {
    if (code) setState((await joinApi.phoneStatus(code.code)).state);
  });

  if (state === "used") {
    return (
      <Page
        id="phone-used"
        badge={
          <IconBadge>
            <Smartphone aria-hidden />
          </IconBadge>
        }
        title="Carry on, on your phone"
        actions={
          <>
            <Main onClick={onDone}>Done here</Main>
            <Quiet onClick={onLater}>Do a few things here too</Quiet>
          </>
        }
      >
        <Words>It’s signed in as you, and knows where you were.</Words>
      </Page>
    );
  }

  return (
    <Page id="phone" title="Now your phone" actions={<Quiet onClick={onLater}>Carry on here instead</Quiet>}>
      <Words>Point its camera at this. It opens Promptly there, already signed in as you.</Words>
      <div className="mt-7 flex h-60 w-60 items-center justify-center rounded-3xl bg-white p-4 shadow-[var(--shadow-md)]">
        {code && state === "waiting" ? (
          <img src={code.qr} alt="Code to scan with your phone" className="h-full w-full" />
        ) : (
          <button
            type="button"
            onClick={() => void make()}
            disabled={!error && state !== "expired"}
            className="px-4 text-sm font-medium text-[#1A1A19]"
          >
            {state === "expired" || error ? "Show a new code" : ""}
          </button>
        )}
      </div>
      <Words className="text-sm">Only for you: don’t send anyone a picture of it.</Words>
      {error && <Trouble>{error}</Trouble>}
    </Page>
  );
}

// ------------------------------------------------------------------ the app

interface Apk {
  size_bytes?: number;
}

export function AppStep({ onDone, onKnown, onLater, setup, device }: StepProps) {
  const install = useInstallPrompt();
  const username = useAuthStore((s) => s.user?.username);
  const { data: apk, isLoading } = useQuery({
    queryKey: ["android-apk"],
    queryFn: async () => {
      const r = await fetch("/downloads/Promptly.json", { cache: "no-store" });
      return r.ok ? ((await r.json()) as Apk) : null;
    },
    enabled: device === "android",
    retry: false,
    staleTime: 60_000,
  });
  const [stage, setStage] = useState<"get" | "open">("get");
  const [nothing, setNothing] = useState(false);
  const badge = <AppBadge src="/pwa-192.png" />;

  if (device === "iphone") {
    if (stage === "open") {
      return (
        <Page
          id="app-open"
          badge={badge}
          title="Now open it from there"
          actions={
            <Quiet onClick={onKnown}>Carry on here instead</Quiet>
          }
        >
          <Words>
            Tap Promptly on your Home Screen and sign in once more: <b className="font-semibold text-[var(--text)]">{username}</b>{" "}
            and the password you just chose. It carries on from here.
          </Words>
        </Page>
      );
    }
    return (
      <Page
        id="app"
        badge={badge}
        title="Put Promptly on your Home Screen"
        actions={
          <>
            <Main onClick={() => setStage("open")}>It’s there</Main>
            <Quiet onClick={onLater}>Later</Quiet>
          </>
        }
      >
        <Words>It opens like any other app, and that’s also how an iPhone can tell you about messages.</Words>
        <div className="mt-6 w-full max-w-[22rem] rounded-2xl bg-[var(--surface)] p-4 text-left shadow-[var(--shadow-sm)]">
          <IosHomeScreenSteps />
        </div>
      </Page>
    );
  }

  if (isLoading) return <Page id="app-loading" badge={badge} title="Get the app" />;

  if (apk) {
    // Which icons it puts on the phone to begin with; the app asks first.
    const apps = ["rooms", "calendar", ...(setup.steps.some((s) => s.key === "photos") ? ["photos"] : [])].join(",");
    const connect = `promptlyapp://setup?server=${encodeURIComponent(location.origin)}&apps=${encodeURIComponent(apps)}`;
    if (stage === "open") {
      return (
        <Page
          id="app-open"
          badge={badge}
          title="Open what you downloaded"
          actions={
            <>
              <Main href={connect} onClick={() => whenHandedOver(onDone, () => setNothing(true))}>
                It’s installed, open it
              </Main>
              <Quiet onClick={onLater}>Later</Quiet>
            </>
          }
        >
          <Steps>
            {[
              "Pull down from the top of the screen and tap the download.",
              <>
                If your phone asks, allow your browser to install apps, then tap <b>Install</b>.
              </>,
              "Come back here.",
            ]}
          </Steps>
          {nothing && (
            <Words className="text-sm">
              Nothing opened, so it isn’t installed yet. Try the download once more, or leave it for later.
            </Words>
          )}
        </Page>
      );
    }
    return (
      <Page
        id="app"
        badge={badge}
        title="Get the app"
        actions={
          <>
            <Main href="/downloads/Promptly.apk" download onClick={() => window.setTimeout(() => setStage("open"), 600)}>
              Download
            </Main>
            <Quiet onClick={onLater}>Later</Quiet>
          </>
        }
      >
        <Words>For your messages, your calendar and keeping your photos safe.</Words>
        {!!apk.size_bytes && (
          <Words className="mt-2 text-sm">{Math.round(apk.size_bytes / 1048576)} MB, so best on Wi-Fi.</Words>
        )}
      </Page>
    );
  }

  // No Android app to be had from this Promptly: the browser's own install, or nothing to do.
  return (
    <Page
      id="app"
      badge={badge}
      title={install.canPrompt ? "Put Promptly on your phone" : "Promptly works right here"}
      actions={
        install.canPrompt ? (
          <>
            <Main onClick={() => void install.prompt().then((r) => r === "accepted" && onDone())}>Install</Main>
            <Quiet onClick={onLater}>Later</Quiet>
          </>
        ) : (
          <Main onClick={onLater}>Next</Main>
        )
      }
    >
      <Words>
        {install.canPrompt
          ? "It opens like any other app, with its own icon."
          : `There’s no app to download from here yet. Keep this page in your browser’s bookmarks, and ask ${hostName(setup)} about the app.`}
      </Words>
    </Page>
  );
}

// ------------------------------------------------------------------ photos

export function PhotosStep({ onDone, onKnown, onLater, setup, device }: StepProps) {
  const [code, setCode] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const badge = <AppBadge src="/pwa-photos-192.png" />;

  usePolling(!!code, async () => {
    if (!code) return;
    const got = await devicesApi.status(code);
    if (got.state === "paired") {
      setCode(null);
      onDone();
    } else if (got.state === "expired") setCode(null);
  });
  useEffect(() => {
    if (!code) return;
    const t = window.setTimeout(() => setSlow(true), 6000);
    return () => window.clearTimeout(t);
  }, [code]);

  if (device === "iphone") {
    return (
      <Page
        id="photos"
        badge={badge}
        title="Your photos"
        actions={
          <>
            <Main onClick={onKnown}>Good to know</Main>
            <Quiet onClick={onLater}>Remind me later</Quiet>
          </>
        }
      >
        <Words>
          Add the ones you want to keep safe or share: open Photos in Promptly and choose them from your phone.
        </Words>
        <Words className="text-sm">
          An iPhone doesn’t let Promptly do that by itself in the background. PhotoSync, an app you can buy, does: you’ll
          find how under your name, in Devices.
        </Words>
      </Page>
    );
  }

  const start = async () => {
    setBusy(true);
    setError(null);
    setSlow(false);
    try {
      const pair = await devicesApi.pair();
      setCode(pair.code);
      window.location.href = `promptlysync://pair?server=${encodeURIComponent(location.origin)}&code=${encodeURIComponent(pair.code)}`;
    } catch (e) {
      setError(apiErrorMessage(e, "Couldn’t start that just now."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page
      id="photos"
      badge={badge}
      title="Keep your photos safe"
      actions={
        <>
          <Main onClick={() => void start()} loading={busy}>
            {code ? "Open the app again" : "Back up my photos"}
          </Main>
          <Quiet onClick={onLater}>Later</Quiet>
        </>
      }
    >
      <Words>
        The app copies every photo and video you take to Promptly, by itself. They’re only yours until you share them.
      </Words>
      {slow && (
        <Words className="text-sm">
          {stepDone(setup, "app")
            ? "Pick your camera folder in the app, then come back. We’ll see it here."
            : "Did nothing open? This one needs the app first. You can do both later from your Today page."}
        </Words>
      )}
      {error && <Trouble>{error}</Trouble>}
    </Page>
  );
}

// ------------------------------------------------------------------ notifications

export function NotificationsStep({ onDone, onLater, setup, device, inApp }: StepProps) {
  const push = usePushSubscription();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [known, setKnown] = useState<Set<string> | null>(null);
  // Some browsers never say whether they could: don't leave anyone waiting.
  const [silent, setSilent] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setSilent(true), 5000);
    return () => window.clearTimeout(t);
  }, []);
  const asking = push.loading && !silent;
  const viaApp = device === "android" && stepDone(setup, "app");
  const badge = (
    <IconBadge>
      <Bell aria-hidden />
    </IconBadge>
  );

  // Handed to the app: its own entry turns up in the list of devices.
  usePolling(!!known, async () => {
    const fresh = (await notificationsApi.listSubscriptions()).find((r) => r.app && !known?.has(r.id));
    if (!fresh) return;
    rememberNativePush(fresh.endpoint_hash);
    setKnown(null);
    onDone();
    void syncNativePushCover();
  });

  const cannot = (title: string, why: ReactNode) => (
    <Page id="notifications-no" badge={badge} title={title} actions={<Main onClick={onLater}>Next</Main>}>
      <Words>{why}</Words>
    </Page>
  );

  if (!viaApp) {
    if (device === "iphone" && !inApp) {
      return cannot(
        "Notifications come with the icon",
        "An iPhone only sends them once Promptly is on your Home Screen and opened from there. We’ll ask again then."
      );
    }
    if (!window.isSecureContext) {
      return cannot(
        "Notifications have to wait",
        <>
          This Promptly opens without the lock in the address bar, and phones don’t allow notifications then. Your
          messages are there whenever you open it. {hostName(setup)} can change that.
        </>
      );
    }
    if (!asking && (!push.supported || push.loading)) {
      return cannot("Not in this browser", "This browser can’t show notifications. Another one, or the app, can.");
    }
    if (!asking && push.serverConfigured === false) {
      return cannot("Notifications aren’t on yet", `Nobody here gets them so far. Ask ${hostName(setup)} about it.`);
    }
  }

  const turnOn = async () => {
    setBusy(true);
    setError(null);
    try {
      if (viaApp) {
        const before = new Set((await notificationsApi.listSubscriptions()).filter((r) => r.app).map((r) => r.id));
        const { code } = await devicesApi.pair();
        setKnown(before);
        window.location.href = nativePushLink(code);
        return;
      }
      const got = await push.subscribe();
      // On a computer they start switched off; they've just asked for them.
      if (got === "off") await push.setDeviceEnabled(true);
      if (got) onDone();
      else
        setError(
          Notification.permission === "denied"
            ? "Your browser said no. You can allow it in its settings for this page, and turn it on under your name later."
            : "That didn’t work just now. You can turn it on later."
        );
    } catch (e) {
      setError(apiErrorMessage(e, "That didn’t work just now. You can turn it on later."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page
      id="notifications"
      badge={badge}
      title="Hear when it matters"
      actions={
        <>
          <Main onClick={() => void turnOn()} loading={busy || (!viaApp && asking)}>
            Turn on notifications
          </Main>
          <Quiet onClick={onLater}>Later</Quiet>
        </>
      }
    >
      <Words>A message from someone here, a reminder, a plan that changed. Quiet at night, if you set it so.</Words>
      {known && <Words className="text-sm">Say yes in the app, then come back.</Words>}
      {error && <Trouble>{error}</Trouble>}
    </Page>
  );
}

// ------------------------------------------------------------------ passwords

export function PasswordsStep({ onLater, setup }: StepProps) {
  const badge = <AppBadge src="/item-icons/passwords-192.png" />;
  if (!window.isSecureContext) {
    return (
      <Page id="passwords-no" badge={badge} title="Your passwords have to wait" actions={<Main onClick={onLater}>Next</Main>}>
        <Words>
          Promptly can keep all your passwords, locked so that only you can open them. That needs an address with a lock
          in front of it, and this one has none yet. {hostName(setup)} can change that.
        </Words>
      </Page>
    );
  }
  return (
    <Page
      id="passwords"
      badge={badge}
      title="All your passwords, only for you"
      actions={
        <>
          <Main
            onClick={() => {
              rememberJoining();
              window.location.href = "/passwords/";
            }}
          >
            Make my vault
          </Main>
          <Quiet onClick={onLater}>Later</Quiet>
        </>
      }
    >
      <Words>
        It gets a password of its own: a new one, not the one you just chose. Nobody else can open it, not even{" "}
        {hostName(setup)}.
      </Words>
      <Words className="text-sm">Takes about three minutes. You’ll come back here after.</Words>
    </Page>
  );
}

// ------------------------------------------------------------------ calendar

export function CalendarStep({ onKnown, onLater }: StepProps) {
  const { data, isError } = useQuery({ queryKey: ["join-calendars"], queryFn: calendarApi.bootstrap, staleTime: 60_000 });
  const mine = data?.calendars.filter((c) => c.personal && c.role === "owner") ?? [];
  const shared = data?.calendars.filter((c) => !mine.includes(c)) ?? [];
  return (
    <Page
      id="calendar"
      badge={<AppBadge src="/item-icons/calendar-192.png" />}
      title="Your calendar"
      actions={
        <>
          <Main onClick={onKnown}>Looks good</Main>
          <Quiet onClick={onLater}>Later</Quiet>
        </>
      }
    >
      <Words>
        {shared.length
          ? "One that’s only yours, and what you share here, side by side."
          : "It’s only yours. Invite someone to a plan and they’ll see that one."}
      </Words>
      {data && !isError && (
        <ul className="mt-6 w-full max-w-[22rem] divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4 text-left shadow-[var(--shadow-sm)]">
          {[...mine, ...shared].map((c) => (
            <li key={c.id} className="flex items-center gap-3 py-3.5">
              <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: c.color }} aria-hidden />
              <span className="min-w-0 flex-1 truncate text-[0.9375rem]">{c.name}</span>
              <span className="shrink-0 text-sm text-[var(--text-muted)]">
                {c.personal && c.role === "owner" ? "Only you" : c.role === "viewer" ? "To look at" : "Shared"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

// ------------------------------------------------------------------ say hi

export function HiStep({ onDone, onKnown, onLater, setup }: StepProps) {
  const host = setup.invited_by;
  const [text, setText] = useState("Hi! I’m in 👋");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!host) {
    return (
      <Page
        id="hi"
        badge={<AppBadge src="/item-icons/rooms-192.png" />}
        title="Say hi"
        actions={<Main onClick={onKnown}>Next</Main>}
      >
        <Words>Everyone here is in Rooms. Drop them a line when you like.</Words>
      </Page>
    );
  }

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const room = await roomsApi.openDm([host.id]);
      await roomsApi.send(room.id, { body: text.trim() });
      onDone();
    } catch (e) {
      setError(apiErrorMessage(e, "That didn’t go. Try again in a moment."));
      setBusy(false);
    }
  };

  return (
    <Page
      id="hi"
      badge={
        <UserAvatar name={host.username} userId={host.id} avatarUrl={host.avatar_url} color={host.color} size={96} initialsCount={2} />
      }
      title={`Say hi to ${host.username}`}
      actions={
        <>
          <Main onClick={() => void send()} loading={busy} disabled={!text.trim()}>
            Send
          </Main>
          <Quiet onClick={onLater} disabled={busy}>
            Later
          </Quiet>
        </>
      }
    >
      <Words>Let them know you made it.</Words>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-label={`Message to ${host.username}`}
        rows={2}
        maxLength={500}
        className="mt-6 w-full max-w-[22rem] resize-none rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-[1.0625rem] leading-relaxed text-[var(--text)] outline-none transition focus:border-[var(--highlight)]"
      />
      {error && <Trouble>{error}</Trouble>}
    </Page>
  );
}
