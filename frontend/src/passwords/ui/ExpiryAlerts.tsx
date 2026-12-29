// Reminders in Calendar and Tasks before something runs out, and the check-up's list of what will.
import { Bell, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { type MenuItem, MenuButton } from "../../components/shared/Menu";
import { ToggleRow } from "../../components/shared/Toggle";
import {
  defaultPrefs,
  expiringSoon,
  expiryOf,
  expiryText,
  localToday,
  prefsOf,
  REMINDER_WEEKS,
  type ReminderPrefs,
  reminderPlan,
  safeLabel,
  sameReminder,
  type ServerReminder,
  wantedReminder,
} from "../core/alerts";
import type { Item, ItemBody } from "../core/model";
import type { VaultClient } from "../core/vault";
import { Button, Callout, errorText, inputClass, Label, Modal, useVault } from "./kit";
import { Tile } from "./parts";

type Listing = { reminders: ServerReminder[]; tasks_available: boolean };

const SERVER_NOTE = "Your server can read Calendar and Tasks. Only the wording below and the date go there, nothing else.";

export const fetchReminders = (vault: VaultClient) => vault.api.request<Listing>("GET", "/reminders");

/** After an item's saved: tell the server what its reminder should now be. ``synced`` is the
 *  sync already started for the save, so two don't run at once. */
export function syncReminder(vault: VaultClient, item: Item, synced?: Promise<unknown>): Promise<ServerReminder | null> {
  const run = settle(vault, item, synced).finally(() => settling.get(item.id) === run && settling.delete(item.id));
  settling.set(item.id, run);
  return run;
}

/** On its way to the server, so the entry, already open, doesn't say it's gone. */
const settling = new Map<string, Promise<unknown>>();

async function settle(vault: VaultClient, item: Item, synced?: Promise<unknown>): Promise<ServerReminder | null> {
  const want = wantedReminder(item);
  if (want) {
    // A new item is only on this device until it syncs, and the server checks it's yours.
    await (synced ?? vault.sync());
    return vault.api.request<ServerReminder>("PUT", `/reminders/${item.id}`, want);
  }
  // Settings say off, or the date's gone: take it away. Without settings, it was never ours.
  if (prefsOf(item.body)) await vault.api.request("DELETE", `/reminders/${item.id}`);
  return null;
}

function weeksText(n: number): string {
  return n === 1 ? "1 week before" : `${n} weeks before`;
}

function prettyDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function useTasksAvailable(): boolean {
  const { vault } = useVault();
  const [ok, setOk] = useState(true);
  useEffect(() => {
    fetchReminders(vault).then((l) => setOk(l.tasks_available)).catch(() => undefined);
  }, [vault]);
  return ok;
}

/** The choices themselves, kept in the item's encrypted body. */
function PrefsForm({ body, prefs, onChange }: { body: ItemBody; prefs: ReminderPrefs; onChange: (p: ReminderPrefs) => void }) {
  const tasks = useTasksAvailable();
  const set = (next: Partial<ReminderPrefs>) => onChange({ ...prefs, ...next });
  const sent = safeLabel(prefs.label, body);
  return (
    <div className="grid gap-4" data-testid="reminder-form">
      <Callout kind="warn">{SERVER_NOTE}</Callout>
      <Label text="Reminder wording" hint={`Shows as "${sent} expires". Numbers of three or more digits are left out.`}>
        <input className={inputClass} maxLength={60} value={prefs.label} onChange={(e) => set({ label: e.target.value })} />
      </Label>
      <Label text="Remind me">
        <select className={inputClass} value={prefs.weeks} onChange={(e) => set({ weeks: Number(e.target.value) })}>
          {REMINDER_WEEKS.map((w) => (
            <option key={w} value={w}>{weeksText(w)}</option>
          ))}
        </select>
      </Label>
      <div className="ui-list">
        <ToggleRow title="In Calendar" checked={prefs.calendar} onChange={(v) => set({ calendar: v })} />
        {(tasks || prefs.task) && <ToggleRow title="In Tasks" checked={prefs.task} onChange={(v) => set({ task: v })} />}
      </div>
      {!prefs.calendar && !prefs.task && <p className="text-[var(--danger-ink)]">Choose Calendar, Tasks or both.</p>}
    </div>
  );
}

/** While adding or changing something with an expiry date. */
export function ReminderFields({ body, onChange }: { body: ItemBody; onChange: (p: ReminderPrefs) => void }) {
  if (body.kind !== "document" && body.kind !== "card") return null;
  const prefs = prefsOf(body) ?? defaultPrefs(body);
  const date = expiryOf(body);
  if (!date && !prefs.on) return null;
  return (
    <div className="grid gap-4">
      <div className="ui-list"><ToggleRow title="Remind me before it runs out" detail="Puts its wording and the date on your server" checked={prefs.on} onChange={(v) => onChange({ ...prefs, on: v })} /></div>
      {prefs.on && <PrefsForm body={body} prefs={prefs} onChange={onChange} />}
    </div>
  );
}

/** In the item view: what's on the Calendar for it, kept in step with the item. */
export function ReminderPanel({ item, canEdit }: { item: Item; canEdit: boolean }) {
  const { vault, bump, toast, platform } = useVault();
  const [server, setServer] = useState<ServerReminder | null | undefined>(undefined);
  const [editing, setEditing] = useState<ReminderPrefs | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const date = expiryOf(item.body);
  const want = wantedReminder(item);
  const prefs = prefsOf(item.body);

  const load = useCallback(async () => {
    try {
      await settling.get(item.id)?.catch(() => undefined);
      const l = await fetchReminders(vault);
      setServer(l.reminders.find((r) => r.item_id === item.id) ?? null);
    } catch {
      setServer(null);
    }
  }, [vault, item.id]);
  useEffect(() => {
    void load();
  }, [load]);

  // The date or wording changed on another device: move what's on the Calendar to match.
  // Once per change, so a server that words things differently can't set off a loop.
  const tried = useRef("");
  const wantKey = want ? JSON.stringify(want) : "";
  useEffect(() => {
    if (!server || !want || sameReminder(want, server) || !canEdit || tried.current === wantKey) return;
    tried.current = wantKey;
    vault.api.request<ServerReminder>("PUT", `/reminders/${item.id}`, want).then(setServer).catch(() => undefined);
  }, [server, wantKey, canEdit, vault, item.id]);

  if (!date || server === undefined) return null;

  const save = async (next: ReminderPrefs) => {
    setBusy(true);
    setError("");
    try {
      const saved = await vault.update(item.id, { ...vault.get(item.id)!.body, expiryReminder: next });
      const synced = vault.sync().catch(() => undefined);
      setServer(await syncReminder(vault, saved, synced));
      setEditing(null);
      bump();
      toast(next.on ? "Reminder set" : "Reminder removed");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const sheet = editing && (
    <Modal title="Remind me" onClose={() => setEditing(null)}>
      <div className="grid gap-4">
        <PrefsForm body={item.body} prefs={editing} onChange={setEditing} />
        {error && <Callout kind="danger">{error}</Callout>}
        <Button kind="primary" block busy={busy} disabled={!editing.calendar && !editing.task} onClick={() => save({ ...editing, on: true })}>Set reminder</Button>
      </div>
    </Modal>
  );
  const bell = <Bell className="mr-3 h-5 w-5 shrink-0 text-[var(--text-muted)]" aria-hidden />;

  if (server) {
    const where = [server.calendar && "in Calendar", server.task && "in Tasks"].filter(Boolean).join(" and ");
    const items: MenuItem[] = [
      { label: "Change it", onSelect: () => setEditing(prefs ?? { ...defaultPrefs(item.body), on: true }) },
      { label: "Turn it off", onSelect: () => void save({ ...(prefs ?? defaultPrefs(item.body)), on: false }) },
    ];
    return (
      <div className="pw-lines" data-testid="reminder-status">
        <div className="pw-line" data-low="">
          {bell}
          <span className="pw-line-words">
            <span>You'll be reminded {weeksText(server.weeks)}</span>
            <span className="pw-line-label">
              "{server.label} expires" on {prettyDate(server.expires_on)}, {where}.{" "}
              {server.calendar_gone && "The Calendar event was deleted there. Save the reminder again to put it back. "}
              {server.task_gone && "The task was deleted in Tasks. Save the reminder again to put it back. "}
              {/* The server's own pages: from the Windows app, this page isn't on it. */}
              {server.event_url && <a className="underline" href={`${platform.baseUrl}${server.event_url}`} target="_blank" rel="noreferrer">Open in Calendar</a>}{" "}
              {server.task_url && <a className="underline" href={`${platform.baseUrl}${server.task_url}`} target="_blank" rel="noreferrer">Open in Tasks</a>}
            </span>
          </span>
          {canEdit && <MenuButton label="The reminder" items={items} />}
        </div>
        {error && !editing && <Callout kind="danger">{error}</Callout>}
        {sheet}
      </div>
    );
  }

  if (!canEdit) return null;
  return (
    <div className="pw-lines" data-testid="reminder-status">
      <div className="pw-line" data-low="">
        {bell}
        <span className="pw-line-words">
          <span>{prefs?.on ? "The reminder is gone" : "Before it runs out"}</span>
          {item.body.remindExpiry && <span className="pw-line-label">An older reminder saying "Document expires soon" may be on your Calendar. It won't move with this.</span>}
          {prefs?.on && <span className="pw-line-label">It isn't in Calendar or Tasks right now.</span>}
        </span>
        <Button busy={busy} onClick={() => (prefs?.on ? void save(prefs) : setEditing({ ...(prefs ?? defaultPrefs(item.body)), on: true }))}>{prefs?.on ? "Put it back" : "Remind me"}</Button>
      </div>
      {error && !editing && <Callout kind="danger">{error}</Callout>}
      {sheet}
    </div>
  );
}

/** Keeps the server in step with dates changed on other devices, and with entries that went on
 *  under another id because they were shared. */
export function useReminders(): ServerReminder[] {
  const { vault, version } = useVault();
  const [server, setServer] = useState<ServerReminder[]>([]);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const l = await fetchReminders(vault);
        // Keep the server in step with dates changed on other devices.
        const plan = reminderPlan(vault.allItems({ includeDeleted: true }), l.reminders);
        for (const p of plan.put) await vault.api.request("PUT", `/reminders/${p.itemId}`, p.body).catch(() => undefined);
        for (const id of plan.remove) await vault.api.request("DELETE", `/reminders/${id}`).catch(() => undefined);
        const fresh = plan.put.length || plan.remove.length ? await fetchReminders(vault) : l;
        if (live) setServer(fresh.reminders);
      } catch {
        /* reminders are an extra here */
      }
    })();
    return () => {
      live = false;
    };
  }, [vault, version]);
  return server;
}

