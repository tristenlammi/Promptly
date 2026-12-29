// Family: who shares what with you, your trusted person, and the shared vaults behind it. Whoever
// you share with is chosen from the people on this Promptly. Their keys come from the server, so
// safety words are compared to be sure it's really them.
import { ChevronDown, ChevronRight, Plus, ShieldCheck, UserPlus } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";

import { confirm } from "../../components/shared/ConfirmDialog";
import { type MenuItem, MenuButton } from "../../components/shared/Menu";
import type { MemberOut } from "../core/api";
import type { Item } from "../core/model";
import { andList } from "../core/show";
import { type EmergencyOut, type HelpAsked, KeyChangedError, type VaultInfo } from "../core/vault";
import { momentText } from "./BackIn";
import { VaultIconsToggle } from "./Connections";
import { Button, Callout, errorText, inputClass, Label, Modal, Spinner, useVault } from "./kit";
import { GoRow, Group, Page } from "./Page";
import { Face, Tile } from "./parts";
import type { Person } from "./people";
import { KeyWarning, SameWords, useCandidates } from "./Sheets";

const ROLE_TEXT: Record<string, string> = { view: "Can look", fill: "Can fill it in, not see it", edit: "Can change things", manage: "Can manage it" };
const SHOWN = 6;

type Props = { page: string; arg: string; helpAsked: HelpAsked[]; onHelped: () => void };

export function FamilyPage({ page, arg, helpAsked, onHelped }: Props) {
  if (page === "vault") return <VaultPage id={arg} />;
  if (page === "trusted") return <TrustedPage />;
  return <Family helpAsked={helpAsked} onHelped={onHelped} />;
}

/** The trusted persons, on both sides. */
function useTrusted() {
  const { vault, version } = useVault();
  const [rows, setRows] = useState<EmergencyOut[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      setRows(await vault.trustedList());
      setError("");
    } catch (e) {
      setError(errorText(e));
    }
  }, [vault]);
  useEffect(() => {
    void load();
  }, [load, version]);
  return { mine: (rows ?? []).filter((r) => r.grantor_id === vault.userId), theirs: (rows ?? []).filter((r) => r.grantee_id === vault.userId), loaded: !!rows, error, load };
}

