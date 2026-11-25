import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderGit2 } from "lucide-react";

import { projectsAdminApi } from "@/api/projects";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { SettingsCard } from "./SettingsCard";

/**
 * Admin → Projects: the one switch.
 *
 * Turning it on is all an admin does here. Projects themselves, the
 * computers they are on, what was said in them and what each one cost are
 * their owner's alone: nothing on any admin page shows them.
 */

const KEY = ["projects", "admin", "settings"];

export function ProjectsPanel() {
  const qc = useQueryClient();
  const { data: settings } = useQuery({ queryKey: KEY, queryFn: projectsAdminApi.settings });
  const toggle = useMutation({
    mutationFn: projectsAdminApi.setEnabled,
    onSuccess: (row) => {
      qc.setQueryData(KEY, row);
      void qc.invalidateQueries({ queryKey: ["projects", "available"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "That didn't work. Try again.")),
  });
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
    </div>
  );
}
