// /passwords/connect?code=…: a device asking to be tied to this account.
import { useEffect, useState } from "react";

import type { VaultApi } from "../core/api";
import { Button, Callout, errorText, Spinner } from "./kit";
import { DrawnTick } from "./parts";
import { LockTile } from "./Unlock";

export function ConnectScreen({ api, code }: { api: VaultApi; code: string }) {
  const [info, setInfo] = useState<{ name: string; platform: string; scopes: string[] } | null>(null);
  const [state, setState] = useState<"loading" | "ask" | "done" | "denied" | "bad">("loading");
  const [error, setError] = useState("");
  useEffect(() => {
    api.connectInfo(code).then(
      (i) => {
        setInfo(i);
        setState("ask");
      },
      () => setState("bad"),
    );
  }, [api, code]);
  const approve = async () => {
    try {
      await api.connectApprove(code);
      setState("done");
    } catch (e) {
      setError(errorText(e));
    }
  };
  const deny = async () => {
    await api.connectDeny(code);
    setState("denied");
  };
  return (
    <main className="pw-lock">
      <div className="pw-setup">
        {state === "done" ? <DrawnTick /> : <LockTile />}
        <h1 className="pw-h">{state === "done" ? "Connected" : "Connect a device"}</h1>
        <div className="pw-setup-step grid gap-4">
          {state === "loading" && <Spinner label="Checking that code…" />}
          {state === "bad" && <Callout kind="danger">That code isn't valid any more. Start again from the device.</Callout>}
          {state === "ask" && info && (
            <>
              <p><strong className="font-semibold">{info.name}</strong> wants to connect to your Promptly as a {info.platform} device. The code on it should say <code className="font-mono">{code}</code>.</p>
              <p className="ui-small">This doesn't open your vault. The device still asks for your vault password.</p>
              {error && <Callout kind="danger">{error}</Callout>}
              <div className="grid gap-2">
                <Button kind="primary" block onClick={() => void approve()}>Connect</Button>
                <Button kind="ghost" block onClick={() => void deny()}>Don't connect</Button>
              </div>
            </>
          )}
          {state === "done" && <p className="text-center">You can close this and go back to the device.</p>}
          {state === "denied" && <Callout>Not connected.</Callout>}
        </div>
      </div>
    </main>
  );
}
