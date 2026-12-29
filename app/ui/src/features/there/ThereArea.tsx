import { LockKeyhole, Monitor, Moon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toggleSidebar, useLayout } from "@/app/layout";
import { useLook } from "@/app/looks";
import { navigate, useRoute, type Route } from "@/app/router";
import { useResolvedTheme } from "@/app/ThemeController";
import { Button, Dialog, Spinner } from "@/components/ui";
import { cn } from "@/lib/cn";
import { ThereSocket, there } from "./socket";
import { firstProject, letIn, stopKnocking, useComputer, useThere, type Computer } from "./store";
import { sayWhy, since } from "./words";

type At = Extract<Route, { name: "there" }>["at"];
const SLOW_MS = 30_000;

/**
 * Over the main part of the window: a project on another computer. What is shown is that
 * computer's own page, in a frame that is given nothing; the list stays this one's. The last one
 * stays loaded, so that going back and forth costs nothing.
 */
export function ThereArea() {
  const route = useRoute();
  const here = route.name === "there";
  const now = here ? route.computer : null;
  const [last, setLast] = useState<string | null>(null);
  useEffect(() => {
    if (now) setLast(now);
  }, [now]);
  const shown = now ?? last;
  const computer = useComputer(shown);
  const back = useThere((s) => s.back);
  if (!shown) return null;
  return (
    <div className={cn("absolute inset-0 z-10 bg-canvas", !here && "invisible")} inert={!here} data-there={here ? shown : undefined}>
      {computer ? (
        <There key={shown} computer={computer} here={here} at={here ? route.at : undefined} />
      ) : (
        <Notice icon={<Monitor />} title="This computer isn't connected any more" text="It was taken out of your Promptly account, or you signed out." />
      )}
      {back ? <LetBack id={back} /> : null}
    </div>
  );
}

function There({ computer, here, at }: { computer: Computer; here: boolean; at: At }) {
  const { id, name, standing } = computer;
  // Chosen by its heading alone, or just let in: on to the project used last.
  const first = standing === "on" && here && !at ? firstProject(computer)?.id : undefined;
  useEffect(() => {
    if (first) navigate({ name: "there", computer: id, at: { project: first } }, { replace: true });
  }, [first, id]);

  const project = useThere((s) => {
    const c = s.computers.find((c) => c.id === id);
    const its = at && ("project" in at ? at.project : c?.threads[at.thread]?.project_id);
    return c?.projects.find((p) => p.id === its)?.name;
  });

  if (standing === "new") return <LetIn computer={computer} here={here} />;
  if (standing === "off")
    return <Notice icon={<Moon />} title={`${name} is off`} text={`${project ?? "Its projects"} ${project ? "lives" : "live"} there, and ${project ? "opens" : "open"} again as soon as that computer is on.${computer.since ? ` It has been off${since(computer.since)}.` : ""}`} />;
  if (standing === "shut" || (standing === "trouble" && computer.why)) {
    const said = sayWhy(standing === "shut" ? "off" : computer.why!, name);
    return <Notice icon={<Monitor />} title={said.title} text={said.text} />;
  }
  if (computer.loaded && computer.projects.length === 0) return <Notice icon={<Monitor />} title={`No projects on ${name} yet`} text="Add one in the Promptly app there, and it shows up here." />;
  if (!computer.page || !at) return <Opening name={name} />;
  return <Frame key={computer.page} computer={computer} at={at} here={here} />;
}

const base = () => (location.protocol === "tauri:" ? "ppthere://localhost" : "http://ppthere.localhost");
const hashOf = (at: NonNullable<At>) => ("project" in at ? `#/p/${encodeURIComponent(at.project)}` : `#/t/${encodeURIComponent(at.thread)}`);
const same = (a: At, b: { project: string | null; thread: string | null } | null) => !!a && !!b && ("project" in a ? a.project === b.project : a.thread === b.thread);