function Family({ helpAsked, onHelped }: { helpAsked: HelpAsked[]; onHelped: () => void }) {
  const { vault, version, bump, go, people } = useVault();
  const [myWords, setMyWords] = useState<string[]>([]);
  const [person, setPerson] = useState<Person | null>(null);
  const [adding, setAdding] = useState(false);
  const [everyone, setEveryone] = useState(false);
  const [making, setMaking] = useState<string | null>(null);
  const trusted = useTrusted();
  const { ready, without } = useCandidates();

  // A sync changes the version, so syncing on every version would never stop.
  const { refresh } = people;
  useEffect(() => {
    void vault.sync().catch(() => undefined).then(() => refresh());
    void vault.myIdentityWords().then(setMyWords).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vault]);

  const items = useMemo(() => {
    void version;
    return vault.allItems().filter((i) => !i.body.archived);
  }, [vault, version]);
  const shared = people.vaults.filter((v) => v.kind === "shared");
  const count = (id: string) => items.filter((i) => people.of(i).some((m) => m.id === id)).length;
  // Whoever something is shared with comes first; within that the order they came in.
  const listed = ready.filter((p) => p.home || count(p.id) > 0 || trusted.mine.some((t) => t.grantee_id === p.id)).sort((a, b) => Number(count(b.id) > 0) - Number(count(a.id) > 0));
  const groups = shared
    .map((v) => ({ v, name: people.nameOf(v.id), items: items.filter((i) => i.vaultId === v.id) }))
    // Made for sharing one login and empty again: nothing to see there. Shut because of new keys: KeyChanges says so.
    .filter((g) => (g.items.length > 0 || !vault.isDirect(g.v.id)) && !vault.keyChanges.has(g.v.id))
    .sort((a, b) => Number(b.name === "Everyone at home") - Number(a.name === "Everyone at home") || a.name.localeCompare(b.name));
  const helper = (id: string) => trusted.mine.some((t) => t.grantee_id === id && t.state === "ready");

  return (
    <Page title="Family" testId="family" action={<Button onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add someone</Button>}>
      {helpAsked.map((h) => <HelpCard key={h.id} ask={h} onDone={onHelped} />)}
      <KeyChanges />
      {people.invited.map((v) => <Invitation key={v.id} v={v} />)}
      {trusted.theirs.filter((t) => t.state === "invited").map((t) => <TrustInvitation key={t.id} row={t} onDone={trusted.load} />)}

      {listed.length > 0 ? (
        <div className="ui-list" data-testid="family-people">
          {(everyone || listed.length <= SHOWN + 2 ? listed : listed.slice(0, SHOWN)).map((p) => {
            const n = count(p.id);
            return (
              <button key={p.id} type="button" className="ui-row" data-two="" onClick={() => setPerson(p)}>
                <Face id={p.id} name={p.username} size={36} />
                <span className="min-w-0 flex-1">
                  <span className="ui-row-title block truncate">{p.username}</span>
                  <span className="ui-row-second block">{n ? `${n} shared with ${p.username}` : "Nothing shared yet"}</span>
                </span>
                <span className="ui-row-right">{helper(p.id) && "Trusted person"}<ChevronRight className="h-4 w-4" /></span>
              </button>
            );
          })}
          {!everyone && listed.length > SHOWN + 2 && (
            <button type="button" className="ui-row" onClick={() => setEveryone(true)}>
              <span className="ui-row-title flex-1">Show all {listed.length} people</span>
              <ChevronDown className="h-4 w-4 text-[var(--text-muted)]" />
            </button>
          )}
        </div>
      ) : (
        <Callout>{ready.length || without.length ? "Share a login with somebody here: open it and tap their face." : "Nobody else here has set up Passwords yet. Once they have, you can share a login with a tap."}</Callout>
      )}
      {without.length > 0 && <p className="ui-small -mt-3 px-1">{notYet(without)}</p>}

      {groups.map((g) => <SharedGroup key={g.v.id} {...g} />)}

      <Group>
        <div className="ui-list">
          <GoRow
            icon={ShieldCheck}
            title="Trusted person"
            detail="Helps you back in if you forget your vault password"
            value={trusted.loaded ? trusted.mine.find((t) => t.state === "ready")?.grantee ?? (trusted.mine.length ? "Not done yet" : "Nobody yet") : undefined}
            onClick={() => go("family/trusted")}
          />
          <GoRow icon={Plus} testId="family-offer" title="New shared vault" detail="A place of its own for a lot of things, with who may do what" onClick={() => setMaking(shared.some((v) => !vault.isDirect(v.id)) ? "" : "Family")} />
        </div>
      </Group>

      <Group title="Your safety words" hint="Somebody sharing with you for the first time sees these too. Read them out: the same words mean it's really you.">
        <p className="pw-words" data-testid="my-words">{myWords.join(" ")}</p>
      </Group>

      {adding && <AddSomeone onClose={() => setAdding(false)} />}
      {person && <PersonSheet person={person} helps={helper(person.id)} onClose={() => setPerson(null)} />}
      {making !== null && (
        <NewVault
          initial={making}
          onClose={() => setMaking(null)}
          onMade={async (name) => {
            const id = await vault.createSharedVault(name);
            bump();
            setMaking(null);
            go(`family/vault/${id}`);
          }}
        />
      )}
    </Page>
  );
}

/** Everything the same people can use, under one name. */
function SharedGroup({ v, name, items }: { v: VaultInfo; name: string; items: Item[] }) {
  const { vault, go } = useVault();
  const named = !vault.isDirect(v.id);
  const title = named || name === "Everyone at home" ? name : `With ${name}`;
  return (
    <section data-testid="shared-group">
      <div className="flex items-center justify-between pb-1">
        <h2 className="pw-h3 min-w-0 !pb-0 truncate">{title}</h2>
        {named && <Button kind="ghost" onClick={() => go(`family/vault/${v.id}`)}>Who can use it</Button>}
      </div>
      {items.length ? (
        <ul className="pw-lines">
          {items.slice(0, SHOWN).map((i) => (
            <li key={i.id} className="pw-line" data-low="">
              <button type="button" className="pw-hit" aria-label={`Open ${i.body.title}`} onClick={() => go(`item/${i.id}`)} />
              <Tile item={i} size={34} />
              <span className="pw-line-words pl-3"><span className="truncate font-medium">{i.body.title}</span></span>
              <ChevronRight className="mr-2 h-4 w-4 text-[var(--text-muted)]" aria-hidden />
            </li>
          ))}
          {items.length > SHOWN && (
            <li><button type="button" className="ui-row" onClick={() => go(`vault/${v.id}`)}><span className="min-w-0 flex-1 pl-1 text-[var(--text-muted)]">All {items.length}</span></button></li>
          )}
        </ul>
      ) : (
        <Callout>Nothing in it yet. Add something and choose {name} under More choices.</Callout>
      )}
    </section>
  );
}

/** Said with names while they can be read at a glance. */
const notYet = (who: { username: string }[]) => `${who.length > 5 ? `${who.length} people here` : andList(who.map((p) => p.username))} ${who.length > 1 ? "haven't" : "hasn't"} set up Passwords yet.`;

