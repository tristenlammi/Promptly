// The open vault: four places (or the wallet), what lies over them, and everything that runs
// beside them (syncing, locking, the clipboard, the check-up).
import { KeyRound, LockKeyhole, Settings as SettingsIcon, ShieldCheck, Users } from "lucide-react";
import { lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { confirm } from "../../components/shared/ConfirmDialog";
import { Segmented } from "../../components/shared/Segmented";
import { ApiError } from "../core/api";
import { DEFAULT_LOOK, type Look, lookBody, readLook } from "../core/look";
import { type Item, newBody } from "../core/model";
import { linesOf, mainLine, nextLine } from "../core/show";
import { strengthOf } from "../core/strength";
import { movedUses, type Uses, used } from "../core/uses";
import { type HelpAsked, type VaultClient } from "../core/vault";
import type { Answers } from "./answers";
import { useBackIn } from "./BackIn";
import { layered, whenSettled } from "./backstack";
import { KitGate, VAULT_PREFS } from "./Connections";
import { EntrySheet } from "./EntrySheet";
import { type Ctx, DEFAULT_SETTINGS, type Draft, errorText, IconButton, type Offer, type Settings, type Sheet, Spinner, VaultContext } from "./kit";
import { Notices } from "./notices";
import { off, spaced, useCode } from "./parts";
import { usePeople } from "./people";
import type { Platform } from "./platform";
import { PromptlyMenuSlot, PromptlyNavContext } from "./PromptlyMenu";
import { QuickList } from "./QuickList";
import { Reprompt } from "./Reprompt";
import { type Filter, type Place, PLACE_ROUTE, routeFromHash, whereIs } from "./routes";
import { codeNow, FixSheet, FolderSheet, OnceSheet, ShareSheet } from "./Sheets";
import { useCheckUp } from "./useCheckUp";

const CheckUpPage = lazy(() => import("./CheckUp").then((m) => ({ default: m.CheckUpPage })));
const FamilyPage = lazy(() => import("./Family").then((m) => ({ default: m.FamilyPage })));
const SettingsPage = lazy(() => import("./SettingsPage").then((m) => ({ default: m.SettingsPage })));
const Wallet = lazy(() => import("./Wallet").then((m) => ({ default: m.Wallet })));

/** What to begin with, right after the vault was made. */
export type Start = { route?: string; promptly?: string };

const PLACES: { id: Place; label: string; icon: typeof KeyRound }[] = [
  { id: "vault", label: "Vault", icon: KeyRound },
  { id: "check", label: "Check-up", icon: ShieldCheck },
  { id: "family", label: "Family", icon: Users },
  { id: "settings", label: "Settings", icon: SettingsIcon },
];
const ALL: Filter = { chip: "all" };
const PASS_FOR = 60_000;

/** A phone on its side counts too: under each other there'd be no room left for the list. */
const WIDE = "(min-width: 900px), (min-width: 700px) and (max-height: 500px)";
const wideNow = () => matchMedia(WIDE).matches;
function useWide(): boolean {
  const [wide, setWide] = useState(wideNow);
  useEffect(() => {
    const m = matchMedia(WIDE);
    const on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}

function CodeOffer({ item }: { item: Item }) {
  const { code } = useCode(item.body.totp);
  return <>Code {spaced(code)}</>;
}

type Props = { platform: Platform; vault: VaultClient; preview: boolean; typed: { current: string }; start: { current: Start }; answers: Answers; onLock: () => void };

export function OpenVault({ platform, vault, preview, typed, start, answers, onLock }: Props) {
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const wide = useWide();
  const framed = !!useContext(PromptlyNavContext);
  const { toast } = answers;
  // A reload part-way through setup lands here, with the sheet still unproven.
  const [kitNeeded, setKitNeeded] = useState(false);
  const needKit = useCallback(() => setKitNeeded(true), []);
  const [settings, setSettingsState] = useState<Settings>(DEFAULT_SETTINGS);
  const [offline, setOffline] = useState(false);
  const [rollback, setRollback] = useState(false);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [focusSearch, setFocusSearch] = useState(0);
  /** The letter that opened the wallet's search. */
  const [first, setFirst] = useState("");
  const early = useRef({ text: "", at: 0 });
  const [uses, setUses] = useState<Uses>({});
  const [personalId, setPersonalId] = useState<string | null>(null);
  const [kept, setKept] = useState<Draft | null>(null);
  const [asking, setAsking] = useState<{ item: Item; done: (ok: boolean) => void } | null>(null);
  const [helpAsked, setHelpAsked] = useState<HelpAsked[]>([]);
  const draft = useRef<Draft | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // ---- Where we are ----------------------------------------------------------------------
  const [route, setRoute] = useState(routeFromHash);
  const where = useMemo(() => whereIs(route), [route]);
  const [filter, setFilter] = useState<Filter>(() => whereIs(routeFromHash()).filter ?? ALL);
  const [openId, setOpenId] = useState<string | null>(() => whereIs(routeFromHash()).item);
  const trail = useRef<string[]>([routeFromHash()]);
  const arrive = useCallback((r: string) => {
    const w = whereIs(r);
    const t = trail.current;
    if (t[t.length - 2] === r) t.pop();
    else if (t[t.length - 1] !== r) t.push(r);
    if (t.length > 50) t.shift();
    setRoute(r);
    if (w.item) setOpenId(w.item);
    else {
      setOpenId(null);
      if (w.filter) setFilter((was) => (JSON.stringify(was) === JSON.stringify(w.filter) ? was : w.filter!));
    }
  }, []);
  useEffect(() => {
    const on = () => arrive(routeFromHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, [arrive]);
  const go = useCallback(
    (r: string) => {
      const step = () => {
        if (routeFromHash() !== r) location.hash = `#/${r}`;
        arrive(r);
      };
      // Sheets that are just closing take their own step back in the history first.
      if (layered()) setTimeout(() => whenSettled(step), 0);
      else step();
    },
    [arrive],
  );
  /** Up a level: back to where they came from if that's it, or else in its place. */
  const up = useCallback(
    (parent: string) => {
      const t = trail.current;
      if (t[t.length - 2] === parent) return history.back();
      t[t.length - 1] = parent;
      history.replaceState(null, "", `#/${parent}`);
      arrive(parent);
    },
    [arrive],
  );
  const listRoute = filter.folderId ? `folder/${filter.folderId}` : filter.tag ? `tag/${encodeURIComponent(filter.tag)}` : filter.vaultId ? `vault/${filter.vaultId}` : filter.archived ? "archive" : filter.chip;
  // Beside the list, what's open is only noted in the address, and not for every arrow key.
  const noting = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openItem = useCallback(
    (id: string) => {
      if (!wideNow()) return go(`item/${id}`);
      setOpenId(id);
      if (noting.current) clearTimeout(noting.current);
      noting.current = setTimeout(() => {
        try {
          if (!layered()) {
            history.replaceState(null, "", `#/item/${id}`);
            trail.current[trail.current.length - 1] = `item/${id}`;
          }
        } catch {
          /* Safari allows only so many of these a minute */
        }
      }, 400);
    },
    [go],
  );
  useEffect(() => () => void (noting.current && clearTimeout(noting.current)), []);

  // ---- Kept on this device -----------------------------------------------------------------
  useEffect(() => {
    void vault.store.getMeta<Settings>("settings").then((s) => s && setSettingsState({ ...DEFAULT_SETTINGS, ...s }));
    void vault.getNote<Uses>("uses").then((u) => u && setUses(u)).catch(() => undefined);
    void vault.getNote<Draft>("draft").then((d) => d?.body && setKept(d)).catch(() => undefined);
    void vault.personalVaultId().then(setPersonalId).catch(() => undefined);
  }, [vault]);
  const setSettings = useCallback(
    (s: Settings) => {
      setSettingsState(s);
      void vault.store.setMeta("settings", s);
    },
    [vault],
  );
  const countUse = useCallback(
    (change: (u: Uses) => Uses) =>
      setUses((u) => {
        const next = change(u);
        if (next !== u) void vault.putNote("uses", next).catch(() => undefined);
        return next;
      }),
    [vault],
  );
  useEffect(() => {
    vault.onMoved = (from, to) => {
      countUse((u) => movedUses(u, from, to));
      setOpenId((id) => (id === from ? to : id));
    };
    return () => {
      vault.onMoved = undefined;
    };
  }, [vault, countUse]);

  // ---- Locking -------------------------------------------------------------------------------
  const lock = useCallback(async () => {
    typed.current = "";
    const half = draft.current;
    answers.locked();
    // Sealed before the key goes. Quick, and never in the way of locking.
    if (half) await Promise.race([vault.putNote("draft", half).catch(() => undefined), new Promise((r) => setTimeout(r, 500))]);
    // Leave these screens first: they throw if they draw again on a locked vault.
    onLock();
    // Whatever holds the way back in hears first: telling the server can hang.
    const told = platform.lock?.();
    await vault.lock();
    await told;
  }, [vault, platform, onLock, typed, answers]);

  // Idle time and sleep. A timer that fires far later than asked means the machine slept.
  useEffect(() => {
    if (platform.lockControls) return;
    let last = Date.now();
    let beat = Date.now();
    const touch = () => {
      last = Date.now();
    };
    const events = ["mousemove", "keydown", "pointerdown", "scroll", "touchstart"];
    events.forEach((e) => window.addEventListener(e, touch, { passive: true, capture: true }));
    const t = setInterval(() => {
      const now = Date.now();
      const s = settingsRef.current;
      if (s.lockOnSleep && now - beat > 60_000) void lock();
      else if (s.autoLockMinutes > 0 && now - last > s.autoLockMinutes * 60_000) void lock();
      beat = now;
    }, 5000);
    return () => {
      clearInterval(t);
      events.forEach((e) => window.removeEventListener(e, touch, { capture: true }));
    };
  }, [lock, platform.lockControls]);

  // ---- Keeping up -----------------------------------------------------------------------------
  useEffect(
    () =>
      platform.subscribeChanged?.(async () => {
        await vault.reload();
        bump();
      }),
    [platform, vault, bump],
  );
  const tickNow = useRef<() => Promise<void>>(async () => undefined);
  useEffect(() => {
    vault.onChange = () => {
      bump();
      platform.notifyChanged?.();
    };
    let live = true;
    let asked = false;
    let proving = false;
    // The rule is for new ones; an old one that's easy to guess still gets named.
    if (typed.current) void strengthOf(typed.current).then((s) => vault.store.setMeta("weak_password", s.score < 3)).catch(() => undefined);
    const tick = async () => {
      try {
        const r = await vault.sync();
        if (!live) return;
        setOffline(r.offline);
        if (r.rollback.length) setRollback(true);
        if (!r.offline) void vault.helpAsked().then((h) => live && setHelpAsked(h)).catch(() => undefined);
        // Now that what they decided on their other devices is known here too.
        const password = typed.current;
        typed.current = "";
        if (password && !r.offline && (await vault.keepJoin(password).catch(() => false))) {
          if ((await vault.store.getMeta<boolean>("join_told")) === undefined) await vault.store.setMeta("join_told", false);
          if (live) bump();
        } else if (password && r.offline) typed.current = password;
        // Opened with Windows Hello, a PIN or a passkey, or with a password that's too easy to
        // guess, there's no copy, and a new device can't say why. So it's said here.
        if (!asked && !r.offline) {
          const st = await vault.joinState();
          asked = true;
          await vault.store.setMeta("join_wanted", st.available && st.on && !st.saved);
          if (live) bump();
        }
      } catch (e) {
        if (!live || !(e instanceof ApiError) || e.status !== 401) return;
        // The server knows no session of ours: it ended, or this opened while the server was away.
        // The keys are still here, so they prove it once more. If they no longer do, it locks.
        if (proving) return void lock();
        proving = true;
        try {
          await vault.reprove();
          await tick();
        } catch (again) {
          if (live && again instanceof ApiError) void lock();
          else if (live) setOffline(true);
        } finally {
          proving = false;
        }
      }
    };
    tickNow.current = tick;
    void tick();
    const t = setInterval(tick, 30_000);
    const focus = () => void tick();
    window.addEventListener("focus", focus);
    return () => {
      live = false;
      clearInterval(t);
      window.removeEventListener("focus", focus);
      vault.onChange = undefined;
    };
  }, [vault, platform, bump, lock, typed]);

  const people = usePeople(vault, version);
  const check = useCheckUp(platform, vault, version, settings.healthOptIn, settings.checkLeaks);
  const backIn = useBackIn(vault);

  // ---- How it looks ------------------------------------------------------------------------------
  const look = useMemo<Look>(() => {
    void version;
    return vault.unlocked ? readLook(vault.allItems({ includeSystem: true }), personalId).look : DEFAULT_LOOK;
  }, [vault, version, personalId]);
  const setLook = useCallback(
    async (patch: Partial<Look>) => {
      const home = await vault.personalVaultId();
      const { item } = readLook(vault.allItems({ includeSystem: true }), home);
      if (item) await vault.update(item.id, lookBody(item.body, patch));
      else await vault.saveNew(home, lookBody(null, patch));
      vault.sync().catch(() => undefined);
      bump();
    },
    [vault, bump],
  );
  const icons = useMemo(() => {
    void version;
    return new Set(vault.unlocked ? vault.allItems({ includeSystem: true }).filter((i) => i.body.kind === "prefs" && i.body.title === VAULT_PREFS && i.body.icon).map((i) => i.vaultId) : []);
  }, [vault, version]);

  // ---- Copying --------------------------------------------------------------------------------------
  const passes = useRef(new Map<string, number>());
  const confirmIt = useCallback((item: Item) => {
    if (!item.body.reprompt || (passes.current.get(item.id) ?? 0) > Date.now()) return Promise.resolve(true);
    return new Promise<boolean>((done) => setAsking({ item, done }));
  }, []);
  const copy = useCallback<Ctx["copy"]>((text, what, sensitive = false, offer?: Offer) => answers.copy(text, what, sensitive ? settingsRef.current.clipboardSeconds : null, offer), [answers]);
  const copyLine = useCallback(
    async (item: Item, lineId?: string): Promise<void> => {
      const now = vault.get(item.id) ?? item;
      const fillOnly = !vault.canReveal(now.vaultId);
      const line = lineId ? linesOf(now, fillOnly).find((l) => l.id === lineId) : mainLine(now, fillOnly);
      if (!line) return lineId ? toast("There's nothing there to copy") : undefined;
      if (!(await confirmIt(now))) return;
      let text = line.value;
      try {
        if (line.as === "code") text = await codeNow(now);
        else if (line.id === "cardNumber") text = text.replace(/[\s-]/g, "");
      } catch (e) {
        return toast(errorText(e), "err");
      }
      const next = nextLine(now, line.id, fillOnly);
      const offer = next ? { label: next.as === "code" ? <CodeOffer item={now} /> : next.label, run: () => void copyLine(now, next.id) } : undefined;
      // A note can hold anything, a PIN or a safe's code too, so it goes from the clipboard as a password does.
      if (!(await copy(text, line.label, !!line.secret || line.as === "long", offer))) return;
      countUse((u) => used(u, now.id));
    },
    [vault, copy, toast, confirmIt, countUse],
  );

  // ---- What lies over it --------------------------------------------------------------------------------
  const open = useCallback((s: Sheet) => setSheet(s), []);
  const closeSheet = useCallback(() => setSheet(null), []);
  useEffect(() => {
    const s = start.current;
    start.current = {};
    if (s.route) go(s.route);
    if (s.promptly !== undefined) {
      setSheet({
        t: "add",
        note: "This is the login you need to reach your server. Keep it somewhere outside this vault as well.",
        draft: { vaultId: "", body: newBody("login", "Promptly", { username: s.promptly, password: "", urls: [{ url: location.origin }] }) },
      });
    }
    // Once, when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onDraft = async (carryOn: boolean) => {
    const d = kept;
    if (!d) return;
    if (!carryOn && !(await confirm({ title: "Throw it away?", message: `${d.body.title || "What you typed"} isn't saved.`, confirmLabel: "Throw away", cancelLabel: "Keep it", danger: true }))) return;
    setKept(null);
    await vault.putNote("draft", null).catch(() => undefined);
    if (!carryOn) return;
    const still = d.id && vault.get(d.id);
    setSheet(still ? { t: "edit", id: d.id!, draft: d } : { t: "add", draft: { vaultId: d.vaultId, body: d.body } });
  };

  const at = where.place === "vault" ? "vault" : where.page ? `${where.place}/${where.page}` : where.place;
  const wallet = look.layout === "wallet";
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      const find = ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") || (e.key === "/" && !typing && !e.ctrlKey && !e.metaKey && !e.altKey);
      // The wallet has no box to type in until it's needed, so a letter opens it, as the list takes one.
      const letter = wallet && !typing && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing && e.key.length === 1 && e.key !== " " && whereIs(routeFromHash()).place === "vault";
      if (!(find || letter) || document.querySelector("[role=dialog],[role=menu],[data-testid=find]")) return;
      e.preventDefault();
      // Somebody who types quickly has the next letter down before the box is there.
      early.current = letter && !find ? { text: (e.timeStamp - early.current.at < 500 ? early.current.text : "") + e.key, at: e.timeStamp } : { text: "", at: 0 };
      setFirst(early.current.text);
      if (whereIs(routeFromHash()).place !== "vault") go("all");
      setFocusSearch((n) => n + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, wallet]);

  const ctx: Ctx = { platform, vault, settings, setSettings, preview, version, bump, go, up, route, toast, copy, copyLine, lock, wide, look, setLook, uses, icons, people, check, confirmIt, open, draft };
  const count = check.list?.length ?? 0;
  const deep = !wide && where.place === "vault" && !!openId;
  const tabs = (className?: string) => (
    <Segmented<Place>
      label="Passwords"
      tabs
      className={className}
      value={where.place}
      onChange={(p) => go(p === "vault" ? listRoute : PLACE_ROUTE[p])}
      options={PLACES.map((p) => ({ value: p.id, label: p.label, count: p.id === "check" ? count : undefined }))}
    />
  );
  const bar = !wide && !framed && !wallet;

  const saved = (id: string, isNew: boolean) => {
    closeSheet();
    bump();
    const item = vault.get(id);
    if (!item) return;
    if (!isNew) return toast("Saved");
    setFresh(id);
    setTimeout(() => setFresh((f) => (f === id ? null : f)), 2500);
    if (wide && !wallet) {
      if (where.place !== "vault") go(`item/${id}`);
      else openItem(id);
    }
    const main = mainLine(item);
    toast(`${item.body.title} saved`, "ok", main ? { label: `Copy ${main.label.toLowerCase()}`, run: () => void copyLine(item, main.id) } : undefined);
  };
  const fixed = (item: Item) => {
    closeSheet();
    const next = check.list?.find((f) => f.item.id !== item.id && !f.item.body.pendingPassword);
    toast(`${item.body.title} is safe`, "ok", next ? { label: `Next: ${next.item.body.title}`, run: () => setSheet({ t: "fix", id: next.item.id }) } : undefined);
  };
  const target = sheet && "id" in sheet ? vault.get(sheet.id) : undefined;

  // The wallet draws its own top, so what needs saying goes under that.
  const inWallet = wallet && where.place === "vault";
  const notices = <Notices offline={offline} rollback={rollback} backIn={backIn} helpAsked={helpAsked} draft={kept && !sheet ? kept : null} onDraft={(c) => void onDraft(c)} onNeedKit={needKit} onRetry={() => void tickNow.current()} at={at} />;

  return (
    <VaultContext.Provider value={ctx}>
      <div className="pw" data-layout={look.layout}>
        {!(wallet && where.place === "vault") && (
          <header className="pw-top" data-framed={framed || undefined} {...off(deep)}>
            {framed ? <PromptlyMenuSlot /> : <img src="/item-icons/passwords-192.png" alt="" className="pw-logo" />}
            {wallet ? null : <h1 className="pw-title">Passwords</h1>}
            {wide && !wallet && <div className="pw-top-mid">{tabs()}</div>}
            <span className="flex-1" />
            <IconButton label="Lock" onClick={() => void lock()}><LockKeyhole className="h-5 w-5" /></IconButton>
          </header>
        )}
        {!wide && framed && !wallet && <div className="pw-under" {...off(deep)}>{tabs("w-full")}</div>}
        {!inWallet && notices}
        <main className="pw-main">
          <Suspense fallback={<div className="grid h-full place-items-center"><Spinner label="Loading…" /></div>}>
            {where.place === "vault" ? (
              wallet ? (
                <Wallet filter={filter} openId={openId} onOpen={(id) => go(`item/${id}`)} onClose={() => up(listRoute)} focusSearch={focusSearch} first={first} notices={notices} />
              ) : (
                <QuickList filter={filter} openId={openId} onOpen={openItem} onClose={() => up(listRoute)} fresh={fresh} focusSearch={focusSearch} />
              )
            ) : where.place === "check" ? (
              <CheckUpPage page={where.page} />
            ) : where.place === "family" ? (
              <FamilyPage page={where.page} arg={where.arg} helpAsked={helpAsked} onHelped={() => void vault.helpAsked().then(setHelpAsked)} />
            ) : (
              <SettingsPage page={where.page} />
            )}
          </Suspense>
        </main>
        {bar && (
          <nav aria-label="Passwords" className="pw-bar" {...off(deep)}>
            {PLACES.map((p) => (
              <button key={p.id} type="button" aria-current={where.place === p.id ? "page" : undefined} aria-label={p.id === "check" && count ? `${p.label}, ${count} to change` : p.label} onClick={() => go(p.id === "vault" ? listRoute : PLACE_ROUTE[p.id])}>
                <p.icon className="h-[22px] w-[22px]" aria-hidden />
                {p.label}
                {p.id === "check" && count > 0 && <span className="ui-count" aria-hidden>{count}</span>}
              </button>
            ))}
          </nav>
        )}
      </div>

      {kitNeeded && <KitGate onDone={() => setKitNeeded(false)} />}
      {sheet?.t === "add" && <EntrySheet start={{ kind: sheet.kind, title: sheet.title, folderId: sheet.folderId, body: sheet.draft?.body }} vaultId={sheet.vaultId ?? (sheet.draft?.vaultId || undefined)} note={sheet.note} onClose={closeSheet} onSaved={saved} />}
      {sheet?.t === "edit" && target && <EntrySheet key={sheet.id} id={sheet.id} start={{ body: sheet.draft?.body }} vaultId={target.vaultId} onClose={closeSheet} onSaved={saved} />}
      {sheet?.t === "share" && target && <ShareSheet item={target} onClose={closeSheet} onMoved={(id) => setSheet((s) => (s?.t === "share" ? { ...s, id } : s))} onFix={(id) => setSheet({ t: "fix", id })} onOnce={() => setSheet({ t: "once", id: target.id })} />}
      {sheet?.t === "fix" && target && <FixSheet key={sheet.id} item={target} onClose={closeSheet} onFixed={fixed} />}
      {sheet?.t === "once" && target && <OnceSheet item={target} onClose={closeSheet} />}
      {sheet?.t === "folder" && <FolderSheet onClose={closeSheet} />}
      {asking && (
        <Reprompt
          title={asking.item.body.title}
          onDone={(ok) => {
            if (ok) passes.current.set(asking.item.id, Date.now() + PASS_FOR);
            asking.done(ok);
            setAsking(null);
          }}
        />
      )}
      {answers.bar(bar && !deep)}
    </VaultContext.Provider>
  );
}
