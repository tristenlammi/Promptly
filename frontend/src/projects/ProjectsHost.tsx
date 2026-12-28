import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Laptop, Loader2, LockKeyhole, Moon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { useKeyboardInset } from "@/components/files/documents/useKeyboardInset";
import { Button } from "@/components/shared/Button";
import { Sheet } from "@/components/shared/Sheet";
import { useIsMobile } from "@/hooks/useIsMobile";
import { isOwnAppWindow } from "@/lib/appLaunch";
import { projectsIsItsOwnApp } from "@/rtc/voice/androidApp";
import { useThemeStore } from "@/store/themeStore";
import { cn } from "@/utils/cn";

import { Bridge } from "./bridge";
import { buildOf, COMPUTERS_KEY, rememberComputer, useOpenComputers } from "./computers";
import { isFinal, type Stand } from "./connection";
import { canHoldKey } from "./device";
import { answerDoor, apply, LET_IN_FIRST, letIn, listed, rest, stopKnocking, useFar, wakeAll, ways, type Computer } from "./far";
import { ProjectList } from "./ProjectList";
import { ProjectsMark, SidesSwitch } from "./SidesSwitch";
import { sayWhy, since } from "./words";

/** Left alone this long on Promptly's side, Projects is put away; opening it again starts it anew. */
const KEPT_MS = 10 * 60_000;
/** The page comes from the computer, over its owner's upload. Longer than this and something is wrong. */
const SLOW_MS = 30_000;

/**
 * Projects, the other side of Promptly: the projects on the person's own computers, listed by
 * computer, and the one that is open as the Promptly desktop app there shows it, in a frame. It
 * lies over the whole app and stays as it was while Promptly is showing, so going back and forth
 * loses nothing.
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

/** What is open: a chat, a project, or (neither) a computer this device is not let in at yet. */
interface Place {
  computer: string;
  project: string | null;
  thread: string | null;
}
const addressOf = (p: Place) => `/projects?${new URLSearchParams({ computer: p.computer, ...(p.thread ? { thread: p.thread } : p.project ? { project: p.project } : {}) }).toString()}`;

