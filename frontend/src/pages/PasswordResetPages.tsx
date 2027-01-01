import { useQuery } from "@tanstack/react-query";
import { ChevronRight, HeartHandshake, Loader2, Mail, MonitorSmartphone, type LucideIcon } from "lucide-react";
import { useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

import { authApi } from "@/api/auth";
import { backInApi, myEmailApi, type Asked } from "@/api/backIn";
import { Door, DoorNote } from "@/components/account/Door";
import { Button } from "@/components/shared/Button";
import { Field, TextInput } from "@/components/shared/Field";
import { usePolling } from "@/hooks/usePolling";
import { ChoosePassword, statusOf } from "@/join/ChoosePassword";
import { Frame } from "@/join/parts";
import { useArrive } from "@/join/signIn";
import { useAuthStore } from "@/store/authStore";
import { apiErrorMessage } from "@/utils/apiError";

type Way = "device" | "email" | "person";

/**
 * "Forgot password?": the ways that work on this Promptly, in plain words. A
 * device they're still signed in on says it's them, an email if it can send
 * one, or whoever looks after it makes them a link (Settings, People). It
 * never says who is here: a name nobody has gets the very same answers.
 */
export function ForgotPasswordPage() {
  const [way, setWay] = useState<Way | null>(null);
  const { data: ways } = useQuery({ queryKey: ["back-in-ways"], queryFn: backInApi.ways, staleTime: 60_000 });
  const back = () => setWay(null);
  if (way === "device") return <FromADevice onBack={back} />;
  if (way === "email") return <ByEmail onBack={back} />;
  if (way === "person")
    return (
      <Door title="Ask whoever looks after this Promptly" key="person" data-way="person">
        <p className="text-sm leading-relaxed text-[var(--text-muted)]">
          They can make you a link in a moment: in Settings, under People, next to your name. It works once, for a day, and lets you choose a new password.
        </p>
        <VaultLine />
        <Back onClick={back} />
      </Door>
    );
  return (
    <Door title="Forgot your password?" say="Here's how you get back in." data-way="all">
      <div className="-mx-2 flex flex-col" data-testid="ways-back">
        <WayRow icon={MonitorSmartphone} title="Use another device" words="A phone or computer where you're still signed in" onClick={() => setWay("device")} />
        {ways?.email && <WayRow icon={Mail} title="Get an email" words="If you gave Promptly your address" onClick={() => setWay("email")} />}
        <WayRow icon={HeartHandshake} title="Ask for a link" words="From whoever looks after this Promptly" onClick={() => setWay("person")} />
      </div>
      <VaultLine />
      <p className="mt-5 text-center text-sm">
        <Link to="/login" className="font-medium underline decoration-[var(--border-strong)] underline-offset-2">
          Back to sign in
        </Link>
      </p>
    </Door>
  );
}

const VaultLine = () => (
  <p className="ui-small mt-4 leading-relaxed">Saved passwords in your vault have a password of their own. Nothing here changes that one.</p>
);

function WayRow({ icon: Icon, title, words, onClick }: { icon: LucideIcon; title: string; words: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="ui-row text-left" data-two="">
      <span className="grid h-10 w-10 flex-none place-items-center rounded-[13px] bg-[var(--well)] text-[var(--text-muted)]">
        <Icon className="h-5 w-5" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="ui-row-title block">{title}</span>
        <span className="ui-row-second block !whitespace-normal">{words}</span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-subtle)]" aria-hidden />
    </button>
  );
}

const Back = ({ onClick, children = "Other ways in" }: { onClick: () => void; children?: ReactNode }) => (
  <p className="mt-5 text-center text-sm">
    <button type="button" onClick={onClick} className="font-medium underline decoration-[var(--border-strong)] underline-offset-2">
      {children}
    </button>
  </p>
);

// ------------------------------------------------------------- another device

const KEPT = "promptly.back-in";
type Kept = Asked & { until: number };

