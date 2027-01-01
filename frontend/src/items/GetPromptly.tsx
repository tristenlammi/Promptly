import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, Download, Globe, Laptop, Loader2, Monitor, Smartphone, TabletSmartphone } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";

import { IosHomeScreenSteps } from "@/components/layout/WelcomeDialog";
import { desktopInfo } from "@/lib/desktop";

/** What a version file in /downloads says. */
export interface Offer {
  version: string;
  size_bytes: number;
}

/** A version file in /downloads, or null if this server doesn't have that download. */
export function useDownloadInfo<T = Offer>(file: string): T | null {
  const q = useQuery({
    queryKey: ["download-info", file],
    queryFn: async () => {
      const r = await fetch(`/downloads/${file}`, { cache: "no-store" });
      // A server without it may answer with a page of its own.
      return r.ok ? ((await r.json().catch(() => null)) as T | null) : null;
    },
    retry: false,
    staleTime: 60_000,
  });
  return q.data ?? null;
}

/** `PromptlyProjects.json` is put there by `app/scripts/release.ps1`. The app reads it too, to
 *  update itself from this server. (Named so before the app was one with Promptly.) */
export const WINDOWS = "PromptlyProjects.json";
/** Put there by `app/scripts/publish-mac.mjs`. */
export const MAC = "PromptlyMac.json";

/** The installer reads the address of this server from its own file name (`installer-hooks.nsh`),
 *  so the app opens here without asking. A colon can't be in one: a port is written after `_`. */
export function setupName(at: { protocol: string; host: string }): string {
  const plain = at.protocol === "https:" && /^[a-z0-9.-]+(:\d+)?$/i.test(at.host);
  return plain ? `Promptly-Setup (${at.host.replace(":", "_")}).exe` : "Promptly-Setup.exe";
}

export function megabytes(bytes: number): string {
  const n = bytes / 1048576;
  return `${n < 100 ? n.toFixed(1) : Math.round(n)} MB`;
}

const Address = () => <code className="break-all font-mono text-xs">{window.location.origin}</code>;

/** Every way to have Promptly, the same list on every device: someone at a computer sees that
 *  there is one for their phone too. `install` is the browser's own way, null where there is none. */
export function GetPromptly({ kinds, install, busy, standalone }: { kinds: string[]; install: (() => void) | null; busy: boolean; standalone: boolean }) {
  const windows = useDownloadInfo(WINDOWS);
  const mac = useDownloadInfo(MAC);
  const android = useDownloadInfo("Promptly.json");
  const inside = useQuery({ queryKey: ["desktop-info"], queryFn: desktopInfo, staleTime: Infinity }).data ?? null;
  const onMac = inside?.os === "macos";

  // The phone pre-ticks these in its app picker: the built-in apps plus every app you've added here.
  const apps = ["photos", "rooms", "calendar", "mail", "maps", ...kinds].join(",");
  const setup = `promptlyapp://setup?server=${encodeURIComponent(window.location.origin)}&apps=${encodeURIComponent(apps)}`;

  return (
    <ul aria-label="Get Promptly" className="divide-y divide-[var(--line)] overflow-hidden ui-card">
      {windows && (
        <System
          id="windows"
          icon={<Monitor />}
          name="Windows"
          about="Everything here in its own window, with a web browser beside it, your passwords in that browser, and Projects for AI coding agents."
          offer={windows}
          href="/downloads/PromptlyProjects-Setup.exe"
          file={setupName(window.location)}
          note={inside && !onMac ? "You're using it right now. New versions install themselves." : undefined}
        >
          <li>
            Open the download. It isn&apos;t code-signed yet, so Windows may say <b>Windows protected your PC</b>: choose <b>More info</b>, then{" "}
            <b>Run anyway</b>. It installs for you alone, without administrator rights.
          </li>
          <li>
            It opens this Promptly by itself: sign in, and you&apos;re done. If you renamed the download it asks for the address, which is <Address />
          </li>
        </System>
      )}
      {mac && (
        <System
          id="mac"
          icon={<Laptop />}
          name="Mac"
          about="Everything here in its own window, and Projects for AI coding agents. For Macs with an Apple chip (M1 or newer) and macOS 14 or newer."
          offer={mac}
          href="/downloads/Promptly.dmg"
          file="Promptly.dmg"
          note={onMac ? "You're using it right now." : undefined}
        >
          <li>
            Open the download and drag <b>Promptly</b> onto <b>Applications</b>.
          </li>
          <li>
            Open Promptly from Applications. Apple hasn&apos;t checked this app, so the Mac refuses the first time: choose <b>Done</b>, not Move to Bin.
          </li>
          <li>
            Open <b>System Settings</b>, <b>Privacy &amp; Security</b>, scroll down to where it mentions Promptly, and choose <b>Open Anyway</b>. That&apos;s only
            needed once for each version.
          </li>
          <li>
            When it asks for the address, enter <Address /> and sign in.
          </li>
          <li>It doesn&apos;t update itself yet. For a new version, download it here again and replace the old one.</li>
        </System>
      )}
      {android && (
        <System
          id="android"
          icon={<Smartphone />}
          name="Android"
          about="Promptly on your phone, plus the apps you choose as their own icons (P Rooms, P Workout), with notifications and photo backup."
          offer={android}
          href="/downloads/Promptly.apk"
        >
          <li>Open this page on the phone and download the app there. It comes from Promptly&apos;s page on GitHub.</li>
          <li>Open the download to install it. If your phone asks, allow installs from your browser.</li>
          <li>
            Back on this page, on the phone, tap{" "}
            <a href={setup} className="font-medium underline decoration-[var(--border-strong)] underline-offset-2">
              Set up the app
            </a>
            . That connects it to this Promptly.
          </li>
        </System>
      )}
      <System id="iphone" icon={<TabletSmartphone />} name="iPhone and iPad" about="Full screen from your Home Screen, with notifications. There's nothing to download: you add it from Safari." steps={null}>
        <IosHomeScreenSteps />
        <p className="text-sm text-[var(--text)]">
          The address to open in Safari is <Address />
        </p>
      </System>
      <System
        id="browser"
        icon={<Globe />}
        name="Any other computer"
        about="Linux, a Chromebook, or if you'd rather not download anything: Chrome or Edge can install Promptly in its own window."
        note={standalone ? "You're using it as an app right now." : undefined}
        action={
          install && (
            <button type="button" onClick={install} disabled={busy} className="ui-btn" data-variant="secondary" aria-label="Install Promptly">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />} Install
            </button>
          )
        }
      >
        <li>
          Open this page in Chrome or Edge on that computer and choose <b>Install</b>.
        </li>
        <li>If nothing appears, look for the install icon at the right of the address bar, or in the browser&apos;s menu.</li>
      </System>
    </ul>
  );
}