function Projects({ here }: { here: boolean }) {
  const { search, state } = useLocation();
  const navigate = useNavigate();
  const { computers: open, asleep, known } = useOpenComputers(here);
  const queries = useQueryClient();
  // One that was on doesn't answer any more: is it off?
  const silent = useFar((s) => s.computers.filter((c) => c.standing === "connecting" && c.why).map((c) => c.id).join(" "));
  useEffect(() => {
    if (silent) void queries.invalidateQueries({ queryKey: COMPUTERS_KEY });
  }, [silent, queries]);
  const keyboard = useKeyboardInset();
  const phone = useIsMobile();
  // In Promptly for Android it is an app of its own, without the switch. Opened inside Promptly
  // there all the same (from its list of notifications), it has the way back.
  const own = isOwnAppWindow("projects");
  const apart = own || projectsIsItsOwnApp();
  const [beside, setBeside] = useState(true);
  const secure = canHoldKey();

  useEffect(() => {
    if (known && secure) apply(open, asleep);
  }, [open, asleep, known, secure]);
  useEffect(() => rest, []);
  useEffect(() => {
    const back = () => here && document.visibilityState === "visible" && wakeAll();
    back();
    document.addEventListener("visibilitychange", back);
    window.addEventListener("online", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("online", back);
    };
  }, [here]);

  // The address says what is open, so the phone's own way back leads to the list.
  const place = useMemo<Place | null>(() => {
    const q = new URLSearchParams(search);
    const computer = here ? q.get("computer") : null;
    return computer ? { computer, project: q.get("project"), thread: q.get("thread") } : null;
  }, [search, here]);
  // What was open last stays loaded behind the list, and behind Promptly.
  const [last, setLast] = useState<Place | null>(place);
  if (place && place !== last) setLast(place);
  const shown = place ?? last;
  const fromList = (state as { fromList?: boolean } | null)?.fromList === true;
  const toList = useCallback(() => (fromList ? navigate(-1) : navigate("/projects", { replace: true })), [fromList, navigate]);

  const all = useFar((s) => s.computers);
  const list = useMemo(() => listed(all), [all]);
  const computer = all.find((c) => c.id === shown?.computer);
  const inThread = shown?.thread ? (computer?.threads[shown.thread]?.project_id ?? null) : null;
  const go = (p: Place) => navigate(addressOf(p), { replace: !!place, state: { fromList: place ? fromList : true } });
  const showsList = phone ? !place : beside || !place;
  const moved = useCallback(
    (project: string | null, thread: string | null) => {
      if (place) navigate(addressOf({ computer: place.computer, project, thread }), { replace: true, state: { fromList } });
    },
    [place, fromList, navigate],
  );

  const top = apart ? (
    own ? null : (
      <button type="button" onClick={() => navigate("/chat")} className="inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]">
        <ArrowLeft className="h-4 w-4" aria-hidden />
        Promptly
      </button>
    )
  ) : (
    <SidesSwitch side="projects" className="w-full" />
  );

  return (
    <div
      hidden={!here}
      className={cn("fixed inset-x-0 top-0 z-[65] bg-[var(--bg)] text-[var(--text)]", here && "block")}
      style={{ height: keyboard ? `calc(100dvh - ${keyboard}px)` : "100dvh", paddingTop: "env(safe-area-inset-top)", paddingBottom: keyboard ? 0 : "env(safe-area-inset-bottom)" }}
    >
      <div className="relative flex h-full overflow-hidden">
        <aside
          hidden={!phone && !showsList}
          {...(showsList ? {} : { inert: "" })}
          className={cn("flex-col bg-[var(--bg)]", phone ? "absolute inset-0 flex" : showsList ? "flex w-[19rem] shrink-0 border-r border-[var(--border)]" : "")}
        >
          {top ? <header className="flex shrink-0 items-center px-3 py-2">{top}</header> : null}
          <h1 className={cn("shrink-0 px-4 pb-2 text-lg font-semibold", top ? "pt-1" : "pt-3")}>Projects</h1>
          {!secure ? (
            <Why why="insecure" name="" />
          ) : list.length > 0 ? (
            <ProjectList
              computers={list}
              at={place && { computer: place.computer, project: place.project ?? inThread }}
              onOpen={(c, row) => go({ computer: c, project: row.project.id, thread: row.waiting?.id ?? null })}
              onLetIn={(c) => {
                go({ computer: c, project: null, thread: null });
                letIn(c);
              }}
            />
          ) : !known || all.some((c) => c.standing === "connecting") ? (
            <Waiting text="Looking for your projects…" />
          ) : (
            <Nothing computers={all} />
          )}
        </aside>
        <main
          {...(place ? {} : { inert: "" })}
          className={cn("bg-[var(--bg)]", phone ? "absolute inset-0 z-10 transition-[transform,visibility] duration-[var(--motion-slow)] ease-out" : "relative min-w-0 flex-1", phone && !place && "invisible translate-x-full")}
        >
          {shown && computer ? (
            <Open key={shown.computer} computer={computer} place={shown} here={!!place} beside={!phone && beside} onMoved={moved} onList={() => (phone ? toList() : setBeside((b) => !b))} onBack={toList} />
          ) : place && known && secure ? (
            <Card title="This computer isn't connected" text="Its projects open here as soon as it is on, awake and running the Promptly app.">
              <Button size="sm" onClick={toList}>
                Your projects
              </Button>
            </Card>
          ) : place ? (
            <Waiting text="Looking for your computer…" />
          ) : phone ? null : (
            <Card title="Choose a project" text="It opens here, and works on the computer it is on." />
          )}
        </main>
      </div>
      <Asks here={here} />
    </div>
  );
}

