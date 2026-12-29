// What needs a look now, one at a time and the most serious first. Everything else waits in its
// own place, so opening the vault to copy a password stays just that.
import { type ReactNode, useCallback, useEffect, useState } from "react";

import type { HelpAsked } from "../core/vault";
import { BackInWarning, type BackIn } from "./BackIn";
import { Button, type Draft, useVault } from "./kit";

type SurvivalOut = { is_admin: boolean; kit_confirmed: boolean; kit_confirmed_at: string | null };
const RECOVERY_CHECK_DAYS = 182;

export function recoveryDue(kitAt: string | null | undefined, checked: string | null): boolean {
  const times = [kitAt, checked].filter(Boolean).map((t) => new Date(t as string).getTime());
  if (!times.length) return false;
  return Date.now() - Math.max(...times) > RECOVERY_CHECK_DAYS * 86_400_000;
}

export function Notice({ kind, id, children, action, onLater, later = "Not now" }: { kind?: "warn" | "danger"; id?: string; children: ReactNode; action?: { label: string; run: () => void }; onLater?: () => void; later?: string }) {
  return (
    <div className="pw-notice" data-kind={kind} role={kind === "danger" ? "alert" : "status"}>
      <span data-testid={id}>{children}</span>
      <span className="flex gap-1">
        {onLater && <Button kind="ghost" onClick={onLater}>{later}</Button>}
        {action && <Button onClick={action.run}>{action.label}</Button>}
      </span>
    </div>
  );
}

type Props = {
  offline: boolean;
  rollback: boolean;
  backIn: BackIn;
  helpAsked: HelpAsked[];
  draft: Draft | null;
  onDraft: (carryOn: boolean) => void;
  onNeedKit: () => void;
  onRetry: () => void;
  at: string;
};

export function Notices({ offline, rollback, backIn, helpAsked, draft, onDraft, onNeedKit, onRetry, at }: Props) {
  const { vault, version, go, people } = useVault();
  const [kitAt, setKitAt] = useState<string | null>(null);
  const [checked, setChecked] = useState<string | null>(null);
  const [requests, setRequests] = useState<string[]>([]);
  const [told, setTold] = useState(true);
  const [wanted, setWanted] = useState(false);
  const [weak, setWeak] = useState(false);

  const check = useCallback(async () => {
    try {
      const s = await vault.api.request<SurvivalOut>("GET", "/survival");
      if (!s.kit_confirmed) onNeedKit();
      setKitAt(s.kit_confirmed_at);
      setRequests((await vault.api.deviceRequests()).map((r) => r.name));
    } catch {
      /* offline: that has a line of its own */
    }
  }, [vault, onNeedKit]);
  useEffect(() => {
    void check();
    const t = setInterval(check, 60_000);
    return () => clearInterval(t);
  }, [check]);
  useEffect(() => {
    let live = true;
    const m = <T,>(k: string) => vault.store.getMeta<T>(k);
    void Promise.all([m<boolean>("join_told"), m<boolean>("join_wanted"), m<boolean>("join_later"), m<boolean>("weak_password"), m<boolean>("weak_later"), m<string>("recovery_checked")]).then(([t, w, l, weakNow, weakLater, lately]) => {
      if (!live) return;
      setChecked(lately ?? null);
      setTold(t !== false);
      setWanted(!!w && !l);
      setWeak(!!weakNow && !weakLater);
    });
    return () => {
      live = false;
    };
  }, [vault, version, at]);

  const heard = () => {
    setTold(true);
    void vault.store.setMeta("join_told", true);
  };
  const changed = [...vault.keyChanges.values()];
  const help = helpAsked[0];
  const invited = people.invited[0];

  // The one from this device is on its lock screen; here it's somebody who opened with the password after all.
  if (backIn.state?.request) return <BackInWarning request={backIn.state.request} onStop={backIn.stop} />;
  if (rollback) return <Notice kind="danger">The server is showing an older copy of a vault than this device has seen. That can mean a restored backup, or something worse. Nothing was overwritten here.</Notice>;
  if (help && at !== "family") return <Notice kind="warn" id="help-notice" action={{ label: "Look", run: () => go("family") }}>{help.owner} asked you to help them back into their vault.</Notice>;
  if (requests.length && at !== "settings/devices") return <Notice kind="warn" id="request-notice" action={{ label: "Look", run: () => go("devices") }}>A new device, {requests[0]}, wants to join your vault.</Notice>;
  if (changed.length && at !== "family") return <Notice kind="warn" action={{ label: "Look", run: () => go("family") }}>{changed[0].username || "Someone"}'s keys changed, so what they shared with you won't open.</Notice>;
  if (offline && at !== "vault") return <Notice id="offline" action={{ label: "Try again", run: onRetry }}>Your server can't be reached. Everything here still works, and changes go along later.</Notice>;
  // The rest can wait until they're back at the list.
  if (at !== "vault") return null;
  if (draft) return <Notice id="draft-notice" action={{ label: "Carry on", run: () => onDraft(true) }} onLater={() => onDraft(false)} later="Throw away">You weren't done {draft.id ? "changing" : "adding"} {draft.body.title || "something"} when the vault locked.</Notice>;
  if (invited) return <Notice id="invite-notice" action={{ label: "Look", run: () => go("family") }}>{people.invited.length > 1 ? `${people.invited.length} people` : people.all.find((p) => p.id === people.invited[0].grantedBy)?.username ?? "Someone"} would like to share with you.</Notice>;
  if (offline) return <Notice id="offline" action={{ label: "Try again", run: onRetry }}>Your server can't be reached. Everything here still works, and changes go along later.</Notice>;
  if (weak) return <Notice kind="warn" id="weak-notice" action={{ label: "Change it", run: () => go("settings/password") }} onLater={() => { setWeak(false); void vault.store.setMeta("weak_later", true); }}>Your vault password is easy to guess, and it guards everything here.</Notice>;
  if (!told) return <Notice id="join-notice" action={{ label: "See the setting", run: () => { heard(); go("devices"); } }} onLater={heard} later="Fine">A new phone or computer now needs only your vault password.</Notice>;
  if (wanted) return <Notice id="join-wanted" action={{ label: "Type it", run: () => go("devices") }} onLater={() => { setWanted(false); void vault.store.setMeta("join_later", true); }}>A new device can't be added with only your vault password yet. Type it once to allow that.</Notice>;
  if (recoveryDue(kitAt, checked)) return <Notice action={{ label: "Check", run: () => go("settings/backin") }}>Do you still have your recovery sheet?</Notice>;
  return null;
}
