import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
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

const LENGTH = 6;

function useAnswer() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<"yes" | "no" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  /** Yes with the number that was typed, or no. */
  const answer = async (a: BackInAsk, yes: boolean): Promise<boolean> => {
    setBusy(yes ? "yes" : "no");
    setError(null);
    try {
      await backInApi.answer(a, yes ? code : null);
      bellStale(0);
      return true;
    } catch (e) {
      const why = apiErrorMessage(e, "That didn't go through. Try again.");
      setError(why);
      setCode("");
      // Too late, or too many wrong numbers: the question goes, so say why.
      if (isAxiosError(e) && e.response?.status === 404) toast.error(why);
      return false;
    } finally {
      setBusy(null);
      void qc.invalidateQueries({ queryKey: KEY });
    }
  };
  const type = (v: string) => {
    setError(null);
    setCode(v);
  };
  return { busy, error, answer, code, type, whole: code.length === LENGTH };
}

/** The number on the other screen. Typed, never shown here, so a yes can't be
 *  tapped without looking. */
function NumberField({ code, onChange, onEnter, wrong }: { code: string; onChange: (v: string) => void; onEnter: () => void; wrong: boolean }) {
  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      data-1p-ignore
      data-lpignore="true"
      aria-label="The number on the other screen"
      aria-invalid={wrong}
      placeholder="000 000"
      value={code.length > 3 ? `${code.slice(0, 3)} ${code.slice(3)}` : code}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, LENGTH))}
      onKeyDown={(e) => {
        if (e.key === "Enter" && code.length === LENGTH) onEnter();
      }}
      className="w-full rounded-[18px] border border-transparent bg-[var(--well)] py-3.5 text-center text-[2rem] font-semibold leading-none tracking-[0.08em] tabular-nums outline-none placeholder:text-[var(--text-subtle)] placeholder:opacity-50 focus:border-[var(--highlight)]"
    />
  );
}

const Asking = ({ a }: { a: BackInAsk }) => (
  <>
    {a.device}
    {a.address ? ` (${a.address})` : ""} wants to get into your Promptly without the password.
  </>
);

const HOW = "If that's you, type the number you see there.";
const WARNING = "Didn't ask for this yourself just now? Say no, whoever tells you to do it.";

/** Over the page, as soon as it's asked. Put aside, it stays in what's new. */
export function BackInDialog() {
  const waiting = useBell().data?.lines.some((l) => l.url?.startsWith(PATH)) ?? false;
  const { data } = useQuery({ queryKey: KEY, queryFn: backInApi.asks, enabled: waiting, staleTime: 0, refetchInterval: waiting ? 15_000 : false });
  const [aside, setAside] = useState<ReadonlySet<string>>(new Set());
  const { busy, error, answer, code, type, whole } = useAnswer();
  const a = waiting ? data?.find((x) => !aside.has(x.id)) : undefined;
  // Another question starts with an empty field.
  useEffect(() => type(""), [a?.id]); // eslint-disable-line react-hooks/exhaustive-deps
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
          <Button variant="primary" loading={busy === "yes"} disabled={!!busy || !whole} onClick={() => void say(true)}>
            Yes, it's me
          </Button>
        </>
      }
    >
      {a && (
        <div data-testid="back-in-ask">
          <p className="text-sm leading-relaxed">
            <Asking a={a} /> {HOW}
          </p>
          <div className="my-5">
            <NumberField code={code} onChange={type} onEnter={() => void say(true)} wrong={!!error} />
            {error && (
              <p role="alert" className="mt-3 text-sm text-[var(--danger)]">
                {error}
              </p>
            )}
          </div>
          <p className="ui-small leading-relaxed">{WARNING}</p>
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
  const { busy, error, answer, code, type, whole } = useAnswer();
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
            <Main loading={busy === "yes"} disabled={!!busy || !whole} onClick={() => void say(a, true)}>
              Yes, it's me
            </Main>
            <Quiet disabled={!!busy} onClick={() => void say(a, false)}>
              No, not me
            </Quiet>
          </>
        }
      >
        <Words>
          <Asking a={a} /> {HOW}
        </Words>
        <div className="mt-6 w-full">
          <NumberField code={code} onChange={type} onEnter={() => void say(a, true)} wrong={!!error} />
        </div>
        <Words className="mt-6 text-sm">{WARNING}</Words>
        {error && <Trouble>{error}</Trouble>}
      </Page>
    </Frame>
  );
}
