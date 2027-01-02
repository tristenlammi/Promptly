import { Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ASKED } from "@/features/browser/permissions";
import { setLook, useWebStore, web } from "@/features/browser/store";
import { Button, IconButton, Input, SegmentedControl, Select, Switch } from "@/components/ui";
import { getShell, shellError, type PpSites, type PpWebArgs } from "@/lib/shell";
import { DefaultBrowser } from "./browser/DefaultBrowser";
import { ImportRows } from "./browser/ImportRows";
import { InStep } from "./browser/InStep";
import { Profiles } from "./browser/Profiles";
import { SearchEngine } from "./browser/SearchEngine";
import { Heading, Row, SectionTitle } from "./ui";

const asked = (now: PpSites | null) => ASKED.filter((k) => now?.kinds?.includes(k.id) ?? true);
const plain = (site: string) => site.replace(/^https:\/\//, "").replace(/\/$/, "");

/** With profiles each has its own of what these sections are about: which one this is. */
export function useProfileHere(): { no: number | undefined; name: string | undefined } {
  const profile = useWebStore((s) => s.state?.profile);
  return { no: profile?.now, name: profile?.list.find((p) => p.no === profile.now)?.name };
}

export function ForProfile() {
  const { name } = useProfileHere();
  return name ? <p className="mb-2 text-sm text-fg-muted">For "{name}", the profile you are in.</p> : null;
}

/** What the browser is to this computer, and what it looks in. */
export function BrowserSection() {
  const own = useWebStore((s) => s.look.own);
  return (
    <>
      <SectionTitle title="General" />
      <DefaultBrowser />
      <SearchEngine />
      <Row label="Find your notes and files too" hint="When you type words in the address box, your own Promptly server is asked for them. Never for an address, and never in a private window.">
        <Switch aria-label="Find your notes and files too" checked={own} onChange={(v) => setLook({ own: v })} />
      </Row>
      <ImportRows />
    </>
  );
}

export function BrowserDevices() {
  return (
    <>
      <SectionTitle title="Profiles and devices" />
      <Profiles />
      <InStep />
    </>
  );
}

/** What sites may ask for, and the ones with an answer of their own. */
export function BrowserSites() {
  const [now, setNow] = useState<PpSites | null>(null);
  const [error, setError] = useState("");
  const run = useCallback(async (op: string, args?: PpWebArgs) => {
    try {
      setNow((await getShell()?.web?.(op, args)) as PpSites);
      setError("");
      return true;
    } catch (e) {
      setError(shellError(e));
      return false;
    }
  }, []);
  const { no } = useProfileHere();
  // Again when the window is come back to: a site may have been answered meanwhile.
  useEffect(() => {
    const look = () => void run("sites");
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [run, no]);

  return (
    <>
      <SectionTitle title="Site permissions" intro="What sites may ask you for. Your own Promptly and its apps are not affected." />
      <ForProfile />
      {error ? (
        <p role="alert" className="mb-2 text-sm text-danger-text">
          {error}
        </p>
      ) : null}
      {asked(now).map((k) => (
        <Row key={k.id} label={k.label} hint={k.hint}>
          <SegmentedControl<"ask" | "never">
            aria-label={k.label}
            value={now?.never.includes(k.id) ? "never" : "ask"}
            onChange={(v) => void run("sites-ask", { kind: k.id, on: v === "ask" })}
            segments={[
              { value: "ask", label: "Can ask" },
              { value: "never", label: "Never" },
            ]}
          />
        </Row>
      ))}
      <Heading>Sites with their own answer</Heading>
      <p className="text-sm text-fg-muted">These go first, also when the rest can never ask. A site you say yes or no to is added here.</p>
      <Sites now={now} run={run} />
    </>
  );
}

function Sites({ now, run }: { now: PpSites | null; run: (op: string, args?: PpWebArgs) => Promise<boolean> }) {
  const [site, setSite] = useState("");
  const [kind, setKind] = useState("location");
  if (!now) return null;
  if (!now.sites)
    return (
      <Row label="They show once the browser has been open.">
        <Button size="sm" onClick={() => void web("show")}>
          Open the browser
        </Button>
      </Row>
    );
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await run("sites-answer", { text: site, kind, on: true })) setSite("");
  };
  return (
    <>
      <ul aria-label="Sites with their own answer">
        {now.sites.map((s) => {
          const what = ASKED.find((k) => k.id === s.kind)?.short ?? s.kind;
          return (
            <li key={`${s.site} ${s.kind}`} className="set-row flex items-center gap-3 py-2!">
              <span className="min-w-0 flex-1 truncate text-sm text-fg" title={s.site}>
                {plain(s.site)}
              </span>
              <span className="w-32 shrink-0 text-sm text-fg-muted">{what}</span>
              <Select
                aria-label={`${what} for ${plain(s.site)}`}
                value={s.allow ? "yes" : "no"}
                onChange={(v) => void run("sites-answer", { text: s.site, kind: s.kind, on: v === "yes" })}
                options={[
                  { value: "yes", label: "Allowed" },
                  { value: "no", label: "Blocked" },
                ]}
                className="w-24"
              />
              <IconButton label={`Remove ${plain(s.site)}, ${what}`} icon={<Trash2 />} onClick={() => void run("sites-answer", { text: s.site, kind: s.kind })} />
            </li>
          );
        })}
      </ul>
      {now.sites.length === 0 ? <p className="py-3 text-sm text-fg-subtle">None yet.</p> : null}
      <form onSubmit={(e) => void add(e)} className="mt-3 flex flex-wrap items-center gap-2">
        <Input aria-label="Site to allow" placeholder="maps.example.com" value={site} onChange={(e) => setSite(e.target.value)} className="min-w-0 flex-1" />
        <Select aria-label="What to allow" value={kind} onChange={setKind} options={asked(now).map((k) => ({ value: k.id, label: k.short }))} className="w-40" />
        <Button type="submit" disabled={!site.trim()}>
          Allow
        </Button>
      </form>
    </>
  );
}
