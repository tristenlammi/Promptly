import { useProjectsStore } from "@/stores";
import { toast } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { getShell, shellError, type PpKeepCall, type PpWebTab } from "@/lib/shell";
import type { Rates } from "./convert";
import { useWebStore, web } from "./store";

/** A piece of a page for a project, with where it is from. */
export interface Clip {
  title: string;
  text: string;
  url?: string | null;
}

const ask = (call: PpKeepCall, id?: number) => {
  const shell = getShell();
  if (!shell?.web) throw new Error("Only the desktop app can do this.");
  return shell.web("keep", { ...(id === undefined ? {} : { id }), call });
};

/** Has the engine keep it where the project's agents find it. */
export const keepForProject = (project: string, { title, text, url }: Clip) => call("brief.clip", { project_id: project, title, text, url: url ?? null });

export type Place = "note" | "document" | { project: string };

/** Saves selected text, and says so. */
export async function saveText(tab: PpWebTab, text: string, to: Place) {
  const title = tab.title || tab.url;
  try {
    if (typeof to === "object") {
      const url = (await ask({ kind: "source" }, tab.id)) as string | null;
      await keepForProject(to.project, { title, text, url });
      const name = useProjectsStore.getState().projects.find((p) => p.id === to.project)?.name;
      toast.success(`Saved for ${name ?? "the project"}`, { description: "It's in the Clips folder on the project's shelf. Its agents can read it there." });
    } else told(await ask({ kind: to, title, text }, tab.id), to === "note" ? "Notes" : "Files");
  } catch (e) {
    toast.error("Couldn't save it", { description: typeof to === "object" ? errorMessage(e) : shellError(e) });
  }
}

function told(kept: unknown, place: string) {
  const { href, title } = (kept ?? {}) as { href?: string; title?: string };
  const { state } = useWebStore.getState();
  toast.success(`Saved to ${place}`, {
    description: title,
    duration: 7000,
    action: href?.startsWith("/") && state?.server ? { label: "Open", onClick: () => void web("new", { text: state.server + href }) } : undefined,
  });
}

/** Only pages of the web, and of one's own Promptly those that are not between people. */
export const savable = (tab: PpWebTab | null) => !!tab && /^https?:/.test(tab.url) && !tab.private;

/** The page as it would be printed, in Files. */
export async function savePage() {
  const { state } = useWebStore.getState();
  const tab = state?.tabs.find((t) => t.id === state.active) ?? null;
  if (!savable(tab)) return;
  const id = toast("Saving the page…", { duration: 0 });
  try {
    const kept = await ask({ kind: "pdf" }, tab!.id);
    toast.success("Saved to Files", { id, duration: 1 });
    told(kept, "Files");
  } catch (e) {
    toast.error("Couldn't save the page", { id, description: shellError(e) });
  }
}

export async function translate(tab: number, text: string, to: string): Promise<{ text: string; from: string }> {
  try {
    return (await ask({ kind: "translate", text, to }, tab)) as { text: string; from: string };
  } catch (e) {
    throw new Error(shellError(e), { cause: e });
  }
}

// ---- rates ------------------------------------------------------------------------------------------

let known: { country: string | null; rates: Rates | null; at: number } | null = null;
let asking: Promise<unknown> | null = null;

/** What was last heard of today's rates and of the country the person told their Promptly. Asks
 *  again now and then, without anybody waiting. */
export function ratesNow(): { country: string | null; rates: Rates | null } {
  const age = known ? Date.now() - known.at : Infinity;
  if (!asking && age > (known?.rates ? 6 * 3600_000 : 60_000))
    asking = Promise.resolve()
      .then(() => ask({ kind: "rates" }))
      .then((r) => void (known = { ...(r as { country: string | null; rates: Rates | null }), at: Date.now() }))
      .catch(() => void (known = { country: null, rates: null, ...known, at: Date.now() }))
      .finally(() => (asking = null));
  return known ?? { country: null, rates: null };
}
