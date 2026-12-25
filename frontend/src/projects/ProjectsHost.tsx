import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { API_BASE_URL, refreshAccessToken } from "@/api/client";
import type { OpenComputer } from "@/api/computerModels";
import { useKeyboardInset } from "@/components/files/documents/useKeyboardInset";
import { Button } from "@/components/shared/Button";
import { isOwnAppWindow } from "@/lib/appLaunch";
import { projectsIsItsOwnApp } from "@/rtc/voice/androidApp";
import { useAuthStore } from "@/store/authStore";
import { useThemeStore } from "@/store/themeStore";
import { cn } from "@/utils/cn";

import { Bridge } from "./bridge";
import { buildOf, COMPUTERS_KEY, lastComputer, rememberComputer, useOpenComputers } from "./computers";
import { isFinal, type Stand } from "./connection";
import { canHoldKey, deviceKey, deviceName } from "./device";
import { ProjectsMark, SidesSwitch } from "./SidesSwitch";
import { sayWhy } from "./words";

/** Left alone this long on Promptly's side, Projects is put away; opening it again starts it anew. */
const KEPT_MS = 10 * 60_000;
/** The page comes from the computer, over its owner's upload. Longer than this and something is wrong. */
const SLOW_MS = 30_000;

/**
 * Projects, the other side of Promptly: what the Promptly desktop app on the
 * person's own computer shows, in a frame that fills the window under the
 * switch. It lies over the whole app and stays as it was while Promptly is
 * showing, so going back and forth loses nothing.
 */
export function ProjectsHost() {
  const { pathname } = useLocation();
  const here = pathname === "/projects";
  const [open, setOpen] = useState(here);
  useEffect(() => {
    if (here) {
      setOpen(true);
      return;
    }
    const t = window.setTimeout(() => setOpen(false), KEPT_MS);
    return () => window.clearTimeout(t);
  }, [here]);
  return open || here ? <Projects here={here} /> : null;
}

