import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MonitorSmartphone } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { backInApi, type BackInAsk } from "@/api/backIn";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { bellStale, useBell } from "@/hooks/useBell";
import { Frame, IconBadge, Main, Page, Quiet, Tick, Trouble, Words } from "@/join/parts";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

/*
 * "Is this you?": somebody forgot their password and asked a device they're
 * still signed in on (pages/PasswordResetPages.tsx). Over whatever is open
 * here, and as a page of its own for a tap on the notification.
 */

const KEY = ["back-in-asks"] as const;
const PATH = "/back-in/";

const numberOf = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

function useAnswer() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<"yes" | "no" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const answer = async (a: BackInAsk, yes: boolean): Promise<boolean> => {
    setBusy(yes ? "yes" : "no");
    setError(null);
    try {
      await backInApi.answer(a, yes);
      bellStale(0);
      return true;
    } catch (e) {
      setError(apiErrorMessage(e, "That didn't go through. Try again."));
      return false;
    } finally {
      setBusy(null);
      void qc.invalidateQueries({ queryKey: KEY });
    }
  };
  return { busy, error, answer };
}

const Asking = ({ a }: { a: BackInAsk }) => (
  <>
    {a.device}
    {a.address ? ` (${a.address})` : ""} wants to get into your Promptly without the password.
  </>
);

const WARNING = "Say yes only if you asked for this yourself just now, and you see this same number there. Nobody from Promptly will ever ask you to.";

/** Over the page, as soon as it's asked. Put aside, it stays in what's new. */
export function BackInDialog() {
  const waiting = useBell().data?.lines.some((l) => l.url?.startsWith(PATH)) ?? false;
  const { data } = useQuery({ queryKey: KEY, queryFn: backInApi.asks, enabled: waiting, staleTime: 0, refetchInterval: waiting ? 15_000 : false });
  const [aside, setAside] = useState<ReadonlySet<string>>(new Set());
  const { busy, error, answer } = useAnswer();
  const a = waiting ? data?.find((x) => !aside.has(x.id)) : undefined;
  const say = async (yes: boolean) => {
    if (!a || !(await answer(a, yes))) return;
    if (yes) toast.success("Choose your new password over there. This device then asks you to sign in again.", { duration: 9000 });
    else toast.success("Nobody got in.");
  };
  return (
    <Dialog
      open={!!a}
      onClose={() => a && setAside((s) => new Set(s).add(a.id))}
      title="Is this you?"
      size="sm"
      layer="top"
      footer={
        <>
          <Button variant="ghost" loading={busy === "no"} disabled={!!busy} onClick={() => void say(false)}>
            No, not me
          </Button>
          <Button variant="primary" loading={busy === "yes"} disabled={!!busy} onClick={() => void say(true)}>
            Yes, it's me
          </Button>
        </>
      }
    >
      {a && (
        <div data-testid="back-in-ask">
          <p className="text-sm leading-relaxed">
            <Asking a={a} />
          </p>
          <p className="my-5 rounded-[18px] bg-[var(--well)] py-4 text-center text-[2rem] font-semibold leading-none tracking-[0.08em] tabular-nums" aria-label={`Number ${a.code.split("").join(" ")}`}>
            {numberOf(a.code)}
          </p>
          <p className="ui-small leading-relaxed">{WARNING}</p>
          {error && (
            <p role="alert" className="mt-3 text-sm text-[var(--danger)]">
              {error}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** ``/back-in/<id>``: where the notification leads. */
export function BackInPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data, isLoading, refetch } = useQuery({ queryKey: KEY, queryFn: backInApi.asks, staleTime: 0, refetchInterval: 15_000 });
  const { busy, error, answer } = useAnswer();
  const [said, setSaid] = useState<"yes" | "no" | null>(null);
  useEffect(() => void refetch(), [id, refetch]);
  const a = data?.find((x) => x.id === id);
  const say = async (x: BackInAsk, yes: boolean) => {
    if (await answer(x, yes)) setSaid(yes ? "yes" : "no");
  };
  const home = <Main onClick={() => navigate("/today", { replace: true })}>Open Promptly</Main>;
  if (said)
    return (
      <Frame>
        <Page id={`back-in-${said}`} badge={said === "yes" ? <Tick /> : undefined} title={said === "yes" ? "You're nearly in" : "Nobody got in"} actions={home}>
          <Words>
            {said === "yes" ? (
              "Choose your new password over there. This device then asks you to sign in again."
            ) : (
              <>
                Your password still works. If this keeps happening, tell whoever looks after this Promptly, and have a look at your{" "}
                <Link to="/settings/safe/activity" className="font-medium underline underline-offset-2">
                  recent activity
                </Link>
                .
              </>
            )}
          </Words>
        </Page>
      </Frame>
    );
  if (isLoading) return <Frame>{null}</Frame>;
  if (!a)
    return (
      <Frame>
        <Page id="back-in-over" title="Nothing to answer any more" actions={home}>
          <Words>It was answered already, or took longer than five minutes. Ask again on the other device if you still need it.</Words>
        </Page>
      </Frame>
    );
  return (
    <Frame>
      <Page
        id="back-in"
        badge={
          <IconBadge>
            <MonitorSmartphone aria-hidden />
          </IconBadge>
        }
        title="Is this you?"
        actions={
          <>
            <Main loading={busy === "yes"} disabled={!!busy} onClick={() => void say(a, true)}>
              Yes, it's me
            </Main>
            <Quiet disabled={!!busy} onClick={() => void say(a, false)}>
              No, not me
            </Quiet>
          </>
        }
      >
        <Words>
          <Asking a={a} />
        </Words>
        <p className="mt-6 text-[2.5rem] font-semibold leading-none tracking-[0.08em] tabular-nums" aria-label={`Number ${a.code.split("").join(" ")}`}>
          {numberOf(a.code)}
        </p>
        <Words className="mt-6 text-sm">{WARNING}</Words>
        {error && <Trouble>{error}</Trouble>}
      </Page>
    </Frame>
  );
}
