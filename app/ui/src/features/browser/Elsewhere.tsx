import { useCallback, useEffect, useState } from "react";
import { Button, Dialog, Spinner, toast } from "@/components/ui";
import { getShell, shellError, type PpElsewhere } from "@/lib/shell";
import { openAppSettings } from "@/features/promptly/store";
import { held } from "@/lib/keys/chords";
import { DeviceIcon, useSync } from "./devices";
import { Fav } from "./Fav";
import { hostOf, web } from "./store";

const ago = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

export function since(at: number, now = Date.now()): string {
  const min = Math.round((at - now) / 60_000);
  if (min > -2) return "now";
  if (min > -60) return ago.format(min, "minute");
  if (min > -60 * 24) return ago.format(Math.round(min / 60), "hour");
  return ago.format(Math.round(min / 60 / 24), "day");
}

/** What is open on the person's other computers. Pins and groups are left out: they are here as well. */
export function Elsewhere() {
  const open = useSync((s) => s.elsewhere);
  return (
    <Dialog open={open} onOpenChange={(elsewhere) => useSync.setState({ elsewhere })} title="Open on your other computers" description="Click a page to open it here as well.">
      {open ? <Lists /> : null}
    </Dialog>
  );
}

function Lists() {
  const on = useSync((s) => s.now?.tabs);
  const [lists, setLists] = useState<PpElsewhere[] | null>(null);
  const [error, setError] = useState("");
  // As a link: with Ctrl or the middle button it opens behind, and the list stays.
  const open = (url: string, back: boolean) => {
    void web("new", { text: url, back }).then(() => back && toast("Opened here"));
    if (!back) useSync.setState({ elsewhere: false });
  };
  const load = useCallback(async () => {
    try {
      setLists(((await getShell()?.web?.("sync", { call: { do: "others" } })) as PpElsewhere[] | undefined) ?? []);
      setError("");
    } catch (e) {
      setError(shellError(e));
    }
  }, []);
  useEffect(() => void (on && load()), [on, load]);
  if (!on)
    return (
      <div className="pb-3 text-sm text-fg-muted">
        <p>Turn on keeping tabs in step, here and on your other computers. Their open tabs then show here.</p>
        <Button className="mt-3" size="sm" onClick={() => (useSync.setState({ elsewhere: false }), openAppSettings("browser-devices"))}>
          Open settings
        </Button>
      </div>
    );
  if (error)
    return (
      <p role="alert" className="pb-3 text-sm text-danger-text">
        {error}
      </p>
    );
  if (!lists) return <Spinner label="Looking" className="my-4" />;
  const some = lists.map((l) => ({ ...l, tabs: l.tabs.filter((t) => !t.pinned && t.group === undefined) })).filter((l) => l.tabs.length);
  if (!some.length) return <p className="pb-3 text-sm text-fg-muted">Nothing is open on your other computers.</p>;
  return (
    <div className="pb-2">
      {some.map((l) => (
        <section key={l.device} aria-label={l.name} className="mb-3">
          <h3 className="flex items-center gap-2 py-1.5 text-sm font-medium text-fg">
            <DeviceIcon kind="computer" className="size-4 text-fg-muted" />
            <span className="min-w-0 truncate">{l.name}</span>
            <span className="text-xs font-normal text-fg-subtle">{since(l.at)}</span>
          </h3>
          <ul>
            {l.tabs.map((t, i) => (
              <li key={i}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-hover focus-ring"
                  title={t.url}
                  onClick={(e) => open(t.url, held(e))}
                  onAuxClick={(e) => e.button === 1 && open(t.url, true)}
                >
                  <Fav url={t.url} />
                  <span className="min-w-0 flex-1 truncate text-fg">{t.title || t.url}</span>
                  <span className="max-w-[35%] shrink-0 truncate text-xs text-fg-subtle">{hostOf(t.url).replace(/^www\./, "")}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
