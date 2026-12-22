import { useQuery } from "@tanstack/react-query";
import { Download, Monitor } from "lucide-react";

import { desktopInfo } from "@/lib/desktop";

/** `/downloads/PromptlyProjects.json`, put there by `app/scripts/release.ps1`. The app reads it
 *  too, to update itself from this server. */
interface Info {
  version: string;
  size_bytes: number;
}

/** Null when this server has no installer, and inside Promptly Projects itself. */
async function offered(): Promise<Info | null> {
  if ((await desktopInfo())?.projects) return null;
  const r = await fetch("/downloads/PromptlyProjects.json", { cache: "no-store" });
  return r.ok ? ((await r.json()) as Info) : null;
}

/** Promptly Projects for Windows, on the Install apps page: a program of its own that this
 *  server only hands out. */
export function ProjectsDownloadCard() {
  const { data: info } = useQuery({ queryKey: ["download-info", "PromptlyProjects.json"], queryFn: offered, retry: false, staleTime: 60_000 });
  if (!info) return null;
  return (
    <section aria-labelledby="install-projects-title" data-testid="install-projects" className="flex flex-col gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-center gap-3">
        <img src="/item-icons/projects-192.png" alt="" className="h-12 w-12 shrink-0 rounded-2xl" />
        <div className="min-w-0 flex-1">
          <h2 id="install-projects-title" className="flex items-center gap-1.5 text-base font-semibold text-[var(--text)]">
            <Monitor className="h-4 w-4 text-[var(--accent-text)]" aria-hidden /> Promptly Projects for Windows
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            Build software with the AI coding agents on your computer, such as Claude Code. Connected to this Promptly, it can
            share their models with your chats here and open your projects on your phone. Version {info.version}.
          </p>
        </div>
      </div>
      <a
        href="/downloads/PromptlyProjects-Setup.exe"
        download
        className="inline-flex h-9 items-center gap-1.5 self-start rounded-xl bg-[var(--accent-strong)] px-3.5 text-sm font-semibold text-white"
      >
        <Download className="h-4 w-4" aria-hidden /> Install Promptly Projects ({(info.size_bytes / 1048576).toFixed(1)} MB)
      </a>
      <ol className="flex flex-col gap-1.5 text-sm text-[var(--text)]">
        <li>
          1. Open the download. It isn&apos;t code-signed yet, so Windows may say <b>Windows protected your PC</b>: choose{" "}
          <b>More info</b>, then <b>Run anyway</b>. It installs for you alone, without administrator rights.
        </li>
        <li>
          2. In the app, switch to <b>Promptly</b> at the top and enter{" "}
          <code className="font-mono text-xs">{typeof location === "undefined" ? "" : location.origin}</code>. New versions then come from here.
        </li>
      </ol>
    </section>
  );
}
