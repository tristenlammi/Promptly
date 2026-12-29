import * as RD from "@radix-ui/react-dialog";
import { Blocks, Bot, FolderPlus, LayoutGrid, Search, Settings, SquarePen, SquareTerminal } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button, IconButton } from "@/components/ui";
import { openPalette } from "@/features/palette/openState";
import { startAddProject } from "@/features/sidebar/adding";
import { helperTask } from "@/features/sidebar/model";
import { goToThread, useWaiting } from "@/features/sidebar/going";
import { openNewThread } from "@/features/sidebar/NewThreadDialog";
import { ProjectTile } from "@/features/sidebar/ProjectTile";
import { asking } from "@/features/start/StartPage";
import { useOrganising, useProjects, useProviders } from "@/stores";
import { Count } from "./Dock";
import { useDockRoom } from "./dockPrefs";
import { href, navigate, useRoute } from "./router";

/** What the bar keeps free under a page: the web's `DOCK_ROOM.phone`. */
const ROOM = 82;

/**
 * The bar at the bottom of a phone, the same one as Promptly's there: the main thing at the left,
 * the box to ask or find in, and everything else at the right. In a chat its message box lies in
 * this place instead.
 */
export function PhoneBar() {
  const route = useRoute();
  const [open, setOpen] = useState(false);
  const waiting = useWaiting();
  useDockRoom(ROOM);
  const home = route.name === "home";
  // Another page: back out of the way.
  const at = href(route);
  useEffect(() => setOpen(false), [at]);

  return (
    <>
      <nav aria-label="Dock" className="dock">
        <a href="#/" draggable={false} aria-label="Start" aria-current={home ? "page" : undefined} data-dock="start" className="dk" onClick={() => home && document.querySelector(".ph-page")?.scrollTo({ top: 0, behavior: "smooth" })}>
          <span className="dk-face" data-main="">
            <SquareTerminal />
          </span>
        </a>
        <button type="button" className="dock-ask" onClick={() => openPalette("", "pill")}>
          <Search aria-hidden />
          <span>Ask or find</span>
        </button>
        <button type="button" className="dk" aria-haspopup="dialog" aria-expanded={open} aria-label={waiting.length > 0 ? `Everything else, ${waiting.length} waiting for you` : "Everything else"} onClick={() => setOpen(true)}>
          <span className="dk-face" data-plain="">
            <LayoutGrid />
            <Count n={waiting.length} />
          </span>
        </button>
      </nav>
      <RD.Root open={open} onOpenChange={setOpen}>
        <RD.Portal>
          <RD.Overlay data-veil="" className="fixed inset-0 z-40 bg-backdrop/40 animate-fade-in" />
          <RD.Content aria-describedby={undefined} data-from="dock" className="rise px-2.5 py-3.5">
            <RD.Title className="sr-only">Everything else</RD.Title>
            <Inside close={() => setOpen(false)} />
          </RD.Content>
        </RD.Portal>
      </RD.Root>
    </>
  );
}

const SHOWN = 3;

function Inside({ close }: { close: () => void }) {
  const { projects } = useProjects();
  const { archived, pinned } = useOrganising();
  const waiting = useWaiting();
  const providers = useProviders();
  const noAgent = providers.length > 0 && !providers.some((p) => p.installed && p.auth.status !== "signed_out" && !p.problem);
  const listed = projects.filter((p) => !(p.id in archived)).sort((a, b) => Number(b.id in pinned) - Number(a.id in pinned) || b.last_opened_at - a.last_opened_at);
  const waits = (id: string) => waiting.filter((t) => t.project_id === id).length;
  const then = (go: () => void) => () => {
    close();
    go();
  };

  return (
    <div className="min-h-0 overflow-y-auto">
      {waiting.length > 0 ? (
        <section aria-label="Needs you" className="mb-3">
          <h2 className="px-2 pb-1 text-sm font-semibold">Needs you</h2>
          {waiting.slice(0, SHOWN).map((t) => {
            const project = projects.find((p) => p.id === t.project_id);
            return (
              <button key={t.id} type="button" onClick={then(() => goToThread(t))} className="st-l mx-0! w-full">
                {project ? <ProjectTile project={project} /> : null}
                <span className="st-words">
                  <span>{helperTask(t) || project?.name || "Untitled"}</span>
                  <span className="st-second">{asking({ thread: t })}</span>
                </span>
              </button>
            );
          })}
          {waiting.length > SHOWN ? <p className="px-2 pt-1 text-xs text-fg-muted">{waiting.length - SHOWN} more on the start page.</p> : null}
        </section>
      ) : null}
      <div className="flex items-center justify-between px-2 pb-1.5">
        <h2 className="text-sm font-semibold">Projects</h2>
        <div className="flex items-center gap-0.5">
          <IconButton label="Plugins" icon={<Blocks />} onClick={then(() => navigate({ name: "plugins" }))} />
          <IconButton label="Settings" icon={<Settings />} onClick={then(() => navigate({ name: "settings", section: "general" }))} />
        </div>
      </div>
      {noAgent ? (
        <Button variant="ghost" icon={<Bot />} className="mb-1 text-warning-text" onClick={then(() => navigate({ name: "settings", section: "providers" }))}>
          No agent is ready
        </Button>
      ) : null}
      <div className="ph-grid">
        <One name="New chat" onClick={then(() => openNewThread())}>
          <span className="dk-face" data-plain="">
            <SquarePen />
          </span>
        </One>
        {listed.map((p) => (
          <One key={p.id} name={p.name} count={waits(p.id)} onClick={then(() => navigate({ name: "project", projectId: p.id }))}>
            <span className="dk-face">
              <ProjectTile project={p} />
              <Count n={waits(p.id)} />
            </span>
          </One>
        ))}
        <One name="Add project" onClick={then(() => void startAddProject())}>
          <span className="dk-face" data-plain="">
            <FolderPlus />
          </span>
        </One>
      </div>
    </div>
  );
}

const One = ({ name, count = 0, onClick, children }: { name: string; count?: number; onClick: () => void; children: ReactNode }) => (
  <button type="button" aria-label={count > 0 ? `${name}, ${count} waiting for you` : name} onClick={onClick} className="ph-one">
    {children}
    <span>{name}</span>
  </button>
);