function AddSomeone({ onClose }: { onClose: () => void }) {
  const { vault, toast, go } = useVault();
  const { ready, without } = useCandidates();
  const [who, setWho] = useState<Person | null>(null);
  if (who) {
    return (
      <Modal title={`Is it really ${who.username}?`} onClose={onClose}>
        <SameWords
          person={who}
          onDone={() => {
            toast(`Good. Open a login and tap ${who.username} to share it`, "ok", { label: "My vault", run: () => go("all") });
            onClose();
          }}
          onLater={onClose}
        />
      </Modal>
    );
  }
  return (
    <Modal title="Add someone" onClose={onClose}>
      <div className="grid gap-4">
        <p>People with an account on your Promptly who have set up Passwords.</p>
        {ready.length ? (
          <div className="ui-list" data-testid="add-people">
            {ready.map((p) => (
              <button key={p.id} type="button" className="ui-row" onClick={() => setWho(p)}>
                <Face id={p.id} name={p.username} />
                <span className="ui-row-title min-w-0 flex-1 truncate">{p.username}</span>
                <span className="ui-row-right">{vault.isVerified(p.id) && "Checked"}<ChevronRight className="h-4 w-4" /></span>
              </button>
            ))}
          </div>
        ) : (
          <Callout>Nobody yet. Ask them to open Passwords in their Promptly once and choose a vault password.</Callout>
        )}
        {without.length > 0 && <p className="ui-small">{notYet(without)}</p>}
      </div>
    </Modal>
  );
}

function PersonSheet({ person, helps, onClose }: { person: Person; helps: boolean; onClose: () => void }) {
  const { vault, version, people, go } = useVault();
  const [words, setWords] = useState(false);
  const items = useMemo(() => {
    void version;
    return vault.allItems().filter((i) => !i.body.archived && people.of(i).some((m) => m.id === person.id));
  }, [vault, version, people, person.id]);
  if (words) {
    return (
      <Modal title={`Is it really ${person.username}?`} onClose={onClose} onBack={() => { setWords(false); return false; }}>
        <SameWords person={person} onDone={() => setWords(false)} />
      </Modal>
    );
  }
  return (
    <Modal title={person.username} onClose={onClose}>
      <div className="grid gap-4">
        {items.length ? (
          <ul className="pw-lines max-h-[45vh] !overflow-y-auto">
            {items.map((i) => (
              <li key={i.id} className="pw-line" data-low="">
                <button type="button" className="pw-hit" aria-label={`Open ${i.body.title}`} onClick={() => { onClose(); go(`item/${i.id}`); }} />
                <Tile item={i} size={34} />
                <span className="pw-line-words pl-3"><span className="truncate font-medium">{i.body.title}</span></span>
              </li>
            ))}
          </ul>
        ) : (
          <p>Nothing shared yet. Open a login and tap {person.username} on it.</p>
        )}
        <div className="ui-list">
          <GoRow title="Safety words" value={vault.isVerified(person.id) ? "Checked" : "Not checked yet"} onClick={() => setWords(true)} />
          <GoRow title={helps ? "Your trusted person" : "Make them my trusted person"} detail={helps ? undefined : "Can help you back in, and never sees your vault"} onClick={() => { onClose(); go("family/trusted"); }} />
        </div>
      </div>
    </Modal>
  );
}

// ---- What others would like ---------------------------------------------------------------------

function Card({ testId, face, title, children, kind }: { testId?: string; face?: ReactNode; title: ReactNode; children: ReactNode; kind?: "warn" | "danger" }) {
  return (
    <section data-testid={testId} data-kind={kind} className="pw-asked">
      <div className="flex items-center gap-3">{face}<h2 className="ui-heading min-w-0">{title}</h2></div>
      {children}
    </section>
  );
}

