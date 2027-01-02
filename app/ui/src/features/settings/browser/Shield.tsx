import { Trash2, X } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { COOKIES, LEVELS } from "@/features/browser/shieldStore";
import { useWebStore } from "@/features/browser/store";
import { Button, IconButton, Input, Select, Switch } from "@/components/ui";
import { getShell, shellError, type PpShieldCall, type PpShieldSettings } from "@/lib/shell";
import { isMac } from "@/lib/keys/chords";
import { openExternal } from "@/lib/openExternal";
import { Row } from "../ui";

/** Not in the ad blocker for Safari's engine, which a Mac has. */
const LINKS = "adguard-spyware-url";

/** The rest of what can be hidden, by the ad blocker's names for its lists. */
const MORE: { id: string; label: string; hint: string }[] = [
  { id: COOKIES, label: "Cookie notices", hint: "The question is hidden, and you say yes to nothing. If a page then seems stuck, turn blocking off for it with the shield in the address bar." },
  { id: "annoyances-overlays", label: "Boxes over the page", hint: "“Sign up for our newsletter”, “Get our app” and the like." },
  { id: "annoyances-notifications", label: "“Turn on notifications”", hint: "Pages that ask you to let them send you messages." },
  { id: "annoyances-social", label: "Share and like buttons", hint: "Those of the social networks, which see you on every page that has them." },
  { id: "annoyances-widgets", label: "Chat bubbles", hint: "“Can I help you?” in the corner. Shops' help chats go too." },
  { id: "annoyances-ai", label: "AI boxes in search and sites", hint: "Summaries and assistants you did not ask for." },
  { id: "annoyances-others", label: "Other clutter", hint: "Related stories, app banners, and more that is in the way." },
  { id: LINKS, label: "Tracking in links", hint: "Takes out the part of an address that tells a site where you came from." },
];

/** Lists for sites in one language. English is in the ones that are always on. */
const LANGUAGES: { name: string; ids: string[] }[] = [
  { name: "Albanian", ids: ["alb-0"] },
  { name: "Arabic", ids: ["ara-0"] },
  { name: "Bosnian, Croatian and Serbian", ids: ["hrv-0"] },
  { name: "Bulgarian", ids: ["bgr-0"] },
  { name: "Chinese", ids: ["chn-0"] },
  { name: "Czech and Slovak", ids: ["cze-0"] },
  { name: "Danish, Icelandic and Norwegian", ids: ["nor-0", "isl-0"] },
  { name: "Dutch", ids: ["nld-0"] },
  { name: "Estonian", ids: ["est-0"] },
  { name: "Finnish", ids: ["fin-0"] },
  { name: "French", ids: ["fra-0"] },
  { name: "German", ids: ["deu-0"] },
  { name: "Greek", ids: ["grc-0"] },
  { name: "Hebrew", ids: ["isr-0"] },
  { name: "Hungarian", ids: ["hun-0"] },
  { name: "Indian languages", ids: ["ind-0"] },
  { name: "Indonesian and Malay", ids: ["idn-0"] },
  { name: "Italian", ids: ["ita-0"] },
  { name: "Japanese", ids: ["jpn-1"] },
  { name: "Korean", ids: ["kor-1"] },
  { name: "Latvian", ids: ["lva-0"] },
  { name: "Lithuanian", ids: ["ltu-0"] },
  { name: "Macedonian", ids: ["mkd-0"] },
  { name: "Persian", ids: ["irn-0"] },
  { name: "Polish", ids: ["pol-0", "pol-3"] },
  { name: "Romanian", ids: ["rou-1"] },
  { name: "Russian", ids: ["rus-0", "rus-1"] },
  { name: "Slovenian", ids: ["svn-0"] },
  { name: "Spanish and Portuguese", ids: ["spa-0", "spa-1"] },
  { name: "Swedish", ids: ["swe-1"] },
  { name: "Thai", ids: ["tha-0"] },
  { name: "Turkish", ids: ["tur-0"] },
  { name: "Ukrainian", ids: ["ukr-0"] },
  { name: "Vietnamese", ids: ["vie-1"] },
];

const SOURCE = "https://github.com/uBlockOrigin/uBOL-home/releases/tag/";
const NOTE = "uBlock Origin Lite, by Raymond Hill and contributors";

type Run = (call: PpShieldCall) => Promise<boolean>;