/** What this tab asked, for when the phone drops the page in between. */
function kept(): Kept | null {
  try {
    const k = JSON.parse(sessionStorage.getItem(KEPT) ?? "null") as Kept | null;
    return k && k.until > Date.now() ? k : null;
  } catch {
    return null;
  }
}
function keep(k: Kept | null) {
  try {
    if (k) sessionStorage.setItem(KEPT, JSON.stringify(k));
    else sessionStorage.removeItem(KEPT);
  } catch {
    /* only for now, then */
  }
}

function FromADevice({ onBack }: { onBack: () => void }) {
  const arrive = useArrive();
  const [name, setName] = useState("");
  const [asked, setAsked] = useState<Kept | null>(kept);
  const [state, setState] = useState<"waiting" | "yes" | "no" | "over">("waiting");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const a = await backInApi.ask(name.trim());
      const k = { ...a, until: Date.now() + a.seconds * 1000 };
      keep(k);
      setState("waiting");
      setAsked(k);
    } catch (err) {
      setError(apiErrorMessage(err, "Couldn't ask just now. Try again in a minute."));
    } finally {
      setBusy(false);
    }
  };
  usePolling(!!asked && state === "waiting", async () => {
    if (!asked) return;
    const now = await backInApi.state(asked);
    setState(now);
    if (now === "no" || now === "over") keep(null);
  });
  const again = () => {
    keep(null);
    setAsked(null);
    setState("waiting");
  };

  if (asked && state === "yes") {
    return (
      <Frame>
        <ChoosePassword
          save={(password) => backInApi.finish(asked, password)}
          onIn={(res) => {
            keep(null);
            arrive(res, "/today");
          }}
          onDead={() => {
            keep(null);
            setState("over");
          }}
        />
      </Frame>
    );
  }
  if (asked && state !== "waiting") {
    return (
      <Door title={state === "no" ? "Somebody said no" : "That took too long"} key={state} data-way={state}>
        <p className="text-sm leading-relaxed text-[var(--text-muted)]">
          {state === "no" ? "On the other device they answered that it wasn't you. Was that a mistake? Then ask once more." : "Nobody answered in five minutes. You can ask again, or choose another way."}
        </p>
        <Button variant="primary" className="mt-5 w-full" onClick={again}>
          Ask again
        </Button>
        <Back
          onClick={() => {
            again();
            onBack();
          }}
        />
      </Door>
    );
  }
  if (asked) {
    return (
      <Door title="Now look at your other device" key="code" data-way="code">
        <p className="text-sm leading-relaxed text-[var(--text-muted)]">
          Open Promptly there. It asks if this is you, and shows this same number. Is it the same? Then say yes.
        </p>
        <p className="my-6 text-center text-[2.5rem] font-semibold leading-none tracking-[0.08em] tabular-nums" data-testid="back-in-code" aria-label={`Number ${asked.code.split("").join(" ")}`}>
          {asked.code.slice(0, 3)} {asked.code.slice(3)}
        </p>
        <p className="ui-small flex items-center justify-center gap-2" role="status">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Waiting for your answer
        </p>
        <p className="ui-small mt-5 leading-relaxed">Nothing to see there? Check how you wrote your name, and that the device is online. It works for five minutes.</p>
        <Back
          onClick={() => {
            again();
            onBack();
          }}
        />
      </Door>
    );
  }
  return (
    <Door title="Use another device" say="One where you're still signed in, like your phone or computer." key="name" data-way="device">
      <form onSubmit={(e) => void start(e)} className="space-y-3">
        <Entry label="Your name here, or your email" type="text" value={name} onChange={setName} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus maxLength={200} />
        {error && <DoorNote>{error}</DoorNote>}
        <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={!name.trim()}>
          Ask my devices
        </Button>
      </form>
      <Back onClick={onBack} />
    </Door>
  );
}

// ------------------------------------------------------------- an email