function Invitation({ v }: { v: VaultInfo }) {
  const { vault, toast, bump, people } = useVault();
  const [from, setFrom] = useState<{ username: string; words: string[]; twin: boolean; changed: boolean } | null>(null);
  const [words, setWords] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (v.grantedBy) void vault.inviterInfo(v.grantedBy).then(setFrom).catch(() => undefined);
  }, [vault, v.grantedBy]);
  const odd = !!from && (from.twin || from.changed);
  const name = from?.username || "Someone";
  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      toast(done);
      bump();
      await people.refresh();
    } catch (e) {
      toast(errorText(e), "err");
    } finally {
      setBusy(false);
    }
  };
  const accept = () => act(async () => {
    if (odd && v.grantedBy) await vault.acceptChangedKey(v.grantedBy);
    await vault.acceptVault(v.id);
  }, `What ${name} shares with you is in your vault`);
  return (
    <Card testId="invitation" face={v.grantedBy && <Face id={v.grantedBy} name={name} size={36} />} title={`${name} would like to share with you`} kind={odd ? "danger" : undefined}>
      {odd ? <p>You know somebody called {name} already, with other keys. This may not be who it says. Ask {name} yourself before you say yes.</p> : <p>Say yes once, and whatever {name} shares with you shows up by itself.</p>}
      {words && from && (
        <>
          <p>Ask {name} to open Family on their screen and read out their safety words. They should be:</p>
          <p className="pw-words" data-testid="their-words">{from.words.join(" ")}</p>
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button kind="primary" busy={busy} disabled={!from} onClick={() => void accept()}>{odd ? "I've asked, say yes" : "Yes"}</Button>
        <Button disabled={busy} onClick={() => void act(async () => { await vault.api.leaveVault(v.id); await vault.sync(); }, "You said no")}>No</Button>
        {from && !words && <Button kind="ghost" onClick={() => setWords(true)}>Is it really {name}?</Button>}
      </div>
    </Card>
  );
}

/** Someone who shared with you has new keys. What they shared stays shut until you've looked. */
function KeyChanges() {
  const { vault, bump, people } = useVault();
  const changed = [...vault.keyChanges.entries()];
  if (!changed.length) return null;
  return (
    <div data-testid="key-changes" className="grid gap-3">
      {changed.map(([vaultId, e]) => (
        <KeyWarning
          key={vaultId}
          error={e}
          onUse={async () => {
            await vault.reload();
            await vault.sync().catch(() => undefined);
            bump();
            await people.refresh();
          }}
        />
      ))}
    </div>
  );
}

// ---- Helping someone back in ---------------------------------------------------------------------

/** On the trusted person's side. Nothing of the other's vault is here, or ever comes here. */
function HelpCard({ ask: h, onDone }: { ask: HelpAsked; onDone: () => void }) {
  const { vault, toast } = useVault();
  const [comparing, setComparing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      setComparing(false);
      toast(done);
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  if (h.state === "given") {
    return (
      <Card testId="help-given" face={<Face id={h.owner_id} name={h.owner} size={36} />} title={`${h.owner} can choose a new vault password now`}>
        <p>You're done. You never saw anything of {h.owner}'s vault.</p>
      </Card>
    );
  }
  const refuse = () => run(() => vault.refuseHelp(h.id), `${h.owner} isn't let in`);
  return (
    <Card testId="help-asked" face={<Face id={h.owner_id} name={h.owner} size={36} />} title={`${h.owner} asks you to help them back in`} kind="warn">
      <p>
        From {h.device_name || "a device"}. Call {h.owner} and ask whether it was really them. If it wasn't, say no.{" "}
        {h.over ? "The wait is over." : `You can let them in ${momentText(h.opensAt)}.`}
      </p>
      {h.heardLate && <p className="font-medium">This device only heard of it now, though it was asked days ago. Be extra sure that it's {h.owner}.</p>}
      {!h.known && <Callout kind="danger">You haven't said on this device that you'd help {h.owner}, so it can't.</Callout>}
      {error && !comparing && <Callout kind="danger">{error}</Callout>}
      <div className="flex flex-wrap gap-2">
        {h.over && h.known && <Button kind="primary" disabled={busy} onClick={() => setComparing(true)}>I'm talking to {h.owner}</Button>}
        <Button kind="danger" disabled={busy} onClick={() => void refuse()}>No, stop this</Button>
      </div>
      {comparing && (
        <Modal title={`Does ${h.owner} see these words?`} onClose={() => setComparing(false)}>
          <div className="grid gap-4">
            <p>Ask {h.owner} to read out the words on their screen, on the phone or beside you. A message isn't enough: somebody else could have written it.</p>
            <p className="pw-words" data-testid="help-words">{h.words.join(" ")}</p>
            {error && <Callout kind="danger">{error}</Callout>}
            <div className="grid gap-2">
              <Button kind="primary" block busy={busy} onClick={() => void run(() => vault.giveHelp(h.id, h.words), `${h.owner} can choose a new vault password now`)}>They're the same, let {h.owner} in</Button>
              <Button kind="danger" block disabled={busy} onClick={() => void refuse()}>They're different, stop it</Button>
            </div>
          </div>
        </Modal>
      )}
    </Card>
  );
}

function TrustInvitation({ row, onDone }: { row: EmergencyOut; onDone: () => Promise<void> }) {
  const { vault, toast } = useVault();
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState<KeyChangedError | null>(null);
  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setChanged(null);
    try {
      await fn();
      toast(done);
      await onDone();
    } catch (e) {
      if (e instanceof KeyChangedError) setChanged(e);
      else toast(errorText(e), "err");
    } finally {
      setBusy(false);
    }
  };
  const yes = () => act(() => vault.trustedAccept(row), `You're ${row.grantor}'s trusted person`);
  return (
    <Card testId="trust-invitation" face={<Face id={row.grantor_id} name={row.grantor} size={36} />} title={`${row.grantor} would like you as their trusted person`}>
      <p>If {row.grantor} forgets their vault password, you help them choose a new one. You never see anything in their vault, and there's nothing to do now but say yes.</p>
      {changed && <KeyWarning error={changed} onUse={yes} />}
      <div className="flex flex-wrap gap-2">
        <Button kind="primary" busy={busy} onClick={() => void yes()}>Yes</Button>
        <Button disabled={busy} onClick={() => void act(() => vault.trustedEnd(row), "You said no")}>No</Button>
      </div>
    </Card>
  );
}

function TrustedPage() {
  const { vault, toast } = useVault();
  const { mine, theirs, loaded, error, load } = useTrusted();
  const { ready } = useCandidates();
  const [picking, setPicking] = useState(false);
  const [asking, setAsking] = useState<EmergencyOut | null>(null);
  const [changed, setChanged] = useState<KeyChangedError | null>(null);
  const [busy, setBusy] = useState("");
  const free = ready.filter((p) => !mine.some((m) => m.grantee_id === p.id));

  const invite = async (p: Person) => {
    setBusy(p.id);
    setChanged(null);
    try {
      await vault.trustedInvite(p.id);
      setPicking(false);
      toast(`${p.username} has been asked`);
      await load();
    } catch (e) {
      if (e instanceof KeyChangedError) setChanged(e);
      else toast(errorText(e), "err");
    } finally {
      setBusy("");
    }
  };
  const end = async (r: EmergencyOut) => {
    const me = r.grantor_id === vault.userId;
    if (!(await confirm({
      title: me ? `${r.grantee} isn't your trusted person any more?` : `Stop being ${r.grantor}'s trusted person?`,
      message: me ? "They can't help you back in after this." : `You can't help ${r.grantor} back in after this. They'll see that you stopped.`,
      confirmLabel: me ? "Remove" : "Stop",
      danger: true,
    }))) return;
    setBusy(r.id);
    try {
      await vault.trustedEnd(r);
      toast(me ? `${r.grantee} is removed` : "Done");
      await load();
    } catch (e) {
      toast(errorText(e), "err");
    } finally {
      setBusy("");
    }
  };
  const chooser = (
    <div className="ui-list" data-testid="choose-trusted">
      {free.map((p) => (
        <button key={p.id} type="button" className="ui-row" disabled={!!busy} onClick={() => void invite(p)}>
          <Face id={p.id} name={p.username} />
          <span className="ui-row-title min-w-0 flex-1 truncate">{p.username}</span>
          <span className="ui-row-right">{busy === p.id ? "Asking…" : "Ask"}</span>
        </button>
      ))}
    </div>
  );
  const nobody = <Callout>Nobody else here has set up Passwords yet. Your trusted person needs a vault of their own.</Callout>;

  return (
    <Page title="Trusted person" parent="family" testId="trusted" sub="If you forget your vault password, they help you choose a new one. They never see your vault.">
      {error && <Callout kind="danger">{error}</Callout>}
      {!loaded && !error && <Spinner label="Looking…" />}
      {loaded && mine.length === 0 && <Group title="Who would you trust with that?">{free.length ? chooser : nobody}</Group>}
      {changed && <KeyWarning error={changed} onUse={async () => { setChanged(null); await invite({ id: changed.userId, username: changed.username, has_vault: true }); }} />}
      {mine.length > 0 && (
        <div className="grid gap-3">
          {mine.map((r) => {
            const old = r.state === "opened" || r.state === "ended";
            const verified = vault.isVerified(r.grantee_id);
            const items: MenuItem[] = [{ label: "Remove", danger: true, onSelect: () => void end(r) }];
            return (
              <Card key={r.id} testId="trusted-row" face={<Face id={r.grantee_id} name={r.grantee} size={36} />} title={<span className="flex items-center justify-between gap-2">{r.grantee}</span>}>
                {old ? (
                  <Callout kind="warn">From before, {r.grantee} can still read vaults that were opened to them. Removing them gives those vaults new keys. Change the passwords in them too.</Callout>
                ) : r.state === "ready" ? (
                  <p data-testid="trusted-state">Everything's ready. {r.grantee} can help you back in, {r.wait_days} days after you ask.</p>
                ) : (
                  <>
                    <p data-testid="trusted-state">
                      {r.state === "invited" ? `${r.grantee} hasn't said yes yet. They see it in Passwords, under Family.` : verified ? `${r.grantee} said yes. This is finished as soon as this device is online.` : `${r.grantee} said yes. Now make sure it's really ${r.grantee}.`}
                    </p>
                    {!verified && <Button kind={r.state === "accepted" ? "primary" : "plain"} className="w-fit" onClick={() => setAsking(r)}>Compare words</Button>}
                  </>
                )}
                <div className="absolute right-2 top-3">{old ? <Button kind="danger" busy={busy === r.id} onClick={() => void end(r)}>Remove</Button> : <MenuButton label={`More for ${r.grantee}`} items={items} />}</div>
              </Card>
            );
          })}
          {free.length > 0 && <Button kind="ghost" className="w-fit" onClick={() => setPicking(true)}><UserPlus className="h-4 w-4" /> Add another</Button>}
        </div>
      )}
      <Group title="How it goes">
        <ol className="pw-steps">
          <li>You tap Forgot it on a device where you're signed in to Promptly, and ask them.</li>
          <li>All your devices tell you, and any of them can stop it, for 3 days. So nobody else can do this behind your back.</li>
          <li>Then you call each other and compare a few words, and you choose a new vault password.</li>
        </ol>
      </Group>
      {theirs.filter((t) => t.state !== "invited").length > 0 && (
        <Group title="You help">
          <ul className="ui-list">
            {theirs.filter((t) => t.state !== "invited").map((r) => (
              <li key={r.id} className="ui-row">
                <Face id={r.grantor_id} name={r.grantor} />
                <span className="ui-row-title min-w-0 flex-1 truncate">{r.grantor}</span>
                <Button kind="ghost" busy={busy === r.id} onClick={() => void end(r)}>Stop</Button>
              </li>
            ))}
          </ul>
        </Group>
      )}
      {theirs.filter((t) => t.state === "invited").map((t) => <TrustInvitation key={t.id} row={t} onDone={load} />)}
      {picking && <Modal title="Ask another person" onClose={() => setPicking(false)}>{free.length ? chooser : nobody}</Modal>}
      {asking && (
        <Modal title={`Is it really ${asking.grantee}?`} onClose={() => setAsking(null)}>
          <SameWords person={{ id: asking.grantee_id, username: asking.grantee }} why={`${asking.grantee} is only ready to help you once you've done this.`} onDone={() => { setAsking(null); void vault.refreshTrusted().catch(() => undefined).then(load); }} onLater={() => setAsking(null)} />
        </Modal>
      )}
    </Page>
  );
}

// ---- One shared vault -------------------------------------------------------------------------------

function NewVault({ initial, onClose, onMade }: { initial: string; onClose: () => void; onMade: (name: string) => Promise<void> }) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Modal title="New shared vault" onClose={onClose}>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          void onMade(name.trim()).catch((err) => {
            setError(errorText(err));
            setBusy(false);
          });
        }}
      >
        <p>For one login you don't need this: open it and tap who can use it. A shared vault is for many things together, where you say who may only look and who may change things.</p>
        <Label text="Name" hint="Your server can't read it.">
          <input className={inputClass} value={name} data-autofocus="" onChange={(e) => setName(e.target.value)} maxLength={80} />
        </Label>
        {error && <Callout kind="danger">{error}</Callout>}
        <Button kind="primary" type="submit" block busy={busy} disabled={!name.trim()}>Make it</Button>
      </form>
    </Modal>
  );
}

