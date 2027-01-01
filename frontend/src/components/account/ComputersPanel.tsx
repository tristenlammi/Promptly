import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Monitor } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";

import { computerModelsApi, type Computer } from "@/api/computerModels";
import { formatRelativeTime } from "@/components/files/helpers";
import { Callout } from "@/components/shared/Callout";
import { TextInput } from "@/components/shared/Field";
import { SkeletonRows } from "@/components/shared/Skeleton";
import { Row, Rows } from "@/settings/parts";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { AVAILABLE_MODELS_KEY } from "@/hooks/useProviders";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

const KEY = ["computer-models"];

/** The person's own computers whose agents answer their chats, and the yes
 *  that lets a new one in. The Promptly desktop app opens this page with
 *  `?computer=CODE`; the code can also be typed. */
export function ComputersPanel() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const code = params.get("computer");
  const [typed, setTyped] = useState("");
  // A computer that was just allowed connects a moment later.
  const { data, isError } = useQuery({ queryKey: KEY, queryFn: computerModelsApi.mine, retry: false, refetchInterval: 15_000 });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: KEY });
    void qc.invalidateQueries({ queryKey: AVAILABLE_MODELS_KEY });
  };
  const remove = useMutation({
    mutationFn: computerModelsApi.remove,
    onSuccess: refresh,
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't remove it.")),
  });
  const setCode = (next: string | null) =>
    setParams(
      (p) => {
        if (next) p.set("computer", next);
        else p.delete("computer");
        return p;
      },
      { replace: true },
    );

  if (!data) return isError ? <Callout>Couldn't load your computers. Try again in a moment.</Callout> : <SkeletonRows count={2} label="Loading" />;
  if (!data.available)
    return (
      <Rows title="Your computers">
        <Row at="computers" title="Not on this server" detail="An admin has turned this off." />
      </Rows>
    );

  return (
    <>
      {code && (
        <Asking
          key={code}
          code={code}
          onDone={() => {
            setCode(null);
            refresh();
            window.setTimeout(refresh, 4000);
          }}
        />
      )}
      <Rows title="Your computers" hint="Open their projects and chat with their agents, on any device. Only you can, and only while the computer is on.">
        {data.computers.map((c) => (
          <Row key={c.id} leading={<Monitor className="h-5 w-5" />} title={c.name} detail={standing(c)}>
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                if (await confirm({ title: `Remove ${c.name}?`, message: "Its models leave your chats straight away. Your chats stay.", confirmLabel: "Remove", danger: true })) remove.mutate(c.id);
              }}
            >
              Remove
            </Button>
          </Row>
        ))}
        {!code && (
          <Row at="computers" title="Connect a computer" detail="Turn it on in Promptly for Windows or Mac: Projects, Settings, General. It shows a code." under>
            <form
              className="flex w-full items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (typed.trim()) setCode(typed.trim().toUpperCase());
                setTyped("");
              }}
            >
              <TextInput aria-label="Code from the app" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="The code" maxLength={16} className="max-w-52" />
              <Button type="submit" disabled={typed.trim().length < 8}>
                Connect
              </Button>
            </form>
          </Row>
        )}
      </Rows>
    </>
  );
}

function standing(c: Computer): string {
  if (!c.online) return c.last_seen_at ? `Not connected, last seen ${formatRelativeTime(c.last_seen_at)}` : "Not connected yet";
  const agents = c.agents.map((a) => a.name).join(", ");
  return agents ? `Connected: ${agents}` : "Connected, but no agent is on there";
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
  if (who.isPending) return <SkeletonRows count={2} label="Looking up the code" />;
  if (who.isError)
    return (
      <div className="ui-card flex items-center justify-between gap-3 p-4">
        <span>{apiErrorMessage(who.error, "That code isn't known any more. Start again from the app.")}</span>
        <Button size="sm" variant="ghost" onClick={onDone}>
          OK
        </Button>
      </div>
    );
  return (
    <div role="group" aria-label="Allow this computer?" className="ui-card p-4">
      <p className="ui-heading">
        Allow {who.data.name} to answer your chats?
      </p>
      <p className="ui-small mt-1">
        Say yes only if you just turned this on yourself, in the Promptly desktop app on that computer, and it shows this same code:
      </p>
      <p className="my-2 font-mono text-lg tracking-widest">{code}</p>
      <p className="ui-small">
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
