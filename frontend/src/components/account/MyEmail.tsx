import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { myEmailApi, type MyEmail } from "@/api/backIn";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Field, TextInput } from "@/components/shared/Field";
import { Row } from "@/settings/parts";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

const KEY = ["my-email"] as const;

/** Settings, Passwords and devices: your own email address. It's what gets
 *  you back in when you forget your password, so changing it takes your
 *  password, and a new one counts once you've opened the link sent to it. */
export function MyEmailRow() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: KEY, queryFn: myEmailApi.get });
  const [open, setOpen] = useState<"set" | "remove" | null>(null);
  if (!data) return null;
  const done = (next: MyEmail) => {
    qc.setQueryData(KEY, next);
    setOpen(null);
    // The rest of the app reads it from the account.
    const { user, setUser } = useAuthStore.getState();
    if (user && user.email !== next.email) setUser({ ...user, email: next.email });
  };
  const detail = data.waiting
    ? `Open the link we sent to ${data.waiting}. Then it counts.`
    : data.email || (data.mail ? "None. With one you can get back in when you forget your password." : "None. Good to have for when Promptly can send email.");
  return (
    <>
      <Row at="email" title="Your email address" detail={<span className="[overflow-wrap:anywhere]">{detail}</span>}>
        <span className="flex gap-1">
          {data.email && (
            <Button size="sm" variant="ghost" onClick={() => setOpen("remove")}>
              Remove
            </Button>
          )}
          <Button size="sm" onClick={() => setOpen("set")}>
            {data.email || data.waiting ? "Change" : "Add"}
          </Button>
        </span>
      </Row>
      <SetEmail open={open === "set"} has={!!data.email} mail={data.mail} onClose={() => setOpen(null)} onDone={done} />
      <RemoveEmail open={open === "remove"} email={data.email} onClose={() => setOpen(null)} onDone={done} />
    </>
  );
}

function useSend(onDone: (next: MyEmail) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (run: () => Promise<MyEmail>, words: (m: MyEmail) => string) => {
    setBusy(true);
    setError(null);
    try {
      const next = await run();
      onDone(next);
      toast.success(words(next));
      return true;
    } catch (e) {
      setError(apiErrorMessage(e, "That didn't work. Try again."));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, send };
}

function SetEmail({ open, has, mail, onClose, onDone }: { open: boolean; has: boolean; mail: boolean; onClose: () => void; onDone: (next: MyEmail) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, setError, send } = useSend(onDone);
  const close = () => {
    setEmail("");
    setPassword("");
    setError(null);
    onClose();
  };
  const go = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!email.trim() || !password || busy) return;
    const ok = await send(
      () => myEmailApi.set(email.trim(), password),
      (m) => (m.waiting ? "We sent you a link. Open it, and it counts." : "Saved."),
    );
    if (ok) close();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      size="sm"
      title={has ? "Change your email address" : "Add your email address"}
      description={mail ? "We send it a link, to be sure it's yours." : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!email.trim() || !password} onClick={() => void go()}>
            {mail ? "Send the link" : "Save"}
          </Button>
        </>
      }
    >
      <form onSubmit={(e) => void go(e)} className="flex flex-col gap-4">
        <Field label={has ? "The new one" : "Email address"}>
          <TextInput type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" maxLength={255} />
        </Field>
        <Field label="Your Promptly password" error={error}>
          <TextInput type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" aria-invalid={!!error || undefined} />
        </Field>
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}

function RemoveEmail({ open, email, onClose, onDone }: { open: boolean; email: string; onClose: () => void; onDone: (next: MyEmail) => void }) {
  const [password, setPassword] = useState("");
  const { busy, error, setError, send } = useSend(onDone);
  const close = () => {
    setPassword("");
    setError(null);
    onClose();
  };
  const go = async (e?: FormEvent) => {
    e?.preventDefault();
    if (password && !busy && (await send(() => myEmailApi.remove(password), () => "Removed."))) close();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      size="sm"
      title="Remove your email address?"
      description={`Promptly forgets ${email}. If you forget your password, you'll need another device or somebody's help to get back in.`}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="danger" loading={busy} disabled={!password} onClick={() => void go()}>
            Remove
          </Button>
        </>
      }
    >
      <form onSubmit={(e) => void go(e)}>
        <Field label="Your Promptly password" error={error}>
          <TextInput type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" aria-invalid={!!error || undefined} />
        </Field>
      </form>
    </Dialog>
  );
}