function VaultPage({ id }: { id: string }) {
  const { vault, people, toast, bump, go, up, version } = useVault();
  const v = people.vaults.find((x) => x.id === id);
  const [members, setMembers] = useState<MemberOut[]>([]);
  const [adding, setAdding] = useState(false);
  const [wordsFor, setWordsFor] = useState<MemberOut | null>(null);
  // Who the new key goes to, shown before it goes. Without somebody to remove it's only a new key.
  const [removing, setRemoving] = useState<{ member: MemberOut | null; plan: Awaited<ReturnType<typeof vault.rotationPlan>> } | null>(null);
  const [toChange, setToChange] = useState<Item[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setMembers(await vault.api.members(id));
      setError("");
    } catch (e) {
      setError(errorText(e));
    }
  }, [vault, id]);
  useEffect(() => {
    void load();
  }, [load, version]);
  if (!v) return <Page title="Shared vault" parent="family"><Callout>This isn't shared with you any more.</Callout></Page>;
  const manager = v.role === "manage";
  const changed = async () => {
    bump();
    await Promise.all([load(), people.refresh()]);
  };
  const askRemove = async (member: MemberOut | null) => {
    try {
      setRemoving({ member, plan: await vault.rotationPlan(id, member ? [member.user_id] : []) });
    } catch (e) {
      toast(errorText(e), "err");
    }
  };
  const leave = async (all: boolean) => {
    if (!(await confirm({
      title: all ? `Delete ${v.displayName}?` : `Leave ${v.displayName}?`,
      message: all ? "Everything in it goes, for everyone, and can't be brought back." : "You can't open what's in it after this.",
      confirmLabel: all ? "Delete it" : "Leave",
      danger: true,
    }))) return;
    try {
      await (all ? vault.api.deleteVault(id) : vault.api.leaveVault(id));
      await vault.sync();
      await changed().catch(() => undefined);
      up("family");
    } catch (e) {
      toast(errorText(e), "err");
    }
  };
  const menu: MenuItem[] = [
    { label: "Leave it", onSelect: () => void leave(false) },
    manager && { type: "divider" },
    manager && { label: "Delete it for everyone", danger: true, onSelect: () => void leave(true) },
  ];
  return (
    <Page title={v.displayName} parent="family" testId="shared-vault" sub={ROLE_TEXT[v.role]?.replace(/^Can/, "You can")} action={<MenuButton label={`More for ${v.displayName}`} items={menu} />}>
      {error && <Callout kind="danger">{error}</Callout>}
      {manager && v.rotateNeeded && (
        <Callout kind="warn">
          <p className="mb-2">Somebody who could read this has gone, and it still has the key they knew. With a new one, they can't read anything new.</p>
          <Button onClick={() => void askRemove(null)}>Give it a new key</Button>
        </Callout>
      )}
      <Group title="Who can use it">
        <ul className="ui-list">
          {members.map((m) => {
            const me = m.user_id === vault.userId;
            const items: MenuItem[] = [
              { type: "label", label: "They" },
              ...(manager ? Object.entries(ROLE_TEXT).map(([role, label]): MenuItem => ({ label, checked: m.role === role, onSelect: () => void vault.api.setRole(id, m.user_id, role).then(load).catch((e) => toast(errorText(e), "err")) })) : []),
              { type: "divider" },
              { label: "Safety words", onSelect: () => setWordsFor(m) },
              manager && { label: "Take off", danger: true, onSelect: () => void askRemove(m) },
            ];
            return (
              <li key={m.user_id} data-testid="member-row" className="ui-row" data-two="">
                <Face id={m.user_id} name={m.username} size={36} />
                <span className="min-w-0 flex-1">
                  <span className="ui-row-title block truncate">{m.username}{me && <span className="ui-small font-normal"> You</span>}</span>
                  <span className="ui-row-second block">{ROLE_TEXT[m.role] ?? m.role}{!m.accepted && ", hasn't said yes yet"}</span>
                </span>
                {!me && <MenuButton label={`More for ${m.username}`} items={manager ? items : items.slice(-2, -1)} />}
              </li>
            );
          })}
        </ul>
        {manager && <Button className="mt-3" onClick={() => setAdding(true)} data-testid="add-person"><Plus className="h-4 w-4" /> Add someone</Button>}
      </Group>
      <div className="ui-list">
        <GoRow title="What's in it" onClick={() => go(`vault/${id}`)} />
        {manager && <VaultIconsToggle vaultId={id} />}
      </div>
      {adding && <AddMember vaultId={id} members={members} onClose={() => setAdding(false)} onAdded={async () => { setAdding(false); await changed(); }} />}
      {wordsFor && (
        <Modal title={`Is it really ${wordsFor.username}?`} onClose={() => setWordsFor(null)}>
          <SameWords person={{ id: wordsFor.user_id, username: wordsFor.username }} onDone={() => { setWordsFor(null); toast("Good, that's checked"); }} />
        </Modal>
      )}
      {removing && (
        <Modal title={removing.member ? `Take ${removing.member.username} off?` : "A new key"} onClose={() => setRemoving(null)}>
          <div className="grid gap-4">
            <p>Everything in it is locked again with a new key, on this device. That can take a moment.</p>
            {removing.member && <Callout kind="warn">{removing.member.username} may have copied or may remember what they could see. No new key changes that, so you get a list of passwords to change.</Callout>}
            <Recipients plan={removing.plan} />
            <Button
              kind="primary"
              block
              busy={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const list = await vault.removeMembers(id, removing.member ? [removing.member.user_id] : [], removing.plan.filter((p) => !p.known).map((p) => p.userId));
                  setToChange(removing.member || list.length ? list : null);
                  await changed();
                } catch (e) {
                  setError(errorText(e));
                } finally {
                  setRemoving(null);
                  setBusy(false);
                }
              }}
            >
              {removing.member ? "Take off" : "Give it a new key"}
            </Button>
          </div>
        </Modal>
      )}
      {toChange && <ToChange items={toChange} onClose={() => setToChange(null)} />}
    </Page>
  );
}