function Frame({ computer, at, here }: { computer: Computer; at: NonNullable<At>; here: boolean }) {
  const { id, name } = computer;
  const frame = useRef<HTMLIFrameElement>(null);
  const socket = useRef<ThereSocket | null>(null);
  const theme = useResolvedTheme();
  const { colours } = useLook();
  const { sidebarOpen } = useLayout();
  const [up, setUp] = useState(false);
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // The address is made once: another one would load the page anew.
  const [src] = useState(() => `${base()}/${encodeURIComponent(id)}/away.html?bare=1&theme=${theme}&on=${encodeURIComponent(name)}`);
  const [first] = useState(at);
  /** What the page there says it shows, and whether it is to be told of a change here. */
  const shows = useRef<{ project: string | null; thread: string | null } | null>(null);
  const looking = useRef(false);

  const tell = useCallback((msg: Record<string, unknown>) => frame.current?.contentWindow?.postMessage(msg, "*"), []);

  useEffect(() => {
    const heard = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const msg = e.data as { pp?: unknown; s?: unknown; project?: unknown; thread?: unknown } | null;
      if (!msg || typeof msg !== "object") return;
      switch (msg.pp) {
        case "ready":
          socket.current?.close();
          setUp(true);
          break;
        case "open": {
          socket.current?.close();
          const s = new ThereSocket(id, { closed: () => {} });
          socket.current = s;
          s.onopen = () => {
            s.look(looking.current);
            tell({ pp: "opened" });
          };
          s.onmessage = (m) => tell({ pp: "said", s: m.data });
          s.onclose = () => socket.current === s && tell({ pp: "closed" });
          break;
        }
        case "send":
          if (typeof msg.s === "string") socket.current?.send(msg.s);
          break;
        case "close": {
          const s = socket.current;
          socket.current = null;
          s?.close();
          break;
        }
        case "at": {
          const project = typeof msg.project === "string" ? msg.project : null;
          const thread = typeof msg.thread === "string" ? msg.thread : null;
          if (!project && !thread) break;
          shows.current = { project, thread };
          useThere.setState({ open: { computer: id, project, thread } });
          break;
        }
        case "sidebar":
          toggleSidebar();
          break;
        case "back":
          // On a phone, where the start page has the projects of every computer.
          navigate({ name: "home" });
          break;
      }
    };
    window.addEventListener("message", heard);
    return () => {
      window.removeEventListener("message", heard);
      const s = socket.current;
      socket.current = null;
      s?.close();
    };
  }, [id, tell, attempt]);

  // The address follows the page (a chat chosen there), and the page the address (one chosen here).
  const open = useThere((s) => (s.open?.computer === id ? s.open : null));
  useEffect(() => {
    if (!here || !open) return;
    if (open.thread ? !same(at, open) : open.project && !same(at, open)) {
      if (shows.current === null) return;
      navigate({ name: "there", computer: id, at: open.thread ? { thread: open.thread } : { project: open.project! } }, { replace: true });
    }
    // Only when the page says something new.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (!up || same(at, shows.current) || (at === first && !shows.current)) return;
    tell("project" in at ? { pp: "project", id: at.project } : { pp: "thread", id: at.thread });
  }, [at, up, first, tell]);

  useEffect(() => {
    if (up) tell({ pp: "theme", theme });
  }, [theme, up, tell]);
  useEffect(() => {
    if (up) tell({ pp: "around", sidebar: sidebarOpen, colours });
  }, [sidebarOpen, colours, up, tell]);

  // Looked at here, nothing of it is sent to the person's phone as well.
  useEffect(() => {
    const look = () => {
      const now = here && document.visibilityState === "visible";
      if (now !== looking.current) socket.current?.look(now);
      looking.current = now;
    };
    look();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [here]);

  useEffect(() => {
    if (up) return;
    const t = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(t);
  }, [up, attempt]);

  return (
    <>
      <iframe
        key={attempt}
        ref={frame}
        src={`${src}${hashOf(first)}`}
        title={`Projects on ${name}`}
        // No origin of its own: it reaches nothing of this app but the messages above.
        sandbox="allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox"
        allow="clipboard-write *"
        className={cn("h-full w-full border-0 transition-opacity duration-200", up ? "opacity-100" : "opacity-0")}
      />
      {up ? null : (
        <div className="absolute inset-0">
          {slow ? (
            <Notice icon={<Monitor />} title="This is taking long" text={`The page comes from ${name}, over its internet connection.`}>
              <Button
                size="sm"
                onClick={() => {
                  setSlow(false);
                  setAttempt((n) => n + 1);
                }}
              >
                Load it again
              </Button>
            </Notice>
          ) : (
            <Opening name={name} />
          )}
        </div>
      )}
    </>
  );
}