interface SystemProps {
  /** `/apps/install#mac` opens this one. */
  id: string;
  icon: ReactNode;
  name: string;
  about: string;
  offer?: Offer;
  href?: string;
  /** What the download is called once it's saved. */
  file?: string;
  note?: string;
  action?: ReactNode;
  /** null: the children aren't numbered steps. */
  steps?: null;
  children: ReactNode;
}

function System({ id, icon, name, about, offer, href, file, note, action, steps, children }: SystemProps) {
  const row = useRef<HTMLLIElement>(null);
  // `key` too: the same link again, after its steps were folded away.
  const { hash, key } = useLocation();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (hash !== `#${id}`) return;
    setOpen(true);
    row.current?.scrollIntoView?.({ block: "start" });
  }, [id, hash, key]);
  return (
    <li ref={row} id={id} data-testid={`install-${id}`} className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[var(--hover)] text-[var(--text)] [&>svg]:h-5 [&>svg]:w-5" aria-hidden>
          {icon}
        </span>
        <div className="min-w-0 flex-1 basis-52">
          <h2 className="text-base font-semibold text-[var(--text)]">{name}</h2>
          <p className="text-sm text-[var(--text-muted)]">{about}</p>
          {offer && (
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Version {offer.version}, {megabytes(offer.size_bytes)}
            </p>
          )}
          {note && (
            <p className="mt-1 flex items-center gap-1.5 text-sm text-[var(--text)]">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--success)]" aria-hidden /> {note}
            </p>
          )}
        </div>
        {href && (
          // What comes next is on the page by the time the download is there.
          <a href={href} download={file ?? true} onClick={() => setOpen(true)} className="ui-btn ml-[3.75rem] sm:ml-0" data-variant="secondary" aria-label={`Download for ${name}`}>
            <Download className="h-4 w-4" aria-hidden /> Download
          </a>
        )}
        {action && <div className="ml-[3.75rem] sm:ml-0">{action}</div>}
      </div>
      <div className="ml-[3.75rem] flex flex-col gap-2">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} aria-label={`How to install on ${name}`} className="flex items-center gap-1 self-start text-sm font-medium text-[var(--text)]">
          How to install <ChevronDown className={`h-4 w-4 text-[var(--text-muted)] transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
        </button>
        {open && (steps === null ? children : <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm text-[var(--text)]">{children}</ol>)}
      </div>
    </li>
  );
}
