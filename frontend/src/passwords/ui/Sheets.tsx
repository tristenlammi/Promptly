// What lies over the page for one entry: who may use it, a new password, a link that works once.
import { Link2, UserCheck } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { reasonText } from "../core/checkup";
import { changePageUrl, commitPending, dropPending, withPending } from "../core/connections";
import { generateForSite } from "../core/generator";
import { hostOf } from "../core/match";
import { type Item, newBody } from "../core/model";
import { createSend } from "../core/send";
import { andList, linesOf } from "../core/show";
import { totpCode } from "../core/totp";
import { KeyChangedError } from "../core/vault";
import { Button, Callout, errorText, inputClass, Label, Modal, safeHref, SecretRow, SecretText, Spinner, useVault } from "./kit";
import { Face, Tile } from "./parts";
import type { Person } from "./people";

// ---- Who can use it ------------------------------------------------------------------------

/** The people to choose from, with everyone at home as one line when there are a few of them. */
export function useCandidates(): { ready: Person[]; without: Person[]; home: string[] } {
  const { people } = useVault();
  const { refresh } = people;
  // Somebody may have made their vault since the names were last asked for.
  useEffect(() => void refresh(), [refresh]);
  return useMemo(() => {
    const byHome = (a: Person, b: Person) => Number(!!b.home) - Number(!!a.home) || a.username.localeCompare(b.username);
    const ready = people.all.filter((p) => p.has_vault).sort(byHome);
    return { ready, without: people.all.filter((p) => !p.has_vault && p.home), home: ready.filter((p) => p.home).map((p) => p.id) };
  }, [people.all]);
}

/** Before the first thing goes to somebody: whether it's really them. The server hands out the
 *  keys, so only the two people can tell. */
export function SameWords({ person, onDone, onLater, why }: { person: { id: string; username: string }; onDone: () => void; onLater?: () => void; why?: string }) {
  const { vault } = useVault();
  const [words, setWords] = useState<string[] | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    vault.identityWordsFor(person.id).then((w) => live && setWords(w)).catch((e) => live && setProblem(errorText(e)));
    return () => {
      live = false;
    };
  }, [vault, person.id]);
  return (
    <div className="grid gap-4">
      <p>Ask {person.username} to open Family on their screen and read out their safety words. If they're the same as these, it's really {person.username}.{why ? ` ${why}` : ""}</p>
      {problem ? <Callout kind="danger">{problem}</Callout> : words ? <p className="pw-words" data-testid="their-words">{words.join(" ")}</p> : <Spinner label="Looking…" />}
      <div className="grid gap-2">
        <Button
          kind="primary"
          block
          busy={busy}
          disabled={!words?.length}
          onClick={async () => {
            setBusy(true);
            try {
              await vault.markVerified(person.id, words!);
              vault.sync().catch(() => undefined);
              onDone();
            } catch (e) {
              setProblem(errorText(e));
              setBusy(false);
            }
          }}
        >
          They're the same
        </Button>
        {onLater && <Button kind="ghost" block onClick={onLater}>Do this later</Button>}
      </div>
      <p className="ui-small">If they're different, stop. Somebody may be pretending to be {person.username}.</p>
    </div>
  );
}

export function KeyWarning({ error, onUse }: { error: KeyChangedError; onUse: () => Promise<void> }) {
  const { vault } = useVault();
  const [busy, setBusy] = useState(false);
  return (
    <Callout kind="danger">
      <p>{error.username || "This person"}'s keys aren't the ones you saw before. They may have started their vault again, or something may be wrong with the server. Ask them before going on.</p>
      <Button
        small
        className="mt-2"
        busy={busy}
        onClick={async () => {
          setBusy(true);
          await vault.acceptChangedKey(error.userId);
          await onUse();
          setBusy(false);
        }}
      >
        I've asked, use the new keys
      </Button>
    </Callout>
  );
}