/** Asks the shell, and keeps what it says. */
function useShield() {
  const [now, setNow] = useState<PpShieldSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = useCallback<Run>(async (call) => {
    setBusy(true);
    try {
      const said = (await getShell()?.web?.("shield", { call })) as PpShieldSettings | undefined;
      if (said?.lists) setNow(said);
      setError("");
      return true;
    } catch (e) {
      setError(shellError(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  // Again when it is ready, or was changed with the shield in the address bar.
  const front = useWebStore((s) => s.state?.shield);
  useEffect(() => void run({ do: "settings" }), [run, front?.stage, front?.level]);
  return { now, busy, error, run };
}

/** Ads and trackers: on or off, what else is hidden, and the sites that differ. */
export function ShieldSettings() {
  const { now, busy, error, run } = useShield();
  if (!now) return null;
  const has = (id: string) => now.lists.includes(id);
  const off = busy || !now.on;
  return (
    <section aria-label="Ads and trackers">
      {error ? (
        <p role="alert" className="mb-1 text-sm text-danger-text">
          {error}
        </p>
      ) : null}
      <Row htmlFor="shield-all" label="Block ads and trackers" hint="Pages come in faster, and fewer companies see what you read. Machines on your home network are left alone.">
        <Switch id="shield-all" checked={now.on} disabled={busy} onChange={(on) => void run({ do: "all", on })} />
      </Row>
      <Heading title="Stop these too">They are not ads, so they are left alone until you say so.</Heading>
      {MORE.filter((m) => m.id !== LINKS || !isMac).map((m) => (
        <Row key={m.id} htmlFor={`shield-${m.id}`} label={m.label} hint={m.hint}>
          <Switch id={`shield-${m.id}`} checked={has(m.id)} disabled={off} onChange={(on) => void run({ do: "list", ids: [m.id], on })} />
        </Row>
      ))}
      <Languages has={has} off={off} run={run} />
      <Sites now={now} busy={busy} run={run} />
      <p className="mt-4 text-xs text-fg-subtle">Blocking is done by {NOTE}. Its lists come with each version of this app.</p>
    </section>
  );
}

function Heading({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <h3 className="mt-6 text-sm font-medium text-fg">{title}</h3>
      <p className="text-xs text-fg-subtle">{children}</p>
    </>
  );
}

function Languages({ has, off, run }: { has: (id: string) => boolean; off: boolean; run: Run }) {
  const on = (l: { ids: string[] }) => l.ids.some(has);
  const chosen = LANGUAGES.filter(on);
  return (
    <>
      <Heading title="Sites in other languages">English is always looked after, and so is the language of your computer. Add the others you read: each one more costs a little memory.</Heading>
      <div className="flex flex-wrap items-center gap-2 border-b border-border-subtle py-3">
        {chosen.map((l) => (
          <span key={l.name} className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-subtle pl-2.5 pr-1 text-sm text-fg">
            {l.name}
            <button type="button" className="focus-ring grid size-5 place-items-center rounded text-fg-subtle hover:bg-hover hover:text-fg disabled:opacity-50" aria-label={`Remove ${l.name}`} disabled={off} onClick={() => void run({ do: "list", ids: l.ids, on: false })}>
              <X className="size-3.5" />
            </button>
          </span>
        ))}
        <Select
          aria-label="Add a language"
          placeholder="Add a language"
          value=""
          disabled={off}
          onChange={(name) => {
            const l = LANGUAGES.find((x) => x.name === name);
            if (l) void run({ do: "list", ids: l.ids, on: true });
          }}
          options={LANGUAGES.filter((l) => !on(l)).map((l) => ({ value: l.name, label: l.name }))}
          className="w-44"
        />
      </div>
    </>
  );
}

function Sites({ now, busy, run }: { now: PpShieldSettings; busy: boolean; run: Run }) {
  const [site, setSite] = useState("");
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await run({ do: "site", site, level: 0 })) setSite("");
  };
  const own = Object.entries(now.sites);
  const none = !own.length && !now.home.length;
  return (
    <>
      <Heading title="Sites where it is different">A site you change with the shield in the address bar is added here.</Heading>
      <ul aria-label="Sites where it is different">
        {own.map(([name, level]) => (
          <Site key={name} name={name} remove={() => void run({ do: "site", site: name, level: 2 })}>
            <Select
              aria-label={`Blocking on ${name}`}
              value={String(level)}
              disabled={busy}
              onChange={(v) => void run({ do: "site", site: name, level: Number(v) })}
              options={[{ value: "0", label: "Off" }, ...LEVELS.filter((l) => l.level !== 2).map((l) => ({ value: String(l.level), label: l.label }))]}
              className="w-24"
            />
          </Site>
        ))}
        {now.home.map((name) => (
          <Site key={name} name={name} remove={() => void run({ do: "site", site: name, level: 0 })}>
            <span className="text-sm text-fg-muted">On, on your home network</span>
          </Site>
        ))}
      </ul>
      {none ? <p className="border-b border-border-subtle py-3 text-sm text-fg-subtle">None yet.</p> : null}
      <form onSubmit={(e) => void add(e)} className="mt-3 flex items-center gap-2">
        <Input aria-label="Site to turn blocking off for" placeholder="example.com" value={site} onChange={(e) => setSite(e.target.value)} className="min-w-0 flex-1" />
        <Button type="submit" disabled={busy || !site.trim()}>
          Turn off here
        </Button>
      </form>
      {now.windows.length ? (
        <>
          <Heading title="Sites that may open windows by themselves">All others need you to click something first.</Heading>
          <ul aria-label="Sites that may open windows by themselves">
            {now.windows.map((name) => (
              <Site key={name} name={name} remove={() => void run({ do: "windows", site: name, on: false })} />
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

function Site({ name, remove, children }: { name: string; remove: () => void; children?: ReactNode }) {
  return (
    <li className="flex items-center gap-3 border-b border-border-subtle py-2">
      <span className="min-w-0 flex-1 truncate text-sm text-fg" title={name}>
        {name}
      </span>
      {children}
      <IconButton label={`Remove ${name}`} icon={<Trash2 />} onClick={remove} />
    </li>
  );
}

/** In About: what is in the app that others made, under a licence of its own. */
export function AdBlockerRow() {
  const [version, setVersion] = useState("");
  useEffect(() => {
    const ask = getShell()?.web?.("shield", { call: { do: "settings" } });
    ask?.then((s) => setVersion((s as PpShieldSettings | undefined)?.version ?? "")).catch(() => {});
  }, []);
  if (!version) return null;
  return (
    <Row label="Ad blocker" hint={`${NOTE}. A program of its own that comes with this app unchanged, under the GNU General Public License, version 3.`}>
      <span className="flex items-center gap-3">
        <span className="text-sm text-fg-muted">{version}</span>
        <Button size="sm" onClick={() => openExternal(SOURCE + version)}>
          Licence and source
        </Button>
      </span>
    </Row>
  );
}