/** One computer's part of the window: the page of the app there in its frame, and over it whatever has to be said first. */
function Open({ computer, place, here, beside, onMoved, onList, onBack }: { computer: Computer; place: Place; here: boolean; beside: boolean; onMoved: (project: string | null, thread: string | null) => void; onList: () => void; onBack: () => void }) {
  const { id, name, standing, page } = computer;
  const wanted = place.project !== null || place.thread !== null;

  // Just let in: on to its projects.
  useEffect(() => {
    if (here && !wanted && (standing === "on" || standing === "connecting")) onBack();
  }, [here, wanted, standing, onBack]);
  // Gone elsewhere: the question there goes with it.
  useEffect(() => {
    if (!here) stopKnocking();
  }, [here]);
  useEffect(() => {
    if (here && standing === "on") rememberComputer(id);
  }, [here, standing, id]);

  const project = computer.projects.find((p) => p.id === (place.thread ? computer.threads[place.thread]?.project_id : place.project))?.name;
  let over: ReactNode = null;
  if (standing === "new") over = <LetIn computer={computer} />;
  else if (standing === "off")
    over = (
      <Card icon={<Moon className="h-8 w-8 text-[var(--text-muted)]" aria-hidden />} title={`${name} is off`} text={`${project ?? "Its projects"} ${project ? "lives" : "live"} there, and ${project ? "opens" : "open"} again as soon as that computer is on.${computer.since ? ` It has been off${since(computer.since)}.` : ""}`} />
    );
  else if (standing === "shut") over = <Why why="off" name={name} />;
  return (
    <>
      {page && wanted && standing !== "new" ? <Frame key={buildOf(page)} computer={computer} page={page} place={place} here={here && !over} beside={beside} onMoved={onMoved} onList={onList} onBack={onBack} /> : null}
      {over ? (
        <div className="absolute inset-0 flex flex-col bg-[var(--bg)]">
          <Back name={name} onClick={onBack} />
          <div className="min-h-0 flex-1">{over}</div>
        </div>
      ) : page || !wanted ? null : (
        <Waiting text={`Looking for ${name}…`} />
      )}
    </>
  );
}