function ToChange({ items, onClose }: { items: Item[]; onClose: () => void }) {
  const { open } = useVault();
  return (
    <Modal title={items.length ? "Change these passwords too" : "Done"} onClose={onClose}>
      <div className="grid gap-4" data-testid="to-change">
        {items.length ? (
          <>
            <p>They could read these. Change each one at its site when you can.</p>
            <ul className="pw-lines max-h-[50vh] !overflow-y-auto">
              {items.map((i) => (
                <li key={i.id} className="pw-line" data-low="">
                  <Tile item={i} size={34} />
                  <span className="pw-line-words pl-3"><span className="truncate font-medium">{i.body.title}</span></span>
                  {i.body.kind === "login" && <Button onClick={() => { onClose(); open({ t: "fix", id: i.id }); }}>Change it</Button>}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>There was nothing with a password in it.</p>
        )}
        <Button block onClick={onClose}>{items.length ? "Later" : "Okay"}</Button>
      </div>
    </Modal>
  );
}

function AddMember({ vaultId, members, onClose, onAdded }: { vaultId: string; members: MemberOut[]; onClose: () => void; onAdded: () => Promise<void> }) {
  const { vault, toast } = useVault();
  const { ready } = useCandidates();
  const free = ready.filter((p) => !members.some((m) => m.user_id === p.id));
  const [who, setWho] = useState("");
  const [role, setRole] = useState("view");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [changed, setChanged] = useState<KeyChangedError | null>(null);
  const [checking, setChecking] = useState(false);
  const person = free.find((p) => p.id === who);
  const add = async () => {
    setBusy(true);
    setError("");
    setChanged(null);
    try {
      await vault.addMember(vaultId, who, role);
      toast(`${person?.username} has been asked`);
      await onAdded();
    } catch (e) {
      if (e instanceof KeyChangedError) setChanged(e);
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  if (checking && person) {
    return (
      <Modal title={`Is it really ${person.username}?`} onClose={onClose}>
        <SameWords person={person} onDone={() => { setChecking(false); void add(); }} onLater={() => { setChecking(false); void add(); }} />
      </Modal>
    );
  }
  return (
    <Modal title="Add someone" onClose={onClose}>
      <div className="grid gap-4">
        {free.length ? (
          <>
            <div role="radiogroup" aria-label="Who" className="ui-list" data-testid="member-people">
              {free.map((p) => (
                <button key={p.id} type="button" role="radio" aria-checked={who === p.id} data-selected={who === p.id || undefined} className="ui-row" onClick={() => setWho(p.id)}>
                  <Face id={p.id} name={p.username} />
                  <span className="ui-row-title min-w-0 flex-1 truncate">{p.username}</span>
                </button>
              ))}
            </div>
            <Label text="They">
              <select className={inputClass} value={role} onChange={(e) => setRole(e.target.value)}>
                {Object.entries(ROLE_TEXT).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
              </select>
            </Label>
            {role === "fill" && <p className="ui-small">That's a convenience, not a lock: their device holds the password to fill it in, so somebody determined could still get at it.</p>}
            {changed && <KeyWarning error={changed} onUse={add} />}
            {error && <Callout kind="danger">{error}</Callout>}
            <Button kind="primary" block busy={busy} disabled={!who} onClick={() => (vault.isVerified(who) ? void add() : setChecking(true))}>Add {person?.username}</Button>
          </>
        ) : (
          <Callout>Everybody here who has set up Passwords is on it already.</Callout>
        )}
      </div>
    </Modal>
  );
}

/** Before a new key goes anywhere: who gets it. A server can add names, so these are shown. */
function Recipients({ plan }: { plan: { userId: string; username: string; known: boolean; changed: boolean }[] }) {
  if (!plan.length) return <p data-testid="recipients">Only you will have the new key.</p>;
  return (
    <div data-testid="recipients">
      <p className="mb-1 font-medium">The new key goes to you and:</p>
      <ul className="list-disc pl-5">
        {plan.map((p) => (
          <li key={p.userId}>
            {p.username}
            {p.changed && <span className="text-[var(--danger-ink)]"> (their keys have changed, so this stops until you've checked)</span>}
            {!p.known && <span className="text-[var(--text-muted)]"> (you haven't shared with them before. Do you expect them here?)</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