/** What ran out, or will in the next three months. All worked out here. */
export function ExpiringSoon() {
  const { vault, version, go } = useVault();
  const server = useReminders();
  const list = useMemo(() => {
    void version;
    return expiringSoon(vault.allItems(), localToday());
  }, [vault, version]);
  const reminded = new Set(server.map((r) => r.item_id));
  return (
    <section data-testid="expiring-soon" className="grid gap-3">
      {list.length > 0 ? (
        <ul className="pw-lines">
          {list.map(({ item, on, days }) => (
            <li key={item.id} className="pw-line">
              <button type="button" className="pw-hit" aria-label={`Open ${item.body.title}`} onClick={() => go(`item/${item.id}`)} />
              <Tile item={item} />
              <span className="pw-line-words pl-3">
                <span className="truncate font-medium">{item.body.title}</span>
                <span className={days < 0 ? "ui-small !text-[var(--danger-ink)]" : "pw-line-label"}>{expiryText(days)}, {prettyDate(on)}{reminded.has(item.id) ? ". You'll be reminded" : ""}</span>
              </span>
              <ChevronRight className="mr-2 h-4 w-4 text-[var(--text-muted)]" aria-hidden />
            </li>
          ))}
        </ul>
      ) : (
        <Callout>Nothing runs out soon.</Callout>
      )}
      <p className="ui-small px-1">Worked out on this device.</p>
    </section>
  );
}