/** The first time: somebody has to say yes, on any device that is in already. */
function LetIn({ computer, here }: { computer: Computer; here: boolean }) {
  const { id, name } = computer;
  const knock = useThere((s) => (s.knock?.computer === id ? s.knock : null));
  // Gone elsewhere: the question there goes with it.
  useEffect(() => {
    if (!here && useThere.getState().knock) stopKnocking();
  }, [here]);
  useEffect(() => () => void (useThere.getState().knock && stopKnocking()), []);

  if (knock?.code)
    return (
      <Notice icon={<LockKeyhole />} title="Let this computer in" text="Open Promptly on your phone, or on a computer you already use. It asks there, and shows this same number.">
        <p className="font-mono text-3xl font-semibold tracking-[0.14em] text-fg" aria-label={`The number is ${knock.code}`}>
          {knock.code}
        </p>
        <p className="text-sm text-fg-subtle">You only do this once.</p>
      </Notice>
    );
  if (knock && !knock.why) return <Opening name={name} />;
  const why = knock?.why ?? (computer.why && computer.why !== "unknown" ? computer.why : null);
  const said = why && why !== "removed" ? sayWhy(why, name) : null;
  return (
    <Notice
      icon={<LockKeyhole />}
      title={said?.title ?? `Open the projects on ${name}?`}
      text={said?.text ?? (why === "removed" ? `This computer was taken off the list on ${name}, so it has to be let in again.` : "Only if you know it as your computer. You may be asked to say yes on your phone, or at a computer you already use.")}
    >
      <Button variant="primary" onClick={() => letIn(id)}>
        {said?.again ?? "Open them"}
      </Button>
    </Notice>
  );
}

/** Asked once, right after the digits were compared: now both know each other. */
function LetBack({ id }: { id: string }) {
  const name = useComputer(id)?.name;
  const over = () => useThere.setState({ back: null });
  if (!name) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && over()}
      size="sm"
      title="And the other way round?"
      description={`${name} can then open the projects on this computer too. You can change it at any time in Settings, General.`}
      footer={
        <>
          <Button onClick={over}>Not now</Button>
          <Button
            variant="primary"
            onClick={() => {
              void there("let_back", { computer: id }).catch(() => {});
              over();
            }}
          >
            Let {name} in
          </Button>
        </>
      }
    >
      {null}
    </Dialog>
  );
}

const Opening = ({ name }: { name: string }) => (
  <div className="flex h-full items-center justify-center gap-2 text-sm text-fg-subtle">
    <Spinner size="sm" label={`Opening ${name}…`} />
    Opening {name}…
  </div>
);

function Notice({ icon, title, text, children }: { icon: ReactNode; title: string; text: string; children?: ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div role="status" className="flex max-w-sm flex-col items-center gap-3 text-center motion-safe:animate-fade-in">
        <span aria-hidden className="text-fg-subtle [&_svg]:size-7">
          {icon}
        </span>
        <h1 className="text-lg font-semibold text-fg">{title}</h1>
        <p className="text-base text-fg-muted">{text}</p>
        {children}
      </div>
    </div>
  );
}