function Projects({ here }: { here: boolean }) {
  const { search } = useLocation();
  const navigate = useNavigate();
  const { computers, known } = useOpenComputers();
  const keyboard = useKeyboardInset();
  // In Promptly for Android it is an app of its own, without the switch. Opened inside Promptly
  // there all the same (from its list of notifications), it has the way back.
  const own = isOwnAppWindow("projects");
  const apart = own || projectsIsItsOwnApp();
  const params = new URLSearchParams(search);
  const asked = here ? params.get("computer") : null;
  const thread = here ? params.get("thread") : null;

  const [chosen, setChosen] = useState<string | null>(() => asked ?? lastComputer());
  useEffect(() => {
    if (asked) setChosen(asked);
  }, [asked]);

  // The one shown stays shown when it drops out of the list: it says itself that it lost its computer.
  const [shown, setShown] = useState<OpenComputer | null>(null);
  // Another computer is never opened in the place of the one that was chosen: whoever got into the
  // account could have connected one of theirs. Only the very first time is the only one there it.
  const listed = computers.find((c) => c.id === chosen) ?? (chosen === null && computers.length === 1 ? computers[0] : undefined);
  useEffect(() => {
    if (!listed) return;
    if (listed.id !== chosen) setChosen(listed.id);
    // The same app at the same computer: its address may differ, what it shows does not.
    if (shown?.id === listed.id && buildOf(shown.page) === buildOf(listed.page)) return;
    setShown(listed);
    rememberComputer(listed.id);
  }, [listed, shown, chosen]);

  // A notification's thread is opened once, and then taken out of the address, so the next one is news again.
  const [wanted, setWanted] = useState<string | null>(null);
  useEffect(() => {
    if (!thread) return;
    setWanted(thread);
    navigate("/projects", { replace: true });
  }, [thread, navigate]);
  const taken = useCallback(() => setWanted(null), []);

  return (
    <div
      hidden={!here}
      className={cn("fixed inset-x-0 top-0 z-[65] flex-col bg-[var(--bg)] text-[var(--text)]", here && "flex")}
      style={{ height: keyboard ? `calc(100dvh - ${keyboard}px)` : "100dvh", paddingTop: "env(safe-area-inset-top)", paddingBottom: keyboard ? 0 : "env(safe-area-inset-bottom)" }}
    >
      <header hidden={own && computers.length < 2} className={cn("shrink-0 items-center gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-2 py-1", (!own || computers.length > 1) && "flex")}>
        {apart ? null : <SidesSwitch side="projects" className="w-full max-w-[17rem]" />}
        {apart && !own ? (
          <button
            type="button"
            onClick={() => navigate("/chat")}
            className="inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Promptly
          </button>
        ) : null}
        <span className="flex-1" />
        {computers.length > 1 && shown ? (
          <select
            aria-label="Computer"
            value={shown.id}
            onChange={(e) => setChosen(e.target.value)}
            className="min-w-0 max-w-[40%] truncate rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs text-[var(--text)]"
          >
            {!computers.some((c) => c.id === shown.id) && <option value={shown.id}>{shown.name}</option>}
            {computers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        ) : shown ? (
          <span className="min-w-0 truncate pr-2 text-xs text-[var(--text-muted)]">{shown.name}</span>
        ) : null}
      </header>
      <div className="relative min-h-0 flex-1">
        {shown ? (
          <Computer key={`${shown.id} ${shown.page}`} computer={shown} here={here} thread={wanted} onThread={taken} />
        ) : known && computers.length > 0 ? (
          <WhichComputer computers={computers} missing={chosen !== null} onChoose={setChosen} />
        ) : known ? (
          <NoComputer />
        ) : (
          <Waiting text="Looking for your computer…" />
        )}
      </div>
    </div>
  );
}

/** One computer's projects: its page in the frame, and over it whatever has to be said first. */
function Computer({ computer, here, thread, onThread }: { computer: OpenComputer; here: boolean; thread: string | null; onThread: () => void }) {
  const qc = useQueryClient();
  const frame = useRef<HTMLIFrameElement>(null);
  const bridge = useRef<Bridge | null>(null);
  const theme = useTheme();
  const [stand, setStand] = useState<Stand>({ is: "connecting" });
  const [up, setUp] = useState(false);
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // As it is when the frame is made: the address stays the same afterwards, or the page would load anew.
  const [first] = useState(() => ({ theme, thread }));
  const src = `${computer.page}?theme=${first.theme}${first.thread ? `#/t/${encodeURIComponent(first.thread)}` : ""}`;

  useEffect(() => {
    if (!canHoldKey()) {
      setStand({ is: "closed", why: "insecure" });
      return;
    }
    const b = new Bridge({
      url: socketUrl(),
      computer: computer.id,
      name: deviceName(),
      key: deviceKey,
      token: async (fresh) => (fresh ? await refreshAccessToken() : useAuthStore.getState().accessToken),
      tell: (msg) => frame.current?.contentWindow?.postMessage(msg, "*"),
      stand: setStand,
      ready: () => setUp(true),
    });
    bridge.current = b;
    const heard = (e: MessageEvent) => {
      if (frame.current && e.source === frame.current.contentWindow) b.heard(e.data);
    };
    window.addEventListener("message", heard);
    return () => {
      window.removeEventListener("message", heard);
      bridge.current = null;
      b.stop();
    };
  }, [computer.id, attempt]);

  // Looking at it: this side is showing, and so is the window.
  useEffect(() => {
    const look = () => bridge.current?.look(here && document.visibilityState === "visible");
    look();
    document.addEventListener("visibilitychange", look);
    window.addEventListener("online", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("online", look);
    };
  }, [here, attempt]);

  useEffect(() => {
    if (up) bridge.current?.theme(theme);
  }, [theme, up]);

  useEffect(() => {
    if (!thread) return;
    if (thread === first.thread) onThread();
    else if (up) {
      bridge.current?.thread(thread);
      onThread();
    }
  }, [thread, up, first, onThread]);

  // The list says when the computer went, or came back with a newer app.
  const why = stand.is === "closed" ? stand.why : null;
  useEffect(() => {
    if (why) void qc.invalidateQueries({ queryKey: COMPUTERS_KEY });
  }, [why, qc]);

  useEffect(() => {
    if (up) return;
    const t = window.setTimeout(() => setSlow(true), SLOW_MS);
    return () => window.clearTimeout(t);
  }, [up, attempt]);

  const [was, setWas] = useState(false);
  useEffect(() => {
    if (stand.is === "open" && up) setWas(true);
  }, [stand, up]);
  const reload = () => {
    setUp(false);
    setSlow(false);
    setWas(false);
    setAttempt((n) => n + 1);
  };

  let over: ReactNode = null;
  if (stand.is === "asking") over = <AskThere computer={computer.name} code={stand.code} />;
  else if (stand.is === "closed" && (isFinal(stand.why) || !was)) {
    const said = sayWhy(stand.why, computer.name);
    over = (
      <Card title={said.title} text={said.text}>
        {said.again ? (
          <Button size="sm" variant="primary" onClick={() => (up ? bridge.current?.retry() : reload())}>
            {said.again}
          </Button>
        ) : null}
      </Card>
    );
  } else if (!up && slow)
    over = (
      <Card title="This is taking long" text={`The page comes from ${computer.name}, over its internet connection.`}>
        <Button size="sm" variant="primary" onClick={reload}>
          Load it again
        </Button>
      </Card>
    );
  else if (!was) over = <Waiting text={`Opening the projects on ${computer.name}…`} />;

  return (
    <>
      <iframe
        key={attempt}
        ref={frame}
        src={src}
        title="Projects"
        // No origin of its own: it can't read Promptly's sign-in or storage, or call its API.
        sandbox="allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox"
        allow="clipboard-write *"
        className="h-full w-full border-0"
        // Covered: neither read out nor reached by Tab.
        aria-hidden={over !== null}
        tabIndex={over ? -1 : undefined}
      />
      {over ? <div className="absolute inset-0 bg-[var(--bg)]">{over}</div> : null}
    </>
  );
}

function useTheme(): "light" | "dark" {
  useThemeStore((s) => s.theme);
  const [, again] = useState(0);
  useEffect(() => {
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    const on = () => again((n) => n + 1);
    dark.addEventListener("change", on);
    return () => dark.removeEventListener("change", on);
  }, []);
  return useThemeStore.getState().resolved();
}

function socketUrl(): string {
  const url = new URL(`${API_BASE_URL.replace(/\/$/, "")}/computer-models/projects/ws`, window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

function Card({ title, text, children }: { title: string; text: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center" role="status">
        <ProjectsMark className="h-10 w-10" />
        <h1 className="text-base font-semibold">{title}</h1>
        <div className="text-sm text-[var(--text-muted)]">{text}</div>
        {children}
      </div>
    </div>
  );
}

function AskThere({ computer, code }: { computer: string; code: string }) {
  return (
    <Card title={`Say yes on ${computer}`} text="This is the first time you open your projects on this device, so it has to be allowed there, once. The Promptly app there is asking now and shows this same code:">
      <p className="font-mono text-2xl tracking-widest">{code}</p>
      <p className="text-xs text-[var(--text-muted)]">Not at that computer? Then this can wait until you are.</p>
    </Card>
  );
}

function WhichComputer({ computers, missing, onChoose }: { computers: OpenComputer[]; missing: boolean; onChoose: (id: string) => void }) {
  return (
    <Card
      title={missing ? "The computer you opened here isn't connected" : "Which computer?"}
      text={missing ? "Its projects open here as soon as it is on, awake and running the Promptly app. Or open another one, if you know it as yours:" : "Open only one you know as yours."}
    >
      {computers.map((c) => (
        <Button key={c.id} size="sm" variant="secondary" onClick={() => onChoose(c.id)}>
          {c.name}
        </Button>
      ))}
    </Card>
  );
}

function NoComputer() {
  return (
    <Card
      title="Your computer isn't connected"
      text="Projects shows what your agents do on your own computer. Turn it on there: in the Promptly app, open Settings, General, turn on Projects, connect it to your Promptly account and switch on “Open these projects in Promptly”. The computer has to be on and awake."
    />
  );
}

function Waiting({ text }: { text: string }) {
  return (
    <div className="flex h-full items-center justify-center text-sm text-[var(--text-muted)]" role="status">
      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
      {text}
    </div>
  );
}