function ByEmail({ onBack }: { onBack: () => void }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await authApi.forgotPassword(email.trim());
      setSent(true);
    } catch (err) {
      setError(apiErrorMessage(err, "Couldn't send that. Try again in a minute."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Door title={sent ? "Look in your email" : "Get an email"} key={sent ? "sent" : "email"} data-way={sent ? "sent" : "email"}>
      {sent ? (
        <p className="text-sm leading-relaxed text-[var(--text-muted)]">
          If somebody here uses that address, there's a link in it now to choose a new password. It works once, for 30 minutes. Nothing came? Then Promptly doesn't know that address: choose another way.
        </p>
      ) : (
        <form onSubmit={(e) => void submit(e)} className="space-y-3">
          <Entry label="Your email address" type="email" value={email} onChange={setEmail} autoComplete="email" autoFocus />
          {error && <DoorNote>{error}</DoorNote>}
          <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={!email.trim()}>
            Email me a link
          </Button>
        </form>
      )}
      <Back onClick={onBack} />
    </Door>
  );
}

/** The link in that email. */
export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) {
      setError("The two passwords don't match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await authApi.resetPassword(token, password);
      navigate("/login?signed_out=password_reset", { replace: true });
    } catch (err) {
      setError(apiErrorMessage(err, "Couldn't reset the password."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Door title="Choose a new password">
      {!token ? (
        <DoorNote>This link is incomplete. Open the link from the email again.</DoorNote>
      ) : (
        <form onSubmit={(e) => void submit(e)} className="space-y-3">
          <Entry label="New password" type="password" value={password} onChange={setPassword} autoComplete="new-password" />
          <Entry label="Confirm new password" type="password" value={confirm} onChange={setConfirm} autoComplete="new-password" />
          {error && <DoorNote>{error}</DoorNote>}
          <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={!password || !confirm}>
            Set password
          </Button>
        </form>
      )}
    </Door>
  );
}

/** ``/confirm-email#…``: the link mailed to a new address. A press does it,
 *  so a mail program that looks at links first doesn't. */
export function ConfirmEmailPage() {
  const signedIn = useAuthStore((s) => !!s.user);
  const [token] = useState(() => {
    const t = window.location.hash.slice(1);
    // Out of the address, the history and a screenshot.
    if (t) window.history.replaceState(window.history.state, "", window.location.pathname);
    return t;
  });
  const [done, setDone] = useState<string | null>(null);
  const [dead, setDead] = useState(!token);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(token ? null : "This link is incomplete. Open the link from the email again.");
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      setDone((await myEmailApi.confirm(token)).email);
    } catch (e) {
      const gone = statusOf(e) === 404;
      setDead(gone);
      setError(gone ? "This link doesn't work any more. Add your address once more in Settings, under Passwords and devices." : apiErrorMessage(e, "Couldn't confirm it just now."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Door title={done ? "That's your address now" : "Confirm your email address"}>
      {done ? (
        <p className="text-sm leading-relaxed text-[var(--text-muted)]">Forget your password one day, and {done} gets you back in.</p>
      ) : (
        <>
          <p className="text-sm leading-relaxed text-[var(--text-muted)]">So it can get you back in if you ever forget your password.</p>
          {error && (
            <div className="mt-4">
              <DoorNote>{error}</DoorNote>
            </div>
          )}
          {!dead && (
            <Button variant="primary" className="mt-5 w-full" loading={busy} onClick={() => void go()}>
              It's mine
            </Button>
          )}
        </>
      )}
      <p className="mt-5 text-center text-sm">
        <Link to={signedIn ? "/today" : "/login"} className="font-medium underline decoration-[var(--border-strong)] underline-offset-2">
          {signedIn ? "Open Promptly" : "Go to sign in"}
        </Link>
      </p>
    </Door>
  );
}

function Entry({ label, onChange, ...rest }: { label: string; onChange: (v: string) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, "onChange">) {
  return (
    <Field label={label}>
      <TextInput {...rest} required onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}
