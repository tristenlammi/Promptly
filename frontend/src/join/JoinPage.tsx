import { Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";

import { joinApi, type Welcome } from "@/api/invites";
import { PasswordChecklist, passwordMeetsRules } from "@/components/account/PasswordChecklist";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { usePasswordPolicy } from "@/hooks/usePasswordPolicy";
import { useAuthStore } from "@/store/authStore";
import { apiErrorMessage } from "@/utils/apiError";

import { Frame, Main, Page, Quiet, Trouble, Words } from "./parts";
import { useArrive } from "./signIn";
import { forgetTicket, takeTicket, type Ticket } from "./ticket";

const NAME_OK = /^[A-Za-z0-9_.-]{3,64}$/;

function statusOf(e: unknown): number | undefined {
  return (e as { response?: { status?: number } })?.response?.status;
}

/**
 * ``/join#…``: someone opening their invite (no sign-in), or a phone taking
 * over from the computer. A hello, a password, and they're in; the rest is
 * the setup pages (``SetupPages``).
 */
export function JoinPage() {
  const me = useAuthStore((s) => s.user);
  const [ticket, setTicket] = useState<Ticket | null>(takeTicket);
  const arrive = useArrive();
  const navigate = useNavigate();
  const [welcome, setWelcome] = useState<Welcome | null>(null);
  const [problem, setProblem] = useState<"dead" | "wait" | "offline" | null>(ticket ? null : "dead");
  const [attempt, setAttempt] = useState(0);
  const asked = useRef<string | null>(null);

  // A new link pasted into this same tab only changes the part after "#".
  useEffect(() => {
    const onHash = () => {
      if (!window.location.hash) return;
      const next = takeTicket();
      asked.current = null;
      setWelcome(null);
      setProblem(next ? null : "dead");
      setTicket(next);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const signedIn = !!me;
  useEffect(() => {
    if (!ticket) return;
    if (signedIn && ticket.kind === "phone") return;
    // Once per ticket and try: a phone's code works a single time, and
    // React runs effects twice in development.
    const key = `${ticket.secret}:${attempt}`;
    if (asked.current === key) return;
    asked.current = key;
    const failed = (e: unknown) => {
      if (asked.current !== key) return;
      const code = statusOf(e);
      setProblem(code === 429 ? "wait" : code === undefined || code >= 500 ? "offline" : "dead");
      if (code === 404) forgetTicket();
    };
    setProblem(null);
    if (ticket.kind === "phone") {
      joinApi
        .phone(ticket.secret)
        .then((res) => {
          forgetTicket();
          arrive(res, "/welcome");
        })
        .catch(failed);
    } else {
      joinApi
        .look(ticket.secret)
        .then((w) => asked.current === key && setWelcome(w))
        .catch(failed);
    }
  }, [ticket, attempt, signedIn, arrive]);

  if (me && (!ticket || ticket.kind === "phone")) {
    forgetTicket();
    return <Navigate to="/welcome" replace />;
  }

  if (problem) {
    return (
      <Frame>
        {problem === "dead" ? (
          <Page
            id="dead"
            title="This link doesn’t work any more"
            actions={
              me ? (
                <Main onClick={() => navigate("/today", { replace: true })}>Open Promptly</Main>
              ) : (
                <Main onClick={() => navigate("/login", { replace: true })}>I’ve already joined</Main>
              )
            }
          >
            <Words>
              Each link works once, for a week. Ask the person who sent it for a new one. It only takes them a moment.
            </Words>
          </Page>
        ) : (
          <Page
            id={problem}
            title={problem === "wait" ? "One moment" : "Can’t reach Promptly"}
            actions={<Main onClick={() => setAttempt((n) => n + 1)}>Try again</Main>}
          >
            <Words>
              {problem === "wait"
                ? "There were a lot of tries from here just now. Wait a few minutes, then try again."
                : "Check that you’re online. Some homes’ Promptly only opens on their own Wi-Fi."}
            </Words>
          </Page>
        )}
      </Frame>
    );
  }

  if (!welcome || !ticket) {
    return (
      <Frame>
        <div className="flex flex-1 items-center justify-center" aria-busy="true" aria-label="Opening">
          <span className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--border)] border-t-[var(--text-muted)]" />
        </div>
      </Frame>
    );
  }

  // Signed in already: an invite makes a new account, so it's for someone else.
  if (me) {
    return (
      <Frame>
        <Page
          id="for-someone-else"
          title={`This one is for ${welcome.name}`}
          actions={<Main onClick={() => navigate("/today", { replace: true })}>Back to Promptly</Main>}
        >
          <Words>
            You’re already in, as {me.username}. The invite is still good: send it to {welcome.name}, or have them scan
            it with their own phone.
          </Words>
        </Page>
      </Frame>
    );
  }

  return (
    <Join
      welcome={welcome}
      token={ticket.secret}
      onDead={() => {
        forgetTicket();
        setProblem("dead");
      }}
      onIn={(res) => {
        forgetTicket();
        arrive(res, "/welcome?hello=1");
      }}
    />
  );
}

function Join({
  welcome,
  token,
  onIn,
  onDead,
}: {
  welcome: Welcome;
  token: string;
  onIn: (res: Awaited<ReturnType<typeof joinApi.join>>) => void;
  onDead: () => void;
}) {
  const policy = usePasswordPolicy();
  const [page, setPage] = useState<"hello" | "password">("hello");
  const [username, setUsername] = useState(welcome.username);
  const [naming, setNaming] = useState(!welcome.username);
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (page === "hello") {
    const from = welcome.invited_by;
    return (
      <Frame>
        <Page
          id="hello"
          badge={
            from.username ? (
              <UserAvatar name={from.username} avatarUrl={from.avatar_url} color={from.color} size={96} initialsCount={2} />
            ) : undefined
          }
          title={`Hi ${welcome.name}`}
          actions={<Main onClick={() => setPage("password")}>Come in</Main>}
        >
          <Words className="text-[1.1875rem] text-[var(--text)]">{welcome.family} is on Promptly.</Words>
          <Words>
            A private place for messages, photos and plans, and a place to ask anything.
          </Words>
        </Page>
      </Frame>
    );
  }

  const nameOk = NAME_OK.test(username);
  const ready = nameOk && passwordMeetsRules(password, policy.min_length);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      onIn(await joinApi.join({ token, username, password }));
    } catch (err) {
      setBusy(false);
      const code = statusOf(err);
      if (code === 404) return onDead();
      if (code === 409) setNaming(true);
      setError(apiErrorMessage(err, "That didn’t go through. Try again."));
    }
  };

  const field =
    "h-[3.25rem] w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 text-[1.0625rem] text-[var(--text)] outline-none transition focus:border-[var(--highlight)]";

  return (
    <Frame>
      <form id="join-form" onSubmit={(e) => void submit(e)} className="flex flex-1 flex-col">
        <Page
          id="password"
          title="Choose a password"
          actions={
            <Main type="submit" loading={busy} disabled={!ready}>
              That’s it
            </Main>
          }
        >
          {!naming ? (
            <Words>
              You’ll sign in as <b className="font-semibold text-[var(--text)]">{username}</b>.{" "}
              <button
                type="button"
                onClick={() => setNaming(true)}
                className="font-medium underline decoration-[var(--border-strong)] underline-offset-2"
              >
                Change
              </button>
            </Words>
          ) : (
            <Words>And a name to sign in with. Others here see it too.</Words>
          )}
          <div className="mt-6 flex w-full max-w-[22rem] flex-col gap-3 text-left">
            {/* Always in the form, so the phone's own password saver keeps the two together. */}
            <label className={naming ? "block" : "sr-only"}>
              <span className="mb-1.5 block text-sm text-[var(--text-muted)]">Your name here</span>
              <input
                type="text"
                name="username"
                value={username}
                tabIndex={naming ? 0 : -1}
                readOnly={!naming}
                onChange={(e) => setUsername(e.target.value.replace(/\s+/g, "."))}
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={64}
                className={field}
              />
              {naming && username.length > 0 && !nameOk && (
                <span className="mt-1.5 block text-xs text-[var(--text-muted)]">
                  At least three letters or numbers. Dots and dashes are fine.
                </span>
              )}
            </label>
            <label className="block">
              <span className={naming ? "mb-1.5 block text-sm text-[var(--text-muted)]" : "sr-only"}>Password</span>
              <span className="relative block">
                <input
                  type={shown ? "text" : "password"}
                  name="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                  autoCapitalize="none"
                  maxLength={policy.max_length}
                  aria-describedby="join-rules"
                  placeholder={naming ? undefined : "Password"}
                  className={`${field} pr-14`}
                />
                <button
                  type="button"
                  onClick={() => setShown((v) => !v)}
                  aria-label={shown ? "Hide password" : "Show password"}
                  className="absolute right-1 top-1 flex h-11 w-11 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--hover)]"
                >
                  {shown ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                </button>
              </span>
            </label>
            <div className="pl-1">
              <PasswordChecklist id="join-rules" password={password} minLength={policy.min_length} />
            </div>
          </div>
          {error && <Trouble>{error}</Trouble>}
        </Page>
      </form>
      {!busy && (
        <div className="-mt-4 pb-4">
          <Quiet onClick={() => setPage("hello")}>Back</Quiet>
        </div>
      )}
    </Frame>
  );
}
