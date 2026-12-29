// Check-up: leaks for your email addresses, from Have I Been Pwned.
// The server checks the addresses (opt-in); which of your logins a breach touches is
// worked out here, so the server never learns what's in the vault.
import { useCallback, useEffect, useMemo, useState } from "react";

import { type Breach, type BreachWatch, exposedPasswords, loginsForBreach } from "../core/alerts";
import type { Item } from "../core/model";
import { Button, Callout, errorText, useVault } from "./kit";
import { Tile } from "./parts";

function when(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function Credit() {
  return (
    <p className="ui-small">
      Data from{" "}
      <a className="underline" href="https://haveibeenpwned.com" target="_blank" rel="noreferrer">Have I Been Pwned</a>, licensed{" "}
      <a className="underline" href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>.
    </p>
  );
}

function BreachRow({ breach, items }: { breach: Breach; items: Item[] }) {
  const { go, open } = useVault();
  const logins = useMemo(() => loginsForBreach(breach, items), [breach, items]);
  return (
    <li className="pw-lines" data-testid="breach-row">
      <div className="px-4 py-3">
        <h3 className="ui-heading">{breach.title}</h3>
        <p className="ui-small">{breach.breach_date ? `Leaked ${when(breach.breach_date)}, with ` : ""}{breach.address}</p>
        {breach.data_classes.length > 0 && <p className="ui-small">What got out: {breach.data_classes.join(", ").toLowerCase()}.</p>}
      </div>
      {logins.length > 0 ? (
        logins.map((item) => (
          <div key={item.id} className="pw-line">
            <button type="button" className="pw-hit" aria-label={`Open ${item.body.title}`} onClick={() => go(`item/${item.id}`)} />
            <Tile item={item} />
            <span className="pw-line-words pl-3"><span className="truncate font-medium">{item.body.title}</span></span>
            <Button className="relative z-[1]" kind={exposedPasswords(breach) ? "primary" : "plain"} onClick={() => open({ t: "fix", id: item.id })}>Change password</Button>
          </div>
        ))
      ) : (
        <p className="ui-small px-4 py-3">
          {breach.domain ? `No login for ${breach.domain} in your vault.` : "This leak isn't tied to one website."} If you used that password anywhere else, change it there.
        </p>
      )}
    </li>
  );
}

export function BreachAlerts() {
  const { vault, version, toast } = useVault();
  const [state, setState] = useState<BreachWatch | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => vault.api.request<BreachWatch>("GET", "/breach-watch").then(setState).catch(() => setState(null)), [vault]);
  useEffect(() => {
    void load();
  }, [load]);
  const items = useMemo(() => {
    void version;
    return vault.allItems();
  }, [vault, version]);

  if (!state) return null;
  const turn = async (on: boolean) => {
    setBusy(true);
    setError("");
    try {
      setState(await vault.api.request<BreachWatch>("PUT", "/breach-watch", { on }));
      toast(on ? "On. The first check runs within a few minutes." : "Off, and what was found is forgotten");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (!state.available && !state.on) {
    return (
      <section data-testid="breach-alerts">
                <p className="ui-small">Alerts when your email address shows up in a data leak need your admin to add a Have I Been Pwned key.</p>
      </section>
    );
  }

  const list = state.addresses.map((a) => a.address).join(", ");
  return (
    <section data-testid="breach-alerts" className="grid gap-4">
            {!state.on ? (
        <>
          <p className="ui-small">
            Get told when one of your email addresses turns up in a data leak. Your server sends these addresses to Have I Been Pwned about once a day: {list || "none yet"}. It keeps the names of the leaks each one is in, which your admin could see. Your vault isn't involved.
          </p>
          <Button kind="primary" className="w-fit" disabled={busy || !state.addresses.length} onClick={() => turn(true)}>Tell me about leaks</Button>
        </>
      ) : (
        <>
          <p className="ui-small">
            Watching {list}.{" "}
            {state.addresses.some((a) => a.checked_at)
              ? `Last checked ${when(state.addresses.map((a) => a.checked_at ?? "").sort().slice(-1)[0] || null)}.`
              : "The first check runs within a few minutes."}
          </p>
          {state.breaches.length > 0 ? (
            <ul className="grid gap-3">
              {state.breaches.map((b) => (
                <BreachRow key={`${b.address}/${b.name}`} breach={b} items={items} />
              ))}
            </ul>
          ) : (
            state.addresses.some((a) => a.checked_at) && <Callout>None of your addresses is in a known leak.</Callout>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={busy}
              onClick={async () => {
                try {
                  await vault.api.request("POST", "/breach-watch/check");
                  toast("They'll be checked within ten minutes");
                } catch (e) {
                  setError(errorText(e));
                }
              }}
            >
              Check again soon
            </Button>
            <Button kind="ghost" disabled={busy} onClick={() => turn(false)}>Turn off</Button>
          </div>
        </>
      )}
      {error && <Callout kind="danger">{error}</Callout>}
      <Credit />
    </section>
  );
}
