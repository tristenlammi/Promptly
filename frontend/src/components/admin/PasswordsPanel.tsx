import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Lock } from "lucide-react";
import { useState } from "react";

import { apiClient } from "@/api/client";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { PasswordsBreachSettings } from "./PasswordsBreachSettings";
import { ResetPasswordModal } from "./ResetPasswordModal";
import { SettingsCard } from "./SettingsCard";

type Policy = {
  enabled: boolean;
  preview_badge: boolean;
  min_kdf_m: number;
  min_kdf_t: number;
  max_attachment_mb: number;
  breach_check: boolean;
};

type JoinLock = { user_id: string; username: string; locked_at: string; yourself: boolean };

const KEY = ["passwords", "policy"];

/**
 * People whose vault takes no new device by password: ten wrong vault passwords were typed
 * by someone signed in to their account. So that account's own password is what has to go.
 */
export function JoinLocks() {
  const [who, setWho] = useState<JoinLock | null>(null);
  const { data, refetch } = useQuery({
    queryKey: ["passwords", "join-locks"],
    queryFn: async () => (await apiClient.get<JoinLock[]>("/passwords/admin/join-locks")).data,
    refetchInterval: 60_000,
  });
  if (!data?.length) return null;
  return (
    <section data-testid="join-locks" className="flex flex-col gap-2 rounded-xl border border-[color-mix(in_srgb,var(--danger)_40%,transparent)] p-3">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text)]">
        <Lock className="h-4 w-4" aria-hidden /> Locked: adding devices with the vault password
      </h3>
      <p className="text-xs text-[var(--text-muted)]">
        Someone signed in as these people typed ten wrong vault passwords on a new device. Ask them first whether it was them. Their other devices still work.
      </p>
      <ul className="flex flex-col gap-2">
        {data.map((l) => (
          <li key={l.user_id} className="flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--text)]">
            <span>
              {l.username} <span className="text-xs text-[var(--text-muted)]">since {new Date(l.locked_at).toLocaleString()}</span>
            </span>
            {l.yourself ? (
              <span className="text-xs text-[var(--text-muted)]">Yours: lift it in Passwords, Settings, on a device you already use, or ask another admin.</span>
            ) : (
              <button type="button" className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-sm font-medium" onClick={() => setWho(l)}>
                New password and unlock
              </button>
            )}
          </li>
        ))}
      </ul>
      <ResetPasswordModal
        open={!!who}
        username={who?.username ?? ""}
        canEmail={false}
        note="Whoever typed those passwords knew this account's Promptly password, so it's replaced. They're signed out everywhere, sign in with this one, and choose their own right away. Their vault password stays the same."
        onSendLink={async () => undefined}
        onConfirm={async (password) => {
          await apiClient.post(`/passwords/admin/join-locks/${who!.user_id}/lift`, { password });
          toast.success(`${who!.username} can add devices again`);
          await refetch();
        }}
        onClose={() => setWho(null)}
      />
    </section>
  );
}

/**
 * Policy for Passwords, and nothing else. Vaults are end-to-end encrypted, so nobody
 * here can read one or get someone back into theirs. They can only be destroyed.
 */
export function PasswordsPanel() {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: KEY,
    queryFn: async () => (await apiClient.get<Policy>("/passwords/admin/policy")).data,
  });
  const patch = useMutation({
    mutationFn: async (body: Partial<Policy>) => (await apiClient.patch<Policy>("/passwords/admin/policy", body)).data,
    onSuccess: (row) => qc.setQueryData(KEY, row),
    onError: (e) => toast.error(apiErrorMessage(e)),
  });
  if (!data) return null;

  const box = (key: "enabled" | "preview_badge" | "breach_check", label: string, hint: string) => (
    <label className="flex items-start gap-2 text-sm text-[var(--text)]">
      <input type="checkbox" className="mt-0.5" checked={data[key]} onChange={(e) => patch.mutate({ [key]: e.target.checked })} />
      <span>
        {label}
        <span className="block text-xs text-[var(--text-muted)]">{hint}</span>
      </span>
    </label>
  );

  return (
    <SettingsCard title="Passwords" icon={<KeyRound className="h-4 w-4" />}>
      <div className="flex flex-col gap-3">
        <p className="text-xs text-[var(--text-muted)]">
          You can't read anyone's vault from here, and you can't get anyone back into theirs if they lose both their master password and their recovery kit.
        </p>
        <JoinLocks />
        {box("enabled", "Passwords is on", "Off hides it and refuses all vault requests. Nothing is deleted.")}
        {box(
          "preview_badge",
          "Show the Preview warning",
          "This build has had automated tests and AI-assisted review, not an independent security audit. Turn this off only once you've decided you're happy with that.",
        )}
        {box("breach_check", "Allow breach checks", "Clients send the first five characters of a password's hash through this server to the breach service. The service sees this server's address.")}
        <label className="flex flex-col gap-1 text-sm text-[var(--text)]">
          Largest attachment, in MB
          <input
            className="w-32 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1"
            type="number"
            min={1}
            max={100000}
            defaultValue={data.max_attachment_mb}
            onBlur={(e) => {
              const n = Number(e.target.value);
              if (Number.isInteger(n) && n >= 1 && n !== data.max_attachment_mb) patch.mutate({ max_attachment_mb: n });
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-[var(--text)]">
          Lowest key-stretching memory new vaults can use, in MiB
          <input
            className="w-32 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1"
            type="number"
            min={64}
            max={4096}
            defaultValue={Math.round(data.min_kdf_m / 1024)}
            onBlur={(e) => {
              const n = Number(e.target.value) * 1024;
              if (Number.isInteger(n) && n >= 65536 && n !== data.min_kdf_m) patch.mutate({ min_kdf_m: n });
            }}
          />
          <span className="text-xs text-[var(--text-muted)]">Going higher slows unlocking on older phones.</span>
        </label>
        <PasswordsBreachSettings />
      </div>
    </SettingsCard>
  );
}
