// How long this browser stays unlocked. Used by the toolbar panel and the vault page's Settings.
import { useEffect, useState } from "react";

import { ToggleRow } from "../../../frontend/src/components/shared/Toggle";
import { APP_BUILD, ext, type LockChoice, type LockWhen } from "./rpc";

const MINUTES: [number, string][] = [
  [1, "After 1 minute"],
  [5, "After 5 minutes"],
  [15, "After 15 minutes"],
  [30, "After 30 minutes"],
  [60, "After 1 hour"],
  [240, "After 4 hours"],
  [720, "After 12 hours"],
];

async function call<T>(m: unknown): Promise<T> {
  const r = (await ext.runtime.sendMessage(m)) as { ok: boolean; r?: T; error?: string };
  if (!r?.ok) throw new Error(r?.error ?? "No answer from the extension");
  return r.r as T;
}

export function LockSetting() {
  const [choice, setChoice] = useState<LockChoice | null>(null);
  const [askingNever, setAskingNever] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    call<LockChoice>({ t: "lockChoice" }).then(setChoice).catch(() => undefined);
  }, []);
  if (!choice) return null;

  const save = async (when: LockWhen, onSleep: boolean) => {
    setError("");
    const before = choice;
    setChoice({ when, onSleep });
    try {
      setChoice(await call<LockChoice>({ t: "setLockChoice", when, onSleep }));
    } catch (e) {
      setChoice(before);
      setError(e instanceof Error ? e.message : "That didn't save.");
    }
  };
  const custom = typeof choice.when === "number" && !MINUTES.some(([m]) => m === choice.when);

  return (
    <div data-testid="lock-choice" className="grid gap-2">
      <div className="ui-list">
        <label className="ui-row flex-wrap">
          <span className="ui-row-title min-w-[7rem] flex-1">{APP_BUILD ? "Lock the vault" : "Lock this browser's vault"}</span>
          <select
            className="ui-field w-auto"
            value={String(choice.when)}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "never") return setAskingNever(true);
              setAskingNever(false);
              void save(v === "browser" ? "browser" : Number(v), choice.onSleep);
            }}
          >
            {custom && <option value={String(choice.when)}>After {String(choice.when)} minutes</option>}
            {MINUTES.map(([m, label]) => (
              <option key={m} value={String(m)}>{label}</option>
            ))}
            <option value="browser">{APP_BUILD ? "Not while Promptly is running" : "When the browser closes"}</option>
            <option value="never">Never</option>
          </select>
        </label>
        {choice.when !== "never" && (
          <ToggleRow title={APP_BUILD ? "Lock with the computer, and when it sleeps" : "Lock when the computer sleeps"} checked={choice.onSleep} onChange={(on) => void save(choice.when, on)} />
        )}
      </div>
      {askingNever && (
        <div role="alert" className="pop-box">
          <p>With Never, the key to your vault stays on this computer. Anyone who can open this browser gets your passwords and can sign in with your passkeys, with no password. So can anything that gets at this computer's files.</p>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setAskingNever(false);
                void save("never", choice.onSleep);
              }}
            >
              Never lock
            </button>
            <button type="button" className="btn-primary" onClick={() => setAskingNever(false)}>Cancel</button>
          </div>
        </div>
      )}
      {choice.when === "never" && <p className="ui-small px-1">Stays open until you lock it yourself, even after a restart.</p>}
      {error && <p role="alert" className="err px-1">{error}</p>}
    </div>
  );
}