/** Sharing one entry, from the sheet or from the faces on it. */
export function useSharing(onMoved?: (id: string) => void) {
  const { vault, bump, people } = useVault();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [changedKey, setChangedKey] = useState<KeyChangedError | null>(null);
  const share = async (item: Item, ids: string[]): Promise<Item | null> => {
    setBusy(true);
    setError("");
    setChangedKey(null);
    try {
      const moved = await vault.shareItem(item.id, ids);
      onMoved?.(moved.id);
      bump();
      await people.refresh();
      return moved;
    } catch (e) {
      if (e instanceof KeyChangedError) setChangedKey(e);
      else setError(errorText(e));
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { share, busy, error, changedKey };
}

/** Somebody was taken off: what that can't do. */
export function ChangeToo({ item, names, onClose, onFix }: { item: Item; names: string[]; onClose: () => void; onFix: () => void }) {
  const login = item.body.kind === "login";
  return (
    <Modal title="Change the password too" onClose={onClose}>
      <div className="grid gap-4">
        <p>{andList(names)} can't open {item.body.title} here any more. But {names.length > 1 ? "they" : names[0]} may have seen the password, or remember it. Only a new one keeps them out.</p>
        <div className="grid gap-2">
          {login && <Button kind="primary" block onClick={onFix}>Change it now</Button>}
          <Button block kind={login ? "ghost" : "primary"} onClick={onClose}>{login ? "Later" : "Okay"}</Button>
        </div>
      </div>
    </Modal>
  );
}

export function ShareSheet({ item, onClose, onMoved, onFix, onOnce }: { item: Item; onClose: () => void; onMoved: (id: string) => void; onFix: (id: string) => void; onOnce: () => void }) {
  const { vault, people, toast } = useVault();
  const { ready, without, home } = useCandidates();
  const before = people.of(item);
  const [on, setOn] = useState<string[]>(() => before.map((p) => p.id));
  const [ask, setAsk] = useState<Person[]>([]);
  const [gone, setGone] = useState<{ names: string[]; id: string } | null>(null);
  const { share, busy, error, changedKey } = useSharing(onMoved);
  const touched = useRef(false);
  // The names come from the server a moment later.
  useEffect(() => {
    if (!touched.current) setOn(before.map((p) => p.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [before.map((p) => p.id).join()]);

  const flip = (ids: string[], to: boolean) => {
    touched.current = true;
    setOn((was) => (to ? [...new Set([...was, ...ids])] : was.filter((x) => !ids.includes(x))));
  };
  const same = on.length === before.length && before.every((p) => on.includes(p.id));
  const nameOf = (id: string) => ready.find((p) => p.id === id)?.username ?? before.find((p) => p.id === id)?.name ?? "them";
  const removed = before.filter((p) => !on.includes(p.id));

  const go = async (checked = false) => {
    const strangers = ready.filter((p) => on.includes(p.id) && !before.some((b) => b.id === p.id) && !vault.isVerified(p.id));
    if (!checked && strangers.length) return setAsk(strangers);
    setAsk([]);
    const moved = await share(item, on);
    if (!moved) return;
    if (removed.length && (item.body.password || item.body.wifiPassword)) return setGone({ names: removed.map((p) => p.name), id: moved.id });
    toast(on.length ? `${item.body.title} shared with ${andList(on.map(nameOf))}` : `Only you can use ${item.body.title} now`);
    onClose();
  };

  if (gone) return <ChangeToo item={item} names={gone.names} onClose={onClose} onFix={() => onFix(gone.id)} />;
  if (ask.length) {
    const next = () => (ask.length > 1 ? setAsk(ask.slice(1)) : void go(true));
    return (
      <Modal title={`Is it really ${ask[0].username}?`} onClose={onClose}>
        <SameWords key={ask[0].id} person={ask[0]} onDone={next} onLater={next} />
        {busy && <Spinner label="Sharing…" />}
      </Modal>
    );
  }
  return (
    <Modal title={`Who can use ${item.body.title}`} onClose={onClose}>
      <div className="grid gap-4">
        {ready.length ? (
          <div className="ui-list" data-testid="share-people">
            {home.length > 1 && <PersonSwitch id="home" name="Everyone at home" on={home.every((h) => on.includes(h))} onChange={(v) => flip(home, v)} />}
            {ready.map((p) => {
              const was = before.find((b) => b.id === p.id);
              return <PersonSwitch key={p.id} id={p.id} name={p.username} detail={was && !was.yes ? "Hasn't said yes to it yet" : undefined} on={on.includes(p.id)} onChange={(v) => flip([p.id], v)} />;
            })}
          </div>
        ) : (
          <Callout>Nobody else on this Promptly has set up Passwords yet. Once they have, you can share this with them here.</Callout>
        )}
        {without.length > 0 && ready.length > 0 && <p className="ui-small">{andList(without.map((p) => p.username))} {without.length > 1 ? "haven't" : "hasn't"} set up Passwords yet.</p>}
        <p className="ui-small">Whoever you add can see and use it on their own devices, with its note, files and earlier passwords. Your server still can't read it. If you take someone off, change the password too: they may remember it.</p>
        {changedKey && <KeyWarning error={changedKey} onUse={() => go(true)} />}
        {error && <Callout kind="danger">{error}</Callout>}
        <div className="grid gap-2">
          {ready.length > 0 && <Button kind="primary" block busy={busy} disabled={same} onClick={() => void go()}>Save</Button>}
          <Button block kind="ghost" onClick={onOnce}><Link2 className="h-4 w-4" /> Send it once to someone else</Button>
        </div>
      </div>
    </Modal>
  );
}

function PersonSwitch({ id, name, detail, on, onChange }: { id: string; name: string; detail?: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={name} className="ui-row" onClick={() => onChange(!on)}>
      {id === "home" ? <span className="grid h-[30px] w-[30px] place-items-center text-[var(--text-muted)]"><UserCheck className="h-5 w-5" /></span> : <Face id={id} name={name} />}
      <span className="min-w-0 flex-1"><span className="ui-row-title block truncate">{name}</span>{detail && <span className="ui-row-second block">{detail}</span>}</span>
      <span className="ui-toggle-track shrink-0" />
    </button>
  );
}

// ---- A link that works once ------------------------------------------------------------------

export function OnceSheet({ item, onClose }: { item: Item; onClose: () => void }) {
  const { vault, platform, bump, copy } = useVault();
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const make = async () => {
    setBusy(true);
    setError("");
    try {
      const url = item.body.urls?.find((u) => u.url)?.url;
      const lines = linesOf(item).filter((l) => l.as !== "code").map((l) => (l.as === "long" ? `${l.label}:\n${l.value}` : `${l.label}: ${l.value}`));
      const sent = await createSend(vault.api, platform.baseUrl, { kind: "text", title: item.body.title, text: [...lines, ...(url ? [`Website: ${url}`] : [])].join("\n") }, { days: 1, views: 1 });
      await vault.saveNew(await vault.personalVaultId(), newBody("send", item.body.title, { notes: sent.link, sendId: sent.id }));
      vault.sync().catch(() => undefined);
      bump();
      setLink(sent.link);
      await copy(sent.link, "Link", true);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Send it once" onClose={onClose}>
      <div className="grid gap-4">
        <p>Anyone with this link can open <b className="font-semibold">{item.body.title}</b> one time, until tomorrow. Then it's gone.</p>
        {link ? (
          <>
            <div className="pw-lines"><p className="break-all px-4 py-3 font-mono text-[13px]" data-testid="send-link">{link}</p></div>
            <Button kind="primary" block onClick={() => void copy(link, "Link", true)}>Copy the link again</Button>
            <p className="ui-small">Send it in a message only they read. Whoever opens it first is the one who sees it.</p>
          </>
        ) : (
          <Button kind="primary" block busy={busy} onClick={() => void make()}>Copy the link</Button>
        )}
        {error && <Callout kind="danger">{error}</Callout>}
      </div>
    </Modal>
  );
}

// ---- A new password, one question at a time ----------------------------------------------------

export function FixSheet({ item, onClose, onFixed }: { item: Item; onClose: () => void; onFixed: (item: Item) => void }) {
  const { vault, bump, copy, toast, check } = useVault();
  const [found] = useState(() => check.list?.find((f) => f.item.id === item.id));
  const now = vault.get(item.id) ?? item;
  const [step, setStep] = useState<1 | 2>(now.body.pendingPassword ? 2 : 1);
  const [pending, setPending] = useState(now.body.pendingPassword ?? "");
  const [error, setError] = useState("");
  const started = useRef(!!now.body.pendingPassword);
  const url = changePageUrl(now.body);
  const href = url ? safeHref(url) : undefined;
  const host = hostOf(now.body.urls?.find((u) => u.url)?.url ?? "")?.replace(/^www\./, "");
  const old = now.body.password ?? "";

  const save = async (change: (b: Item["body"]) => Item["body"]) => {
    await vault.update(item.id, change(vault.get(item.id)!.body));
    vault.sync().catch(() => undefined);
    bump();
  };
  // Saved before anything else happens, so a failed change can't lose it.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const password = generateForSite(host ?? null);
    save((b) => withPending(b, password)).then(() => setPending(password)).catch((e) => setError(errorText(e)));
    // Once, when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finish = async (worked: boolean) => {
    try {
      await save(worked ? commitPending : dropPending);
    } catch (e) {
      return setError(errorText(e));
    }
    if (worked) onFixed(vault.get(item.id)!);
    else {
      toast(`${item.body.title} keeps its old password`);
      onClose();
    }
  };
  // Nothing has been done with the new one yet, so nothing has to wait for an answer.
  const notNow = async () => {
    if (step === 1 && vault.get(item.id)?.body.pendingPassword) {
      await save(({ pendingPassword: _p, ...b }) => b as Item["body"]).catch(() => undefined);
    }
    onClose();
  };

  return (
    <Modal title="New password" onClose={() => void notNow()}>
      <div data-testid="change-flow" className="grid gap-4">
        {step === 1 ? (
          <>
            <div className="flex items-center gap-3">
              <Tile item={item} />
              <div className="min-w-0"><p className="font-semibold">{item.body.title}</p>{found && <p className="ui-small">{reasonText(found)}</p>}</div>
            </div>
            <div className="pw-lines"><div className="pw-line"><span className="pw-line-words"><span className="pw-line-label">New password, already saved here</span><span className="pw-line-value">{pending ? <SecretText text={pending} /> : "…"}</span></span></div></div>
            <p className="ui-small">Sign in there as you do now, find where to change the password, and paste this one.</p>
            <div className="grid gap-2">
              {href ? (
                <a
                  className="ui-btn"
                  data-variant="primary"
                  data-block=""
                  href={pending ? href : undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => {
                    void copy(pending, "New password", true);
                    setStep(2);
                  }}
                >
                  Copy it and open {host}
                </a>
              ) : (
                <Button kind="primary" block disabled={!pending} onClick={() => void copy(pending, "New password", true).then(() => setStep(2))}>Copy it</Button>
              )}
              <Button kind="ghost" block onClick={() => void notNow()}>Not now</Button>
            </div>
          </>
        ) : (
          <>
            <div className="pw-big">
              <Tile item={item} size={56} />
              <h3 className="mt-1">Did {item.body.title} take the new password?</h3>
              <p className="text-[var(--text-muted)]">Both are kept until you say so.</p>
            </div>
            <div className="pw-lines">
              {old && <SecretRow label="The old one" value={old} what="Old password" />}
              <SecretRow label="The new one" value={pending} what="New password" />
            </div>
            <div className="grid gap-2">
              <Button kind="primary" block onClick={() => void finish(true)}>Yes, it's changed</Button>
              <Button kind="ghost" block onClick={() => void finish(false)}>No, keep the old one</Button>
            </div>
          </>
        )}
        {error && <Callout kind="danger">{error}</Callout>}
      </div>
    </Modal>
  );
}

// ---- A folder ------------------------------------------------------------------------------------

export function FolderSheet({ onClose }: { onClose: () => void }) {
  const { vault, bump, go } = useVault();
  const [name, setName] = useState("");
  return (
    <Modal title="New folder" small onClose={onClose}>
      <form
        className="grid gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim()) return;
          const made = await vault.saveNew(await vault.personalVaultId(), newBody("folder", name.trim()));
          vault.sync().catch(() => undefined);
          bump();
          onClose();
          go(`folder/${made.id}`);
        }}
      >
        <Label text="Name"><input className={inputClass} data-autofocus="" aria-label="Folder name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Label>
        <Button kind="primary" type="submit" block disabled={!name.trim()}>Make it</Button>
      </form>
    </Modal>
  );
}

/** The code to copy at this moment. */
export const codeNow = (item: Item): Promise<string> => totpCode(item.body.totp!);
