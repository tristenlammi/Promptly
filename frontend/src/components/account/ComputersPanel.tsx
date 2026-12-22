import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Monitor } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";

import { computerModelsApi, type Computer } from "@/api/computerModels";
import { formatRelativeTime } from "@/components/files/helpers";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { AVAILABLE_MODELS_KEY } from "@/hooks/useProviders";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

const KEY = ["computer-models"];

/** The person's own computers whose agents answer their chats, and the yes
 *  that lets a new one in. The Promptly Projects app opens this page with
 *  `?computer=CODE`; the code can also be typed. */
export function ComputersPanel() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const code = params.get("computer");
  const [typed, setTyped] = useState("");
  // A computer that was just allowed connects a moment later.
  const { data } = useQuery({ queryKey: KEY, queryFn: computerModelsApi.mine, retry: false, refetchInterval: 15_000 });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: KEY });
    void qc.invalidateQueries({ queryKey: AVAILABLE_MODELS_KEY });
  };
  const remove = useMutation({
    mutationFn: computerModelsApi.remove,
    onSuccess: refresh,
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't remove it.")),
  });
  if (!data?.available) return null;

  const setCode = (next: string | null) =>
    setParams(
      (p) => {
        if (next) p.set("computer", next);
        else p.delete("computer");
        return p;
      },
      { replace: true },
    );

  return (
    <section className="mb-4 rounded-card border border-[var(--border)] bg-[var(--surface)] p-4" aria-label="Your computer">
      <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
        <Monitor className="h-4 w-4" /> Your computer
      </h2>
      <p className="mb-3 text-xs text-[var(--text-muted)]">
        Chat here, on any device, with the agents on your own computer and your own subscriptions to them. Turn it on in the Promptly
        Projects app there: Settings, General. In a chat they can use Promptly&apos;s own tools, such as web search, and nothing on that
        computer. You can also open its projects here, with the switch at the top of the sidebar. Only you can use any of it, and only
        while that computer is on.
      </p>
      {code ? (
        <Asking
          key={code}
          code={code}
          onDone={() => {
            setCode(null);
            refresh();
            window.setTimeout(refresh, 4000);
          }}
        />
      ) : (
        <form
          className="mb-3 flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.trim()) setCode(typed.trim().toUpperCase());
            setTyped("");
          }}
        >
          <input
            aria-label="Code from the Promptly Projects app"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder="Code from the app"
            maxLength={16}
            className="w-44 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-sm uppercase outline-none placeholder:normal-case focus:border-[var(--accent)]"
          />
          <Button type="submit" size="sm" variant="ghost" disabled={typed.trim().length < 8}>
            Connect
          </Button>
        </form>
      )}
      {data.computers.length > 0 && (
        <ul className="divide-y divide-[var(--border)] rounded-md border border-[var(--border)]">
          {data.computers.map((c) => (
            <li key={c.id} className="flex items-center gap-3 px-3 py-2 text-xs">
              <Monitor className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-[var(--text)]">{c.name}</div>
                <div className="truncate text-[var(--text-muted)]">{standing(c)}</div>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={async () => {
                  const ok = await confirm({
                    title: `Remove ${c.name}?`,
                    message: "Its models leave your chats straight away. Your chats stay.",
                    confirmLabel: "Remove",
                    danger: true,
                  });
                  if (ok) remove.mutate(c.id);
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function standing(c: Computer): string {
  if (!c.online) return c.last_seen_at ? `Not connected · last seen ${formatRelativeTime(c.last_seen_at)}` : "Not connected yet";
  const agents = c.agents.map((a) => a.name).join(", ");
  return agents ? `Connected · ${agents}` : "Connected · no agent is turned on there";
}

/** Whoever is let in reads what the person writes to its models, so this
 *  says which computer it is and when to say no. */
function Asking({ code, onDone }: { code: string; onDone: () => void }) {
  const who = useQuery({ queryKey: [...KEY, "asking", code], queryFn: () => computerModelsApi.look(code), retry: false, staleTime: Infinity });
  const answer = useMutation({
    mutationFn: (allow: boolean) => computerModelsApi.answer(code, allow),
    onSuccess: (_d, allow) => {
      if (allow) toast.success("Allowed. Its models appear in your chats in a moment.");
      onDone();
    },
    onError: (e) => {
      toast.error(apiErrorMessage(e, "That didn't work. Try again from the app."));
      onDone();
    },
  });
  if (who.isPending) return <p className="mb-3 text-xs text-[var(--text-muted)]">Looking up the code…</p>;
  if (who.isError)
    return (
      <div className="mb-3 flex items-center gap-2 text-xs text-[var(--text)]">
        <span>{apiErrorMessage(who.error, "That code isn't known any more. Start again from the app.")}</span>
        <Button size="sm" variant="ghost" onClick={onDone}>
          OK
        </Button>
      </div>
    );
  return (
    <div role="group" aria-label="Allow this computer?" className="mb-3 rounded-md border border-[var(--accent)] p-3 text-sm text-[var(--text)]">
      <p className="font-medium">
        Allow {who.data.name} to answer your chats?
      </p>
      <p className="mt-1 text-xs text-[var(--text-muted)]">
        Say yes only if you just turned this on yourself, in the Promptly Projects app on that computer, and it shows this same code:
      </p>
      <p className="my-2 font-mono text-lg tracking-widest">{code}</p>
      <p className="text-xs text-[var(--text-muted)]">
        What you write to its models is sent to that computer. If somebody sent you a link to this page, choose Don&apos;t allow.
      </p>
      <div className="mt-3 flex gap-2">
        <Button size="sm" variant="primary" disabled={answer.isPending} onClick={() => answer.mutate(true)}>
          Allow
        </Button>
        <Button size="sm" variant="ghost" disabled={answer.isPending} onClick={() => answer.mutate(false)}>
          Don&apos;t allow
        </Button>
      </div>
    </div>
  );
}
