import { Blocks, FolderPlus, House, Settings, TriangleAlert } from "lucide-react";
import { href, useRoute } from "@/app/router";
import { isAway } from "@/lib/away";
import { cn } from "@/lib/cn";
import { useProviders } from "@/stores";
import { startAddProject } from "./adding";

/** A dot per installed agent (green: signed in), and a warning when none can be used. */
function ProviderStatus() {
  const providers = useProviders();
  const installed = providers.filter((p) => p.installed);
  if (providers.length === 0) return null;
  const usable = installed.filter((p) => p.auth.status !== "signed_out" && !p.problem);
  const link = href({ name: "settings", section: "providers" });

  if (usable.length === 0) {
    return (
      <a
        href={link}
        className="flex min-w-0 items-center gap-1 rounded-row px-1.5 py-1 text-xs text-warning-text hover:bg-hover focus-ring"
        title={installed.length === 0 ? "No agent is installed yet. Open Providers to set one up." : "No agent is signed in. Open Providers to fix that."}
      >
        <TriangleAlert className="size-3.5 shrink-0" />
        <span className="truncate">{installed.length === 0 ? "No agent installed" : "No agent signed in"}</span>
      </a>
    );
  }
  return (
    <a href={link} aria-label="Agents" className="flex items-center gap-1.5 rounded-row px-1.5 py-1.5 hover:bg-hover focus-ring">
      {installed.map((p) => {
        const state = p.problem ? p.problem : p.auth.status === "signed_out" ? "not signed in" : p.auth.status === "unknown" ? "ready" : "signed in";
        const tone = p.problem ? "bg-danger" : p.auth.status === "signed_out" ? "bg-warning" : p.auth.status === "unknown" ? "bg-fg-subtle" : "bg-success";
        return <span key={p.id} role="img" aria-label={`${p.name}: ${state}`} title={`${p.name}: ${state}`} className={cn("size-2 rounded-full", tone)} />;
      })}
    </a>
  );
}

const ROW = "flex h-control min-w-0 flex-1 items-center gap-2.5 rounded-btn px-2.5 text-sm text-fg-muted hover:bg-hover hover:text-fg focus-ring [&_svg]:size-4.5";

/** Under the list: a new project, and how the agents are. Without a dock below it (a narrow
 *  window), the ways to the rest of Projects too. */
export function SidebarFooter({ framed = false }: { framed?: boolean }) {
  const plugins = useRoute().name === "plugins";
  // The settings are the computer's.
  if (isAway()) return null;
  return (
    <div className="shrink-0 border-t border-border-subtle p-2">
      <div className="flex items-center gap-1">
        <button type="button" title="Add a folder as a project" onClick={() => void startAddProject()} className={ROW}>
          <FolderPlus className="shrink-0" /> <span className="truncate">Add project</span>
        </button>
        <ProviderStatus />
      </div>
      {framed ? null : (
        <>
          <a href={href({ name: "home" })} className={ROW}>
            <House className="shrink-0" /> <span className="truncate">Start</span>
          </a>
          <a href={href({ name: "plugins" })} aria-current={plugins ? "page" : undefined} className={cn(ROW, plugins && "bg-active text-fg")}>
            <Blocks className="shrink-0" /> <span className="truncate">Plugins</span>
          </a>
          <a href={href({ name: "settings", section: "general" })} className={ROW}>
            <Settings className="shrink-0" /> <span className="truncate">Settings</span>
          </a>
        </>
      )}
    </div>
  );
}
