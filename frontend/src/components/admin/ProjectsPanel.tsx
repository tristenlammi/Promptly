import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderGit2, Globe } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

import { projectsAdminApi, type ProjectsAdminSettings } from "@/api/projects";
import { Button } from "@/components/shared/Button";
import { isLocal, ownOrigin, previewApi, reaches } from "@/projects/preview";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { SettingsCard } from "./SettingsCard";

/**
 * Admin → Projects: the switch, and where live previews are shown.
 *
 * Turning it on, and the preview address, are all an admin does here.
 * Projects themselves, the computers they are on, what was said in them and
 * what each one cost are their owner's alone: nothing on any admin page shows
 * them.
 */

const KEY = ["projects", "admin", "settings"];

/** What "Test it" found, in plain words. */
export type Tested = { ok: boolean; words: string } | null;

/** The wildcard as typed, tidied the way the server will (or null when it can't be one). */
export function tidyDomain(typed: string): string | null {
  const value = typed.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "").replace(/\.$/, "");
  return /^\*\.([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?(:\d{1,5})?$/.test(value) ? value : null;
}

/**
 * Whether a preview domain looks like it is under the same domain as the
 * address Promptly is open at (the last two parts of the name are the same).
 * A guess that errs towards saying so: it decides nothing, it only adds a note.
 */
export function sharesDomain(host: string, domain: string | null): boolean {
  const tail = (name: string) => name.toLowerCase().split(":")[0].split(".").filter(Boolean).slice(-2).join(".");
  if (!domain || !host.includes(".") || /^[\d.]+$/.test(host)) return false;
  return tail(host) === tail(domain.replace(/^\*\./, ""));
}

export function PreviewAddressCard({
  settings,
  typed,
  busy,
  tested,
  local,
  host = "",
  onTyped,
  onSave,
  onTest,
}: {
  /** The name Promptly is open at, for the note about sharing a domain with it. */
  host?: string;
  settings: ProjectsAdminSettings | undefined;
  typed: string;
  busy: boolean;
  tested: Tested;
  /** Promptly is open on this computer (localhost): previews already have an address here. */
  local: boolean;
  onTyped: (text: string) => void;
  onSave: (e: FormEvent) => void;
  onTest: () => void;
}) {
  const example = tidyDomain(typed)?.slice(2) ?? "preview.example.org";
  return (
    <SettingsCard title="Preview address" icon={<Globe className="h-4 w-4" />}>
      <div className="flex flex-col gap-3 text-sm" data-testid="preview-address-card">
        <p className="text-[var(--text-muted)]">
          A project's live preview shows somebody's app inside Promptly. With an address of its own for each preview, the app can keep sign-ins, saved
          data and cookies, like it would by itself. Without one a preview is boxed: the app is shown, but it can't save sign-ins or data.
        </p>
        <p className="text-[var(--text-muted)]">
          {local
            ? "You are using Promptly on this computer (localhost), where previews get an address of their own with nothing to set. The setting below is for when Promptly is reached at a real address."
            : "Opened on the computer Promptly runs on (http://localhost), previews get an address of their own with nothing to set. Reached at a real address, like now, it needs the setting below."}
        </p>
        <form onSubmit={onSave} className="flex flex-wrap items-center gap-2">
          <input
            aria-label="Preview address"
            placeholder="*.preview.example.org"
            value={typed}
            onChange={(e) => onTyped(e.target.value)}
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
            inputMode="url"
            data-testid="preview-domain"
            className="h-9 min-w-0 flex-1 basis-56 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 font-mono text-[16px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none md:text-xs"
          />
          <Button type="button" size="sm" variant="secondary" disabled={busy || !tidyDomain(typed)} onClick={onTest} data-testid="preview-domain-test">
            Test it
          </Button>
          <Button type="submit" size="sm" disabled={busy || !settings || (typed.trim() !== "" && !tidyDomain(typed)) || typed.trim().toLowerCase() === (settings.preview_domain ?? "")} data-testid="preview-domain-save">
            Save
          </Button>
        </form>
        {tested && (
          <p role="status" data-testid="preview-domain-tested" data-ok={tested.ok} className={tested.ok ? "text-[var(--text)]" : "text-red-600 dark:text-red-400"}>
            {tested.words}
          </p>
        )}
        {settings?.preview_problem && (
          <p role="alert" className="text-red-600 dark:text-red-400">
            {settings.preview_problem}
          </p>
        )}
        <p className="text-[var(--text-muted)]">
          {settings?.preview_domain
            ? `Set: each preview is shown at its own name under ${settings.preview_domain.slice(2)}. Clear the box and save to go back to boxed previews.`
            : "Not set: away from localhost, previews are boxed."}
        </p>
        {sharesDomain(host, tidyDomain(typed) ?? settings?.preview_domain ?? null) && (
          <p className="text-[var(--text-muted)]" data-testid="preview-domain-shared">
            This is under the same domain as Promptly itself. That works, and inside Promptly's page an app's cookies work best this way. The cost: a
            script in a previewed app could set cookies for the whole domain, which could sign you out of Promptly or confuse other sites on it. Preview
            only code you trust, or use a domain kept for previews.
          </p>
        )}
        <details className="text-[var(--text-muted)]">
          <summary className="cursor-pointer select-none text-[var(--text)]">What to set up first</summary>
          <ol className="mt-2 list-decimal space-y-1.5 pl-5">
            <li>
              One wildcard DNS record that goes to the same place as Promptly: <code>*.{example}</code>.
            </li>
            <li>
              One wildcard certificate for <code>*.{example}</code>. A wildcard covers one level only (<code>*.example.org</code> does not cover{" "}
              <code>a.preview.example.org</code>).
            </li>
            <li>
              Whatever serves https for Promptly has to answer for those names too and pass them on to Promptly unchanged. With a tunnel or proxy in
              front that is one more hostname, <code>*.{example}</code>, pointing at the same Promptly. If Promptly's own nginx holds the certificate,
              copy <code>nginx/preview-server.conf.example</code> to <code>nginx/local/preview.conf</code>, put your names in, and restart nginx.
            </li>
            <li>Type the wildcard above, press Test it, then Save.</li>
          </ol>
          <p className="mt-2">Phones on your home network reach Promptly by a number, not a name, so they show the boxed preview unless this is set.</p>
        </details>
      </div>
    </SettingsCard>
  );
}

export function ProjectsPanel() {
  const qc = useQueryClient();
  const { data: settings } = useQuery({ queryKey: KEY, queryFn: projectsAdminApi.settings });
  const done = (row: ProjectsAdminSettings) => {
    qc.setQueryData(KEY, row);
    void qc.invalidateQueries({ queryKey: ["projects", "available"] });
    void qc.invalidateQueries({ queryKey: ["projects", "preview-address"] });
  };
  const toggle = useMutation({
    mutationFn: projectsAdminApi.setEnabled,
    onSuccess: done,
    onError: (e) => toast.error(apiErrorMessage(e, "That didn't work. Try again.")),
  });
  const [typed, setTyped] = useState("");
  const [tested, setTested] = useState<Tested>(null);
  const [testing, setTesting] = useState(false);
  const saved = settings?.preview_domain ?? "";
  useEffect(() => setTyped(saved), [saved]);
  const save = useMutation({
    mutationFn: projectsAdminApi.setPreviewDomain,
    onSuccess: (row) => {
      done(row);
      toast.success(row.preview_domain ? "Preview address saved." : "Preview address cleared.");
    },
    onError: (e) => toast.error(apiErrorMessage(e, "That didn't work. Try again.")),
  });
  const test = async () => {
    const domain = tidyDomain(typed);
    if (!domain) return;
    setTesting(true);
    setTested(null);
    try {
      // A name nobody has under it, asked from this browser, over https: it has to come back to this Promptly.
      const { probe } = await previewApi.address();
      const origin = ownOrigin(probe.label, { protocol: "https:", hostname: "", port: "" }, domain);
      const ok = origin !== null && (await reaches(origin, probe, 10_000, true));
      setTested(
        ok
          ? { ok: true, words: `It works: a name under ${domain.slice(2)} reaches this Promptly over https.${window.location.protocol === "https:" ? "" : " Previews use it when Promptly itself is opened at its https address."}` }
          : { ok: false, words: `A name under ${domain.slice(2)} did not reach this Promptly over https. Check the wildcard DNS record, that the certificate covers *.${domain.slice(2).split(":")[0]}, and that those names are passed on to Promptly.` }
      );
    } catch (e) {
      setTested({ ok: false, words: apiErrorMessage(e, "It couldn't be tested just now. Try again.") });
    } finally {
      setTesting(false);
    }
  };
  return (
    <div className="flex flex-col gap-5">
      <SettingsCard title="Projects" icon={<FolderGit2 className="h-4 w-4" />}>
        <label className="flex items-start justify-between gap-4">
          <span className="text-sm">
            <span className="font-medium text-[var(--text)]">Turn on Projects</span>
            <span className="mt-0.5 block text-[var(--text-muted)]">
              A project is one folder on a person's own computer that Promptly's AI can work in, through Promptly Desktop on that computer. For admin
              accounts only for now: nobody else sees it, even when this is on.
            </span>
            <span className="mt-2 block text-[var(--text-muted)]">
              Each project is its owner's alone. Other admins can't see anyone's projects, folders, computers or what a project cost, here or anywhere
              else. Turning this off disconnects every computer at once; nothing is deleted.
            </span>
            <span className="mt-2 block text-xs text-[var(--text-muted)]">
              Early days: a computer can be connected and a project made, but the part of Promptly Desktop that connects isn't released yet, and the AI
              doesn't work in a project yet.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-label="Turn on Projects"
            className="mt-1 h-5 w-5 accent-[var(--accent)]"
            checked={settings?.enabled ?? false}
            disabled={!settings || toggle.isPending}
            onChange={(e) => toggle.mutate(e.target.checked)}
          />
        </label>
      </SettingsCard>
      <PreviewAddressCard
        settings={settings}
        typed={typed}
        busy={save.isPending || testing}
        tested={tested}
        local={isLocal(window.location)}
        host={window.location.hostname}
        onTyped={(text) => {
          setTyped(text);
          setTested(null);
        }}
        onSave={(e) => {
          e.preventDefault();
          save.mutate(tidyDomain(typed) ?? "");
        }}
        onTest={() => void test()}
      />
    </div>
  );
}
