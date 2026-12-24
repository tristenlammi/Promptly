import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Download, Globe, KeyRound, SquareTerminal } from "lucide-react";

import { desktopInfo } from "@/lib/desktop";

/** `/downloads/PromptlyProjects.json`, put there by `app/scripts/release.ps1`. The app reads it
 *  too, to update itself from this server. (Named so before the app was one with Promptly.) */
interface Offer {
  version: string;
  size_bytes: number;
}
export type WindowsApp = { inside: true; version: string } | ({ inside: false } & Offer);

async function look(): Promise<WindowsApp | null> {
  const app = await desktopInfo();
  if (app) return { inside: true, version: app.version };
  const r = await fetch("/downloads/PromptlyProjects.json", { cache: "no-store" });
  // A server without it answers with a page of its own.
  if (!r.ok) return null;
  const offer = (await r.json().catch(() => null)) as Offer | null;
  return offer?.version ? { inside: false, version: offer.version, size_bytes: offer.size_bytes } : null;
}

/** The installer reads the address of this server from its own file name (`installer-hooks.nsh`),
 *  so the app opens here without asking. A colon can't be in one: a port is written after `_`. */
export function setupName(at: { protocol: string; host: string }): string {
  const plain = at.protocol === "https:" && /^[a-z0-9.-]+(:\d+)?$/i.test(at.host);
  return plain ? `Promptly-Setup (${at.host.replace(":", "_")}).exe` : "Promptly-Setup.exe";
}

export function isWindows(): boolean {
  return /windows/i.test(navigator.userAgent);
}

/** Promptly for Windows: null when this server has no installer or this isn't Windows, undefined
 *  while that isn't known yet. */
export function useWindowsApp(): WindowsApp | null | undefined {
  const windows = isWindows();
  const q = useQuery({ queryKey: ["windows-app"], queryFn: look, enabled: windows, retry: false, staleTime: 60_000 });
  return windows && !q.isError ? q.data : null;
}

/** The one thing the Install apps page offers on Windows: Promptly, with the browser and Projects in it. */
export function WindowsAppCard({ app }: { app: WindowsApp }) {
  return (
    <section aria-labelledby="install-windows-title" data-testid="install-windows" className="flex flex-col gap-4 rounded-2xl border border-[var(--accent)]/40 bg-[var(--surface)] p-4">
      <div className="flex items-center gap-3">
        <img src="/pwa-192.png" alt="" className="h-14 w-14 shrink-0 rounded-2xl shadow-[var(--shadow-sm)]" />
        <div className="min-w-0 flex-1">
          <h2 id="install-windows-title" className="text-base font-semibold text-[var(--text)]">
            Promptly for Windows
          </h2>
          <p className="text-xs text-[var(--text-muted)]">Everything here in its own window, with a web browser beside it. Version {app.version}.</p>
        </div>
      </div>
      {app.inside ? (
        <p className="flex items-center gap-2 text-sm text-[var(--text)]">
          <CheckCircle2 className="h-4 w-4 text-[var(--success)]" aria-hidden /> You&apos;re using it right now. New versions install themselves.
        </p>
      ) : (
        <>
          <a
            href="/downloads/PromptlyProjects-Setup.exe"
            download={setupName(window.location)}
            className="inline-flex h-9 items-center gap-1.5 self-start rounded-xl bg-[var(--accent-strong)] px-3.5 text-sm font-semibold text-white"
          >
            <Download className="h-4 w-4" aria-hidden /> Download ({(app.size_bytes / 1048576).toFixed(1)} MB)
          </a>
          <ol className="flex flex-col gap-1.5 text-sm text-[var(--text)]">
            <li>
              1. Open the download. It isn&apos;t code-signed yet, so Windows may say <b>Windows protected your PC</b>: choose <b>More info</b>, then{" "}
              <b>Run anyway</b>. It installs for you alone, without administrator rights.
            </li>
            <li>
              2. It opens this Promptly by itself: sign in, and you&apos;re done. If you renamed the download it asks for the address, which is{" "}
              <code className="font-mono text-xs">{typeof location === "undefined" ? "" : location.origin}</code>
            </li>
          </ol>
        </>
      )}
      <ul className="flex flex-col gap-2 border-t border-[var(--border)] pt-3 text-sm text-[var(--text)]">
        <Part icon={<Globe />}>A browser with tab groups, pages side by side, and an AI chat that can read the page and save from it.</Part>
        <Part icon={<KeyRound />}>Your passwords and passkeys, built into the browser.</Part>
        <Part icon={<SquareTerminal />}>Projects for AI coding agents such as Claude Code. It&apos;s off until you turn it on in the app&apos;s settings.</Part>
      </ul>
    </section>
  );
}

function Part({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className="flex gap-2.5 [&>svg]:mt-0.5 [&>svg]:h-4 [&>svg]:w-4 [&>svg]:shrink-0 [&>svg]:text-[var(--accent-text)]">
      {icon}
      <span>{children}</span>
    </li>
  );
}
