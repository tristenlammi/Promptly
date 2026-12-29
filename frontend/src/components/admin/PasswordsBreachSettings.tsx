import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { apiClient } from "@/api/client";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { Button } from "@/components/shared/Button";
import { TextInput } from "@/components/shared/Field";
import { Row, Rows, Words } from "@/settings/parts";
import { numberOf } from "@/settings/server/form";

type BreachAdmin = {
  key_set: boolean;
  rpm: number;
  plan: string | null;
  last_run_at: string | null;
  last_error: string | null;
  people_on: number;
};

const KEY = ["passwords", "breach-watch"];

/**
 * The Have I Been Pwned key for breach alerts. Stored encrypted like the SMTP password,
 * and never shown again once saved. Each person still turns alerts on for themselves.
 */
export function PasswordsBreachSettings() {
  const qc = useQueryClient();
  const [key, setKey] = useState("");
  const { data } = useQuery({
    queryKey: KEY,
    queryFn: async () => (await apiClient.get<BreachAdmin>("/passwords/admin/breach-watch")).data,
  });
  const save = useMutation({
    mutationFn: async (body: { api_key?: string; rpm?: number }) => (await apiClient.put<BreachAdmin>("/passwords/admin/breach-watch", body)).data,
    onSuccess: (row) => {
      qc.setQueryData(KEY, row);
      setKey("");
      toast.success("Saved");
    },
    onError: (e) => toast.error(apiErrorMessage(e)),
  });
  if (!data) return null;

  const typed = key.trim();
  const state = data.key_set
    ? `Key kept${data.plan ? ` (${data.plan})` : ""}. ${data.people_on} ${data.people_on === 1 ? "person has" : "people have"} this on.${data.last_run_at ? ` Last checked ${new Date(data.last_run_at).toLocaleString()}.` : ""}`
    : "No key, so nothing is sent.";
  return (
    <div data-testid="breach-admin">
      <Rows
        title="Leaked email addresses"
        hint={
          <>
            Tells people when their address turns up in a leak. It needs a key you buy from{" "}
            <a className="underline" href="https://haveibeenpwned.com/API/Key" target="_blank" rel="noreferrer">
              Have I Been Pwned
            </a>
            ; the smallest is enough. Only the addresses of people who turn it on are sent, about once a day.
          </>
        }
      >
        <Row at="vault-breach-key" title="Key" detail={state} under>
          <span className="flex w-full items-center gap-2">
            <TextInput aria-label="Have I Been Pwned API key" type="password" autoComplete="off" placeholder={data.key_set ? "Type to put another in its place" : "32 characters"} value={key} onChange={(e) => setKey(e.target.value)} />
            {data.key_set && !typed ? (
              <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate({ api_key: "" })}>
                Remove
              </Button>
            ) : (
              <Button size="sm" variant="primary" disabled={!typed || save.isPending} onClick={() => save.mutate({ api_key: typed })}>
                Save
              </Button>
            )}
          </span>
          {data.last_error && (
            <span role="alert" className="ui-small w-full !text-[var(--danger-ink)]">
              {data.last_error}
            </span>
          )}
        </Row>
        {data.key_set && (
          <Words
            at="vault-breach-rate"
            title="Checks a minute"
            detail="Read from your key. The server stays a little under it."
            inputMode="numeric"
            value={String(data.rpm)}
            onSave={(v) => {
              const n = numberOf(v, { min: 1, max: 100000 });
              if (n == null) return false;
              save.mutate({ rpm: n });
            }}
          />
        )}
      </Rows>
    </div>
  );
}
