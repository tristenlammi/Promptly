// The check-up: one list, worst first, each login once. It's worked out on this device and runs by
// itself; what's left to do is a minute per login.
import { CopyCheck, Fingerprint, Globe, Hourglass, MailWarning, ScanSearch, Timer, UserSearch } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { ToggleRow } from "../../components/shared/Toggle";
import { expiringSoon, localToday } from "../core/alerts";
import { couldBeBetter, type Finding, reasonText } from "../core/checkup";
import type { TwoFaDirectory } from "../core/health";
import type { Item } from "../core/model";
import { andList } from "../core/show";
import { BreachAlerts } from "./BreachAlerts";
import { MailAlerts, SurvivalPanel } from "./Connections";
import { DuplicatesScreen, useDuplicates } from "./Duplicates";
import { ExpiringSoon, useReminders } from "./ExpiryAlerts";
import { Button, Callout, Modal, safeHref, Spinner, useVault } from "./kit";
import { MailAccounts } from "./MailAccounts";
import { GoRow, Group, Page } from "./Page";
import { dayText, DrawnTick, off, Tile } from "./parts";
import { StrayPanel } from "./Stray";

type Directory = { twofa?: TwoFaDirectory; passkeys?: Record<string, unknown> };
let directory: Directory | null = null;

/** Which sites offer codes and passkeys. The list is the server's own copy, the same for everyone;
 *  what's in the vault is compared with it here. */
export function useBetter() {
  const { vault, platform, version } = useVault();
  const [dir, setDir] = useState<Directory | null>(directory);
  useEffect(() => {
    if (directory) return;
    platform.api
      .directory()
      .then((d) => setDir((directory = { twofa: d.twofa, passkeys: d.passkeys })))
      .catch(() => undefined);
  }, [platform]);
  return useMemo(() => {
    void version;
    return couldBeBetter(vault.allItems().filter((i) => !i.body.archived), dir ?? {});
  }, [vault, version, dir]);
}

/** Lines that fold away when they're done. */
export function useLeaving(list: Finding[]): { f: Finding; gone: boolean }[] {
  const [shown, setShown] = useState<{ f: Finding; gone: boolean }[]>(() => list.map((f) => ({ f, gone: false })));
  useEffect(() => {
    setShown((was) => {
      const left = was.filter((x) => !x.gone && !list.some((f) => f.item.id === x.f.item.id)).map((x) => x.f.item.id);
      if (!left.length) return list.map((f) => ({ f, gone: false }));
      const out: { f: Finding; gone: boolean }[] = list.map((f) => ({ f, gone: false }));
      was.forEach((x, i) => left.includes(x.f.item.id) && out.splice(Math.min(i, out.length), 0, { f: x.f, gone: true }));
      return out;
    });
    const t = setTimeout(() => setShown(list.map((f) => ({ f, gone: false }))), 360);
    return () => clearTimeout(t);
  }, [list]);
  return shown;
}

export function CheckUpPage({ page }: { page: string }) {
  const { wide } = useVault();
  switch (page) {
    case "duplicates":
      return <DuplicatesScreen />;
    case "stray":
      return <Page title="Passwords lying around" parent="check-up" sub="Passwords, keys and codes in plain words in your own Mail, Files and Photos."><StrayPanel /></Page>;
    case "accounts":
      return <Page title="Accounts without a login" parent="check-up"><MailAccounts /></Page>;
    case "leaks":
      return <Page title="Leaks with your email address" parent="check-up"><BreachAlerts /></Page>;
    case "expiring":
      return <Page title="Runs out soon" parent="check-up" sub="Cards, licences and passports that ran out, or will in the next three months."><ExpiringSoon /></Page>;
    case "better":
      return <Better />;
    default:
      return <CheckUp key={wide ? "w" : "p"} />;
  }
}

