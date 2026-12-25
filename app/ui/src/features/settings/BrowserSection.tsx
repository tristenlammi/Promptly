import { Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useWebStore, web } from "@/features/browser/store";
import { Button, IconButton, Input, SegmentedControl, Select } from "@/components/ui";
import { getShell, shellError, type PpSites, type PpWebArgs } from "@/lib/shell";
import { DefaultBrowser } from "./browser/DefaultBrowser";
import { HistorySettings } from "./browser/History";
import { ImportRows } from "./browser/ImportRows";
import { InStep } from "./browser/InStep";
import { Profiles } from "./browser/Profiles";
import { SearchEngine } from "./browser/SearchEngine";
import { ShieldSettings } from "./browser/Shield";
import { Row, SectionTitle } from "./ui";

/** What a site can ask for, in the words of someone who is asked. The shell knows them by `id`. */
const KINDS: { id: string; label: string; short: string; hint: string }[] = [
  { id: "location", label: "Your location", short: "Location", hint: "Where this computer is." },
  { id: "notifications", label: "Notifications", short: "Notifications", hint: "Messages in the corner of your screen. Promptly's own are not affected." },
  { id: "camera", label: "Camera", short: "Camera", hint: "For video calls, or a photo for a form." },
  { id: "microphone", label: "Microphone", short: "Microphone", hint: "For calls and dictation." },
  { id: "clipboard", label: "What you copied", short: "Clipboard", hint: "Reading the clipboard by itself. Pasting yourself always works." },
  { id: "downloads", label: "Several downloads at once", short: "Several downloads", hint: "More files after the first, without another click." },
  { id: "files", label: "Changing files on this computer", short: "Files", hint: "For editors that save straight into a file or folder you choose." },
  { id: "sensors", label: "Motion and light sensors", short: "Sensors", hint: "Mostly for tablets." },
  { id: "midi", label: "Music devices (MIDI)", short: "Music devices", hint: "Keyboards and other instruments." },
  { id: "fonts", label: "Your fonts", short: "Fonts", hint: "The fonts installed on this computer." },
  { id: "screens", label: "Your screens", short: "Screens", hint: "Placing windows on more than one screen." },
];

const plain = (site: string) => site.replace(/^https:\/\//, "").replace(/\/$/, "");

/** The browser's own settings: what sites may ask for, and the ones with an answer of their own. */
export function BrowserSection() {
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
  // With profiles each has its own.
  const profile = useWebStore((s) => s.state?.profile);
  const here = profile?.list.find((p) => p.no === profile.now)?.name;
  // Again when the window is come back to: a site may have been answered meanwhile.
  useEffect(() => {
    const look = () => void run("sites");
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [run, profile?.now]);

  return (
    <>
      <SectionTitle title="Browser" />
      <DefaultBrowser />
      <SearchEngine />
      <Profiles />
      {here ? <p className="mt-6 text-sm text-fg-muted">Everything below is for "{here}", the profile you are in.</p> : null}
      <ImportRows />
      <ShieldSettings key={`shield-${profile?.now}`} />
      <h2 className="mb-1 mt-8 text-base font-semibold text-fg">What sites may ask for</h2>
      <p className="text-sm text-fg-muted">Your own Promptly and its apps are not affected.</p>
      {error ? (
        <p role="alert" className="mb-2 text-sm text-danger-text">
          {error}
        </p>
      ) : null}
      {KINDS.map((k) => (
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
      <h2 className="mb-1 mt-8 text-base font-semibold text-fg">Sites with their own answer</h2>
      <p className="text-sm text-fg-muted">These go first, also when the rest can never ask. A site you say yes or no to is added here.</p>
      <Sites now={now} run={run} />
      <InStep />
      <HistorySettings key={profile?.now} />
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
          const what = KINDS.find((k) => k.id === s.kind)?.short ?? s.kind;
          return (
            <li key={`${s.site} ${s.kind}`} className="flex items-center gap-3 border-b border-border-subtle py-2">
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
        <Select aria-label="What to allow" value={kind} onChange={setKind} options={KINDS.map((k) => ({ value: k.id, label: k.short }))} className="w-40" />
        <Button type="submit" disabled={!site.trim()}>
          Allow
        </Button>
      </form>
    </>
  );
}
