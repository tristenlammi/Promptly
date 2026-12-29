import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useState } from "react";

import { apiClient } from "@/api/client";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { Button } from "@/components/shared/Button";
import { More, Rows, Switch, Words } from "@/settings/parts";
import { numberOf } from "@/settings/server/form";

import { PasswordsBreachSettings } from "./PasswordsBreachSettings";
import { ResetPasswordModal } from "./ResetPasswordModal";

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
    <section data-testid="join-locks" className="ui-card flex flex-col gap-2 p-4">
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
              <Button size="sm" onClick={() => setWho(l)}>
                New password and unlock
              </Button>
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

  const box = (at: string, key: "enabled" | "preview_badge" | "breach_check", title: string, detail: string) => <Switch at={at} title={title} detail={detail} checked={data[key]} onChange={(on) => patch.mutate({ [key]: on })} />;
  const number = (at: string, title: string, detail: string | undefined, now: number, min: number, max: number, body: (n: number) => Partial<Policy>) => (
    <Words
      at={at}
      title={title}
      detail={detail}
      inputMode="numeric"
      value={String(now)}
      onSave={(v) => {
        const n = numberOf(v, { min, max });
        if (n == null) {
          toast.error(`A whole number from ${min} to ${max.toLocaleString()}.`);
          return false;
        }
        patch.mutate(body(n));
      }}
    />
  );
  return (
    <div className="flex flex-col gap-7">
      <JoinLocks />
      <Rows hint="Nobody can read a vault from here, or get somebody back into theirs. A trusted person they chose themselves can help them do that.">
        {box("vault-on", "enabled", "Passwords is on", "Off, it is hidden and vaults don't open. Nothing is deleted.")}
        {box("vault-leaks", "breach_check", "Check for leaked passwords", "Five characters of a password's scrambled form go to the leak service, through this server. Never the password.")}
      </Rows>
      <PasswordsBreachSettings />
      <More>
        <Rows>
          {box("vault-preview", "preview_badge", "Say that it is a preview", "It was tested and reviewed with AI, not by an independent security firm. Turn this off once you are happy with that.")}
          {number("vault-attachment", "Largest attachment (MB)", undefined, data.max_attachment_mb, 1, 100000, (n) => ({ max_attachment_mb: n }))}
          {number("vault-memory", "Memory to unlock a new vault (MB)", "More is harder to break, and slower on an old phone.", Math.round(data.min_kdf_m / 1024), 64, 4096, (n) => ({ min_kdf_m: n * 1024 }))}
        </Rows>
      </More>
    </div>
  );
}