function CheckUp() {
  const { vault, check, open, go, settings, setSettings, platform, version, bump } = useVault();
  const list = useMemo(() => check.list ?? [], [check.list]);
  const shown = useLeaving(list);
  const better = useBetter();
  const dupes = useDuplicates(vault, version);
  const [passkey, setPasskey] = useState<Item | null>(null);
  const [stray, setStray] = useState<number | undefined>();
  const soon = useMemo(() => {
    void version;
    return expiringSoon(vault.allItems(), localToday()).length;
  }, [vault, version]);
  useEffect(() => {
    void vault.api.request<{ count: number }>("GET", "/stray").then((s) => setStray(s.count)).catch(() => undefined);
  }, [vault]);
  useReminders();
  const first = list[0];
  const empty = !first && !vault.allItems().some((i) => i.body.password);
  if (!check.list) return <Page title="Check-up"><Spinner label="Looking through your vault…" /></Page>;
  const wait = check.running;
  return (
    <Page
      testId="check-up"
      title={first ? `${list.length} ${list.length === 1 ? "password" : "passwords"} to change` : "Check-up"}
      sub={first ? "The worst is first. It takes about a minute each." : undefined}
      action={first && <Button kind="primary" onClick={() => open({ t: "fix", id: first.item.id })} aria-label={`Start with ${first.item.body.title}`}><span>Start<span className="hidden sm:inline"> with {first.item.body.title}</span></span></Button>}
    >
      <MailAlerts onChange={(item) => open({ t: "fix", id: item.id })} />
      {shown.length > 0 ? (
        <ul className="pw-lines" aria-label="Passwords to change">
          {shown.map(({ f, gone }) => (
            <li key={f.item.id} className={`pw-line ${gone ? "pw-leaving" : ""}`} data-testid="to-change-row" {...off(gone)}>
              <button type="button" className="pw-hit" aria-label={`Open ${f.item.body.title}`} onClick={() => go(`item/${f.item.id}`)} />
              <Tile item={f.item} />
              <span className="pw-line-words pl-3"><span className="truncate font-medium">{f.item.body.title}</span><span className="pw-line-label">{f.item.body.pendingPassword ? "A new one is waiting" : reasonText(f)}</span></span>
              <Button className="relative z-[1]" onClick={() => open({ t: "fix", id: f.item.id })}>{f.item.body.pendingPassword ? "Finish" : "Change it"}</Button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="pw-big" data-testid="all-good">
          <DrawnTick />
          <h3>Nothing to change</h3>
          <p className="text-[var(--text-muted)]">{empty ? "Once you've saved some logins, the ones to change are here." : check.at ? "Every password is strong, different, and in no known leak." : "Every password is strong and different."}</p>
        </div>
      )}

      {(better.passkeys.length > 0 || better.codes.length > 0 || better.http.length > 0) && (
        <Group title="Easier and safer, when you have time">
          <div className="ui-list">
            {better.passkeys.length > 0 && <GoRow icon={Fingerprint} title={`${names(better.passkeys)} can use a passkey`} detail="Then there's no password to type or steal" onClick={() => (better.passkeys.length === 1 ? setPasskey(better.passkeys[0]) : go("check-up/better"))} />}
            {better.codes.length > 0 && <GoRow icon={Timer} title={`${names(better.codes.map((c) => c.item))} can ask for a code too`} detail="A second lock on the ones that matter" onClick={() => go("check-up/better")} />}
            {better.http.length > 0 && <GoRow icon={Globe} title={`${names(better.http)} ${better.http.length === 1 ? "has" : "have"} an open address`} detail="Saved with http, so others on the way can read along" onClick={() => go("check-up/better")} />}
          </div>
        </Group>
      )}

      <Group title="Also looked at">
        <div className="ui-list">
          <GoRow icon={CopyCheck} testId="duplicates" title="Saved twice" value={dupes.groups.length || "None"} onClick={() => go("duplicates")} />
          <GoRow icon={ScanSearch} title="Passwords lying around" detail="In your Mail, Files and Photos" value={stray === 0 ? "None" : stray} onClick={() => go("stray")} />
          <GoRow icon={UserSearch} title="Accounts without a login" detail="Sites your email knows and your vault doesn't" onClick={() => go("check-up/accounts")} />
          <GoRow icon={MailWarning} title="Leaks with your email address" onClick={() => go("check-up/leaks")} />
          {soon > 0 && <GoRow icon={Hourglass} title="Runs out soon" value={soon} onClick={() => go("check-up/expiring")} />}
        </div>
      </Group>

      <SurvivalPanel />

      <Group title="How it's checked">
        <div className="ui-list">
          <ToggleRow title="Look for my passwords in known leaks" detail="Sends the first five characters of a scrambled form of each one, never the password" checked={settings.checkLeaks} onChange={(v) => setSettings({ ...settings, checkLeaks: v })} />
          <ToggleRow
            title="Show the number on my Today page"
            detail="Your server gets the count only, never any names"
            checked={settings.healthOptIn}
            onChange={(v) => {
              setSettings({ ...settings, healthOptIn: v });
              if (!v) platform.api.deleteHealth().catch(() => undefined);
              bump();
            }}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 pt-2">
          <p className="ui-small min-w-[12rem] flex-1">
            {wait ? `Looked at ${wait.done} of ${wait.total}` : check.at ? `Checked ${dayText(check.at)}, on this device. New leaks are looked for every day, without sending your passwords anywhere.` : "Checked on this device."}
            {settings.checkLeaks && check.noLeaks && " The list of leaks couldn't be reached just now."}
          </p>
          <Button kind="ghost" busy={!!wait} onClick={() => void check.run(true)}>Check again now</Button>
        </div>
      </Group>
      {passkey && <PasskeySheet item={passkey} onClose={() => setPasskey(null)} />}
    </Page>
  );
}

function names(items: Item[]): string {
  const t = [...new Set(items.map((i) => i.body.title))];
  return t.length > 3 ? `${t.slice(0, 2).join(", ")} and ${t.length - 2} more` : andList(t);
}

function PasskeySheet({ item, onClose }: { item: Item; onClose: () => void }) {
  const href = safeHref(item.body.urls?.find((u) => u.url)?.url ?? "");
  return (
    <Modal title={`A passkey for ${item.body.title}`} onClose={onClose}>
      <div className="grid gap-4">
        <p>Open the site, sign in as you do now, and choose “Add a passkey” in its security settings. Promptly offers to keep it.</p>
        <p className="ui-small">That works on your phone and in Promptly for Windows and Mac.</p>
        {href && <a className="ui-btn" data-variant="primary" data-block="" href={href} target="_blank" rel="noopener noreferrer">Open {item.body.title}</a>}
      </div>
    </Modal>
  );
}

function Better() {
  const { go } = useVault();
  const better = useBetter();
  const [passkey, setPasskey] = useState<Item | null>(null);
  const line = (item: Item, end: React.ReactNode) => (
    <li key={item.id} className="pw-line">
      <button type="button" className="pw-hit" aria-label={`Open ${item.body.title}`} onClick={() => go(`item/${item.id}`)} />
      <Tile item={item} />
      <span className="pw-line-words pl-3"><span className="truncate font-medium">{item.body.title}</span><span className="pw-line-label truncate">{item.body.username}</span></span>
      <span className="relative z-[1]">{end}</span>
    </li>
  );
  return (
    <Page title="Easier and safer" parent="check-up" sub="Nothing here is wrong. These make signing in quicker, or harder for someone else.">
      {better.passkeys.length > 0 && (
        <Group title="Can use a passkey" hint="There's no password to type or steal then.">
          <ul className="pw-lines">{better.passkeys.map((i) => line(i, <Button onClick={() => setPasskey(i)}>How</Button>))}</ul>
        </Group>
      )}
      {better.codes.length > 0 && (
        <Group title="Can ask for a code too" hint="Turn it on at the site, then add the square it shows to the login here.">
          <ul className="pw-lines">
            {better.codes.map(({ item, doc }) => line(item, safeHref(doc ?? "") ? <a className="ui-btn" data-variant="secondary" href={safeHref(doc ?? "")} target="_blank" rel="noopener noreferrer">How</a> : <Button onClick={() => go(`item/${item.id}`)}>Open</Button>))}
          </ul>
        </Group>
      )}
      {better.http.length > 0 && (
        <Group title="Saved with an open address" hint="The address begins with http. If the site also works with https, change it here.">
          <ul className="pw-lines">{better.http.map((i) => line(i, <Button onClick={() => go(`item/${i.id}`)}>Open</Button>))}</ul>
        </Group>
      )}
      {!better.passkeys.length && !better.codes.length && !better.http.length && <Callout>Nothing left here.</Callout>}
      <p className="ui-small px-1">Which sites offer what: 2FA Directory by 2factorauth (2fa.directory) and Passkeys Directory by 2factorauth (passkeys.2fa.directory). Leaks: Have I Been Pwned.</p>
      {passkey && <PasskeySheet item={passkey} onClose={() => setPasskey(null)} />}
    </Page>
  );
}