function Frame({ computer, page, place, here, beside, onMoved, onList, onBack }: { computer: Computer; page: string; place: Place; here: boolean; beside: boolean; onMoved: (project: string | null, thread: string | null) => void; onList: () => void; onBack: () => void }) {
  const { id, name, standing } = computer;
  const qc = useQueryClient();
  const frame = useRef<HTMLIFrameElement>(null);
  const bridge = useRef<Bridge | null>(null);
  const theme = useTheme();
  const [stand, setStand] = useState<Stand>({ is: "connecting" });
  /** Null until the page is there; then whether it leaves the list to this one. An older app doesn't. */
  const [bare, setBare] = useState<boolean | null>(null);
  const up = bare !== null;
  const [slow, setSlow] = useState(false);
  // As it is when the frame is made: the address stays the same afterwards, or the page would load anew.
  const [first, setFirst] = useState(() => ({ n: 0, page, theme, place }));
  const src = `${first.page}?theme=${first.theme}&bare=1&on=${encodeURIComponent(name)}#/${first.place.thread ? `t/${encodeURIComponent(first.place.thread)}` : `p/${encodeURIComponent(first.place.project ?? "")}`}`;
  /** What the page there shows, as far as it was told or says so. */
  const shows = useRef(first.place);

  const says = useRef({ onMoved, onList, onBack, here });
  says.current = { onMoved, onList, onBack, here };
  const reload = useCallback(() => {
    setBare(null);
    setSlow(false);
    setWas(false);
    shows.current = place;
    setFirst({ n: first.n + 1, page, theme, place });
  }, [first.n, page, theme, place]);

  useEffect(() => {
    const b = new Bridge({
      ...ways(id),
      ask: false,
      tell: (msg) => frame.current?.contentWindow?.postMessage(msg, "*"),
      stand: setStand,
      ready: setBare,
      at: (project, thread) => {
        if (!project && !thread) return;
        shows.current = { computer: id, project: thread ? null : project, thread };
        if (says.current.here) says.current.onMoved(shows.current.project, thread);
      },
      back: () => says.current.onBack(),
      sidebar: () => says.current.onList(),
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
  }, [id, first.n]);

  // Looking at it: it is showing, and so is the window.
  useEffect(() => {
    const look = () => bridge.current?.look(here && document.visibilityState === "visible");
    look();
    document.addEventListener("visibilitychange", look);
    window.addEventListener("online", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("online", look);
    };
  }, [here, first.n]);

  useEffect(() => {
    if (up) bridge.current?.theme(theme);
  }, [theme, up]);
  useEffect(() => {
    if (bare) bridge.current?.around(beside);
  }, [beside, bare]);

  // Something else was chosen in the list, or by a notification.
  useEffect(() => {
    const now = shows.current;
    if (!up || (place.thread ? place.thread === now.thread : place.project === now.project && !now.thread)) return;
    shows.current = place;
    if (place.thread) bridge.current?.thread(place.thread);
    else if (bare && place.project) bridge.current?.project(place.project);
    else reload();
  }, [place, up, bare, reload]);

  // Its other connection got through: then so does this one.
  useEffect(() => {
    if (standing === "on") bridge.current?.retry();
  }, [standing]);
  // The list says when the computer went, or came back with a newer app.
  const why = stand.is === "closed" ? stand.why : null;
  useEffect(() => {
    if (why) void qc.invalidateQueries({ queryKey: COMPUTERS_KEY });
  }, [why, qc]);

  useEffect(() => {
    if (up) return;
    const t = window.setTimeout(() => setSlow(true), SLOW_MS);
    return () => window.clearTimeout(t);
  }, [up, first.n]);

  const [was, setWas] = useState(false);
  useEffect(() => {
    if (stand.is === "open" && up) setWas(true);
  }, [stand, up]);

  let over: ReactNode = null;
  if (stand.is === "closed" && LET_IN_FIRST.has(stand.why)) over = <LetIn computer={{ ...computer, why: stand.why }} />;
  else if (stand.is === "closed" && (isFinal(stand.why) || !was)) over = <Why why={stand.why} name={name} onAgain={() => (up ? bridge.current?.retry() : reload())} />;
  else if (!up && slow)
    over = (
      <Card title="This is taking long" text={`The page comes from ${name}, over its internet connection.`}>
        <Button size="sm" variant="primary" onClick={reload}>
          Load it again
        </Button>
      </Card>
    );
  else if (!was) over = <Waiting text={`Opening ${computer.projects.find((p) => p.id === place.project)?.name ?? `the projects on ${name}`}…`} />;

  return (
    <div className="flex h-full flex-col">
      {over || bare === false ? <Back name={name} onClick={onBack} /> : null}
      <div className="relative min-h-0 flex-1">
        <iframe
          key={first.n}
          ref={frame}
          src={src}
          title={`Projects on ${name}`}
          // No origin of its own: it can't read Promptly's sign-in or storage, or call its API.
          sandbox="allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox"
          allow="clipboard-write *"
          className="h-full w-full border-0"
          // Covered: neither read out nor reached by Tab.
          aria-hidden={over !== null}
          tabIndex={over ? -1 : undefined}
        />
        {over ? <div className="absolute inset-0 bg-[var(--bg)]">{over}</div> : null}
      </div>
    </div>
  );
}

/** Over what has no way back of its own. */
function Back({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-1 border-b border-[var(--border)] px-1.5">
      <button type="button" aria-label="Back to your projects" onClick={onClick} className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text)] hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]">
        <ArrowLeft className="h-5 w-5" />
      </button>
      <span className="min-w-0 truncate text-sm font-medium">{name}</span>
    </div>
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

function Card({ icon, title, text, children }: { icon?: ReactNode; title: string; text: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="motion-fade-in flex max-w-sm flex-col items-center gap-3 text-center" role="status">
        {icon ?? <ProjectsMark className="h-10 w-10" />}
        <h2 className="text-base font-semibold">{title}</h2>
        <div className="text-sm text-[var(--text-muted)]">{text}</div>
        {children}
      </div>
    </div>
  );
}

function Why({ why, name, onAgain }: { why: Parameters<typeof sayWhy>[0]; name: string; onAgain?: () => void }) {
  const said = sayWhy(why, name);
  return (
    <Card title={said.title} text={said.text}>
      {said.again && onAgain ? (
        <Button size="sm" variant="primary" onClick={onAgain}>
          {said.again}
        </Button>
      ) : null}
    </Card>
  );
}

const lock = <LockKeyhole className="h-8 w-8 text-[var(--text-muted)]" aria-hidden />;

/** The first time: somebody has to say yes, there or on any device that is in already. */
function LetIn({ computer }: { computer: Computer }) {
  const { id, name } = computer;
  const knock = useFar((s) => (s.knock?.computer === id ? s.knock : null));
  if (knock?.code)
    return (
      <Card icon={lock} title="Let this device in" text={`Say yes on ${name}, or on a phone or computer you already use for your projects. It asks there, and shows this same number.`}>
        <p className="text-3xl font-semibold tabular-nums tracking-[0.14em]" aria-label={`The number is ${knock.code}`}>
          {knock.code}
        </p>
        <p className="text-xs text-[var(--text-muted)]">You only do this once.</p>
      </Card>
    );
  if (knock && !knock.why) return <Waiting text={`Opening ${name}…`} />;
  const said = sayWhy(knock?.why ?? computer.why ?? "unknown", name);
  return (
    <Card icon={lock} title={said.title} text={said.text}>
      {said.again ? (
        <Button size="sm" variant="primary" onClick={() => letIn(id)}>
          {said.again}
        </Button>
      ) : null}
    </Card>
  );
}

/** Right after it came up a tap may have been meant for something else. */
const SETTLE_MS = 600;

/** Another device wants in at one of the computers this one is let in at. */
function Asks({ here }: { here: boolean }) {
  const asking = useFar((s) => s.asking);
  const at = useFar((s) => s.computers.find((c) => c.id === s.asking?.at)?.name);
  const [put, setPut] = useState<string | null>(null);
  const [ready, setReady] = useState<string | null>(null);
  const id = asking?.id ?? null;
  useEffect(() => {
    if (!id) return;
    const t = window.setTimeout(() => setReady(id), SETTLE_MS);
    return () => window.clearTimeout(t);
  }, [id]);
  const answer = (yes: boolean) => ready === id && answerDoor(yes);
  return (
    <Sheet open={here && !!asking && put !== id} onClose={() => setPut(id)} size="sm" dismissible={false}>
      <div className="flex flex-col items-center gap-3 pb-3 pt-1 text-center">
        <Laptop className="h-8 w-8 text-[var(--text-muted)]" aria-hidden />
        <h2 className="text-lg font-semibold">Let {asking?.name} open your projects?</h2>
        <p className="text-sm text-[var(--text-muted)]">Only say yes if it shows this number.</p>
        <p className="text-3xl font-semibold tabular-nums tracking-[0.14em]">{asking?.code}</p>
        <p className="text-xs text-[var(--text-muted)]">
          It asks at {at ?? "your computer"}. A yes counts at all your computers: it can then read your chats and files there and tell your agents what to do.
        </p>
        <div className="mt-1 flex w-full gap-2">
          <Button className="flex-1" size="lg" onClick={() => answer(false)}>
            Not mine
          </Button>
          <Button className="flex-1" size="lg" variant="primary" onClick={() => answer(true)}>
            Let it in
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

/** No project to list. */
function Nothing({ computers }: { computers: Computer[] }) {
  const on = computers.find((c) => c.standing === "on" && c.loaded);
  if (on) return <Card title={`No projects on ${on.name} yet`} text="Add one in the Promptly app there, and it shows up here." />;
  const trouble = computers.find((c) => c.standing === "trouble");
  if (trouble?.why) return <Why why={trouble.why} name={trouble.name} />;
  return (
    <Card
      title="Your computer isn't connected"
      text="Projects shows what your agents do on your own computers. Turn it on there: in the Promptly app, open Settings, General, turn on Projects, connect it to your Promptly account and switch on “Open these projects in Promptly”. The computer has to be on and awake."
    />
  );
}

function Waiting({ text }: { text: string }) {
  return (
    <div className="flex h-full items-center justify-center text-sm text-[var(--text-muted)]" role="status">
      <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
      {text}
    </div>
  );
}
