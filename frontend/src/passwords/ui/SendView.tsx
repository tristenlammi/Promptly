// The public page that opens a Send. No account, no vault, and nothing is fetched
// until the person asks, so a link preview can't use up a view.
import { Check, Copy, Download } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { ApiError, VaultApi } from "../core/api";
import { fromB64u } from "../core/bytes";
import { openSend, parseSendLink, sendMeta, type SendMetaOut, type SendPayload } from "../core/send";
import { Button, Callout, inputClass, Label, Spinner } from "./kit";
import { LockTile } from "./Unlock";

export function SendView() {
  const link = useMemo(() => parseSendLink(location.pathname, location.hash), []);
  const api = useMemo(() => new VaultApi(location.origin, async () => null), []);
  const [meta, setMeta] = useState<SendMetaOut | null>(null);
  const [gone, setGone] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [opened, setOpened] = useState<{ payload: SendPayload; viewsLeft: number | null } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!link) return;
    sendMeta(api, link.id).then(setMeta).catch(() => setGone(true));
  }, [api, link]);

  const open = async () => {
    if (!link || !meta) return;
    setBusy(true);
    setError("");
    try {
      setOpened(await openSend(api, link.id, link.key, meta, password));
      // Opened: the key has no reason to stay in the address bar or the history. Before
      // this, a reload has to keep working.
      history.replaceState(null, "", location.pathname);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setGone(true);
      else if (e instanceof ApiError && e.status === 403) setError("That password isn't right.");
      else if (e instanceof ApiError && e.status === 429) setError("Too many tries. Try again later.");
      else setError("It couldn't be opened. Part of the link may be missing.");
    } finally {
      setBusy(false);
    }
  };

  const save = (p: Extract<SendPayload, { kind: "file" }>) => {
    // Always a download: a sent file never runs on this page.
    const url = URL.createObjectURL(new Blob([fromB64u(p.data) as BlobPart], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = p.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  const title = !link || gone ? "This link doesn't open" : opened ? opened.payload.title || "Here it is" : "Something was sent to you";
  let body;
  if (!link) body = <Callout kind="danger">This link is incomplete. Ask whoever sent it for the whole thing.</Callout>;
  else if (gone) body = <Callout>It's used up, or its time has passed. Ask whoever sent it for another.</Callout>;
  else if (opened) {
    const p = opened.payload;
    body = (
      <div className="grid gap-4">
        {p.kind === "text" ? (
          <>
            <pre data-testid="send-text" className="pw-words select-all whitespace-pre-wrap break-words font-mono !text-[15px]">{p.text}</pre>
            <Button
              kind="primary"
              block
              onClick={async () => {
                await navigator.clipboard.writeText(p.text);
                setCopied(true);
              }}
            >
              {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? "Copied" : "Copy it"}
            </Button>
          </>
        ) : (
          <Button kind="primary" block onClick={() => save(p)}><Download className="h-4 w-4" /> Save {p.name}</Button>
        )}
        <p className="ui-small text-center">
          Keep it somewhere safe.
          {opened.viewsLeft === 0 ? " That was the last time this link opens." : ""}
        </p>
      </div>
    );
  } else if (!meta) body = <Spinner label="Checking the link…" />;
  else {
    body = (
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void open();
        }}
      >
        <p className="text-center">It's locked, and only this link opens it. It may work just once, so open it when you're ready to use it.</p>
        {meta.has_password && (
          <Label text="Password" hint="Whoever sent this should have told you it another way.">
            <input className={inputClass} type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Label>
        )}
        {error && <Callout kind="danger">{error}</Callout>}
        <Button kind="primary" type="submit" block busy={busy} disabled={meta.has_password && !password}>Open</Button>
      </form>
    );
  }

  return (
    <main className="pw-lock">
      <div className="pw-setup">
        <LockTile />
        <h1 className="pw-h">{title}</h1>
        <div className="pw-setup-step">{body}</div>
      </div>
    </main>
  );
}
