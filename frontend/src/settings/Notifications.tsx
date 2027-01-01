import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";

import { apiClient } from "@/api/client";
import { notificationsApi, type NotificationPreferences, type NotificationWay, type SubscriptionSummary } from "@/api/notifications";
import { porchApi } from "@/api/porch";
import { todayApi, type TodayData } from "@/api/today";
import { IosPushNote } from "@/components/pwa/IosPushNote";
import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { Select, TextInput } from "@/components/shared/Field";
import { ListRow } from "@/components/shared/ListRow";
import { Mark } from "@/components/shared/Mark";
import { MenuButton } from "@/components/shared/Menu";
import { promptText } from "@/components/shared/PromptDialog";
import { SkeletonRows } from "@/components/shared/Skeleton";
import { Toggle } from "@/components/shared/Toggle";
import { appIcon } from "@/components/today/parts";
import { DEVICE_OFF_HINT, usePushSubscription } from "@/hooks/usePushSubscription";
import { APP_COLOURS } from "@/items/appColours";
import { nativePushHash, nativePushLink, rememberNativePush, syncNativePushCover } from "@/lib/androidPush";
import { isIosDevice, isStandaloneDisplay } from "@/lib/installPrompt";
import { useToday } from "@/pages/TodayPage";
import { hasAndroidCallsApp } from "@/rtc/voice/androidApp";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { AppWindow, Phone, SquareTerminal, type LucideIcon } from "lucide-react";

import { More, Row, Rows, Switch } from "./parts";

const PREFS = ["notification-preferences"];
const DEVICES = ["notification-devices"];
const said = (e: unknown, words: string) => void toast.error(apiErrorMessage(e, words));

const SAYS: Record<NotificationWay, string> = { sound: "With sound", silent: "Without sound", summary: "Once a day", list: "Only in What's new", off: "Not at all" };

interface Kind {
  id: string;
  app: string;
  name: string;
  detail?: ReactNode;
  icon?: LucideIcon;
  /** Ringing without a sound makes no sense. */
  loud?: boolean;
}

/** Who may tell you something, as you know them. */
const KINDS: Kind[] = [
  { id: "room_message", app: "rooms", name: "Messages", detail: "Each chat can be quieter, in Rooms" },
  { id: "call", app: "rooms", name: "Calls", icon: Phone, loud: true },
  { id: "calendar", app: "calendar", name: "Calendar" },
  { id: "item_reminder", app: "tasks", name: "Reminders", detail: "Tasks, habits, medicine, birthdays" },
  { id: "mail", app: "mail", name: "Mail", detail: "From people, never newsletters. You choose per mailbox in Mail" },
  { id: "porch", app: "porch", name: "Porch", detail: "You choose which news in Porch" },
  { id: "projects", app: "projects", name: "Projects on your computer", detail: "Only the name of the project and whether it needs you, is done or went wrong. No code, no file names." },
  { id: "booking", app: "chat", name: "Your bookings", detail: "When one needs you, and when it's booked. Never where or for what." },
  { id: "sent_tab", app: "browser", name: "Pages you send to your phone" },
  { id: "task_complete", app: "automations", name: "AI tasks" },
  { id: "notes", app: "notes", name: "Notes shared with you" },
  { id: "form_response", app: "forms", name: "Answers to your forms" },
  { id: "maps", app: "maps", name: "Someone on their way" },
  { id: "passwords", app: "passwords", name: "Passwords", detail: "A new device, or something shared with you. If somebody asks to get into your vault, you always hear it." },
];
const FINER: Kind[] = [
  { id: "mention", app: "workspaces", name: "Someone mentions you" },
  { id: "assignment", app: "workspaces", name: "A card is for you" },
  { id: "invite", app: "workspaces", name: "You're asked into a workspace" },
  { id: "shared_message", app: "chat", name: "News in a chat shared with you" },
  { id: "talk_followup", app: "chat", name: "What you asked Talk to send you" },
  { id: "export_ready", app: "files", name: "Your export is ready" },
  { id: "import_done", app: "files", name: "Your import is done" },
];
const OWN_ICON: Record<string, LucideIcon> = { projects: SquareTerminal, browser: AppWindow };

export function Notifications() {
  const qc = useQueryClient();
  const push = usePushSubscription();
  const { data: porchOn } = useQuery({ queryKey: ["porch", "available"], queryFn: porchApi.available, staleTime: 5 * 60_000 });
  const { data: prefs } = useQuery({ queryKey: PREFS, queryFn: notificationsApi.getPreferences });

  /** At once: it shows first, and goes back with a word if the server says no. */
  const save = async (patch: Partial<NotificationPreferences>) => {
    const was = qc.getQueryData<NotificationPreferences>(PREFS);
    if (was) qc.setQueryData(PREFS, { ...was, ...patch, ways: { ...was.ways, ...patch.ways } });
    try {
      qc.setQueryData(PREFS, await notificationsApi.updatePreferences(patch));
    } catch (e) {
      if (was) qc.setQueryData(PREFS, was);
      said(e, "Couldn't save that. Try again.");
    }
  };

  const kind = (k: Kind) => (
    <Row
      key={k.id}
      className="set-tight"
      title={k.name}
      detail={k.detail}
      leading={<Mark icon={k.icon ?? OWN_ICON[k.app] ?? appIcon(k.app)} colour={APP_COLOURS[k.app] ?? "var(--tile-2)"} size={26} />}
    >
      <Select aria-label={k.name} value={prefs!.ways[k.id] ?? "sound"} onChange={(e) => void save({ ways: { [k.id]: e.target.value as NotificationWay } })}>
        {(Object.keys(SAYS) as NotificationWay[])
          .filter((w) => (w !== "summary" || prefs!.summary_capable.includes(k.id)) && (w !== "silent" || !k.loud || prefs!.ways[k.id] === w))
          .map((w) => (
            <option key={w} value={w}>
              {SAYS[w]}
            </option>
          ))}
      </Select>
    </Row>
  );

  return (
    <>
      {push.serverConfigured !== false && <IosPushNote what="notifications" />}
      <Devices push={push} />
      {!prefs ? (
        <SkeletonRows count={6} label="Loading" />
      ) : (
        <>
          <div id="set-tell-me">
            <Rows title="Who may tell you" hint="Everything but “Not at all” is in What's new, under All apps, on every device.">
              {KINDS.filter((k) => k.id !== "porch" || porchOn).map(kind)}
            </Rows>
          </div>
          <Quiet prefs={prefs} save={save} />
          <Morning time={prefs.summary_time} some={Object.values(prefs.ways).includes("summary")} />
          <More>
            <Rows title="From workspaces, chats and files">{FINER.map(kind)}</Rows>
          </More>
        </>
      )}
    </>
  );
}

type Save = (patch: Partial<NotificationPreferences>) => Promise<void>;
type Hour = "quiet_start" | "quiet_end" | "quiet_weekend_start" | "quiet_weekend_end";

/** One set of quiet hours for all of Promptly, in your own time zone. */
function Quiet({ prefs, save }: { prefs: NotificationPreferences; save: Save }) {
  const time = (label: string, key: Hour, value: string) => (
    <TextInput
      type="time"
      aria-label={label}
      className="!w-[7.5rem]"
      value={value}
      // A cleared or half-typed time isn't saved.
      onChange={(e) => /^\d{2}:\d{2}$/.test(e.target.value) && void save({ [key]: e.target.value })}
    />
  );
  const from = (words: string, a: Hour, b: Hour, va: string, vb: string, name: string) => (
    <Row title={words}>
      <span className="flex items-center gap-2">
        {time(`${name} from`, a, va)}
        <span className="ui-small">to</span>
        {time(`${name} to`, b, vb)}
      </span>
    </Row>
  );
  return (
    <Rows title="Quiet">
      <Switch at="quiet" title="Quiet hours" detail={prefs.quiet_now && prefs.quiet_enabled ? "On right now. What comes waits until they end." : "What comes waits until they end. Reminders and calls still ring."} checked={prefs.quiet_enabled} onChange={(quiet_enabled) => void save({ quiet_enabled })} />
      {prefs.quiet_enabled && (
        <>
          {from(prefs.quiet_weekend ? "Sunday to Thursday" : "Every night", "quiet_start", "quiet_end", prefs.quiet_start, prefs.quiet_end, "Quiet")}
          {prefs.quiet_weekend && from("Friday and Saturday", "quiet_weekend_start", "quiet_weekend_end", prefs.quiet_weekend_start ?? prefs.quiet_start, prefs.quiet_weekend_end ?? prefs.quiet_end, "Weekend, quiet")}
          <Switch at="quiet-weekend" title="Other hours on Friday and Saturday" checked={prefs.quiet_weekend} onChange={(quiet_weekend) => void save({ quiet_weekend })} />
          <Switch at="quiet-calls" title="Calls wait too" detail="You see who called when they end" checked={prefs.call_quiet_hold === true} onChange={(call_quiet_hold) => void save({ call_quiet_hold })} />
        </>
      )}
      <Switch at="all" title="Nothing on any device" detail="What's new still collects it" checked={!prefs.enabled} onChange={(off) => void save({ enabled: !off })} />
    </Rows>
  );
}

/** The one of the morning, which also says when "Once a day" is. */
function Morning({ time, some }: { time: string; some: boolean }) {
  const qc = useQueryClient();
  const m = useToday().data?.morning;
  const save = async (on: boolean, at: string, full?: boolean) => {
    try {
      const next = await todayApi.setMorning(on, at, full);
      qc.setQueryData<TodayData>(["today"], (old) => (old ? { ...old, morning: next } : old));
      void qc.invalidateQueries({ queryKey: PREFS });
    } catch (e) {
      said(e, "Couldn't save that. Try again.");
    }
  };
  return (
    <Rows title="Once a day">
      <Switch at="summary" title="Morning summary" detail="How much is on today, and what's first" checked={m?.on === true} disabled={!m} onChange={(on) => void save(on, m!.time)} />
      {m && (m.on || some) && (
        <Row title="At" detail={some && !m.on ? "For what you set to “Once a day”" : undefined}>
          <TextInput type="time" aria-label="Once a day, at" className="!w-[7.5rem]" value={m.time ?? time} onChange={(e) => e.target.value && void save(m.on, e.target.value)} />
        </Row>
      )}
      {m?.on && <Switch title="All of it on a locked phone" detail="The sentences, not only how much is on" checked={Boolean(m.full)} onChange={(full) => void save(true, m.time, full)} />}
    </Rows>
  );
}

/** Where notifications come: this device first, then the others. */
function Devices({ push }: { push: ReturnType<typeof usePushSubscription> }) {
  const qc = useQueryClient();
  const { data: devices, refetch } = useQuery({ queryKey: DEVICES, queryFn: notificationsApi.listSubscriptions });
  // An Android phone with the Promptly app: the app can show them itself, with
  // its own name and sound, in place of the browser.
  const hasApp = hasAndroidCallsApp();
  const [appHash, setAppHash] = useState<string | null>(() => nativePushHash());
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const app = devices?.find((r) => r.app && r.endpoint_hash === appHash) ?? null;
  const shown = (devices ?? []).filter((d) => !d.covered);
  const mine = app ?? shown.find((d) => d.id === push.deviceId) ?? null;

  useEffect(() => void refetch(), [push.subscribed, push.deviceEnabled, refetch]);

  const put = (d: SubscriptionSummary) => qc.setQueryData<SubscriptionSummary[]>(DEVICES, (old) => old?.map((x) => (x.id === d.id ? d : x)));
  const turn = async (d: SubscriptionSummary, on: boolean) => {
    put({ ...d, enabled: on });
    try {
      put(await notificationsApi.setSubscriptionEnabled(d.id, on));
      if (d.id === push.deviceId) await push.refresh();
    } catch (e) {
      put(d);
      said(e, "Couldn't change that device.");
    }
  };

  /** Hands a one-time code to the app; it asks, links the phone and registers. */
  const turnOnApp = async () => {
    setBusy(true);
    const before = new Set((devices ?? []).filter((r) => r.app).map((r) => r.id));
    try {
      const { data } = await apiClient.post<{ code: string }>("/devices/pair", { origin: window.location.origin });
      window.location.href = nativePushLink(data.code);
    } catch (e) {
      said(e, "Couldn't reach the app.");
      setBusy(false);
      return;
    }
    // Back from the app: it is in the list.
    const started = Date.now();
    const look = async () => {
      try {
        const fresh = (await notificationsApi.listSubscriptions()).find((r) => r.app && !before.has(r.id));
        if (fresh) {
          rememberNativePush(fresh.endpoint_hash);
          setAppHash(fresh.endpoint_hash);
          await syncNativePushCover();
          await refetch();
          setBusy(false);
          return;
        }
      } catch {
        // Once more.
      }
      if (Date.now() - started < 90_000) window.setTimeout(() => void look(), 2500);
      else setBusy(false);
    };
    window.setTimeout(() => void look(), 2500);
  };

  const here = async (on: boolean) => {
    if (mine) return turn(mine, on);
    if (hasApp) return turnOnApp();
    setBusy(true);
    try {
      const got = await push.subscribe();
      // A computer starts switched off: here it was just asked for.
      if (got === "off") {
        const all = (await refetch()).data ?? [];
        const row = all.find((d) => !(devices ?? []).some((x) => x.id === d.id));
        if (row) await turn(row, true);
        else toast.info(DEVICE_OFF_HINT);
      }
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setTesting(true);
    try {
      const { sent, failed, removed } = await notificationsApi.sendTest();
      if (sent) toast.success(sent === 1 ? "Sent to one device" : `Sent to ${sent} devices`);
      else if (failed) toast.error("It couldn't be delivered. Try again in a minute.");
      else toast.info(removed ? "That device had stopped listening. Turn it on again." : "No device is on.");
      if (removed) await refetch();
    } catch (e) {
      said(e, "Couldn't send one.");
    } finally {
      setTesting(false);
    }
  };

  const rename = async (d: SubscriptionSummary) => {
    const name = await promptText({ title: "Name of this device", initialValue: d.label ?? nameOf(d), confirmLabel: "Save" });
    if (name === null) return;
    try {
      put(await notificationsApi.renameSubscription(d.id, name.trim() || null));
    } catch (e) {
      said(e, "Couldn't rename it.");
    }
  };
  const remove = async (d: SubscriptionSummary) => {
    try {
      if (d.id === push.deviceId) await push.unsubscribe();
      else await notificationsApi.deleteSubscription(d.id);
      await refetch();
    } catch (e) {
      said(e, "Couldn't remove it.");
    }
  };

  const blocked = push.permission === "denied" && !hasApp;
  const can = hasApp || push.supported;
  return (
    <>
      {push.serverConfigured === false && <Callout>This Promptly can&apos;t send notifications yet. Whoever runs it finds out why under Settings, This Promptly.</Callout>}
      <Rows title="Where they come">
        <div id="set-this-device">
          {can ? (
            <Switch
              title="On this device"
              detail={blocked ? "This browser blocks them. Allow notifications for this page in its settings first." : push.error || (busy ? "One moment…" : hasApp && !app ? "From the Promptly app, with its own name and sound" : undefined)}
              checked={mine?.enabled === true}
              disabled={busy || push.loading || push.serverConfigured === false || (blocked && !mine)}
              onChange={(on) => void here(on)}
            />
          ) : (
            <Row title="On this device" detail={isIosDevice() && !isStandaloneDisplay() ? "Once Promptly is on your Home Screen" : "This browser can't. Chrome, Edge, Firefox and the Promptly app can."} />
          )}
        </div>
        <Row at="test" title="Try it">
          <Button size="sm" loading={testing} onClick={() => void test()}>
            Send one
          </Button>
        </Row>
      </Rows>
      {shown.length > 0 && (
        <div id="set-devices">
          <Rows title="Your devices" hint="A phone starts on, a computer off.">
            {shown.map((d) => {
              const name = d.label ?? nameOf(d);
              return (
                <ListRow
                  key={d.id}
                  title={d.id === mine?.id ? `${name} (this one)` : name}
                  subtitle={d.last_used_at ? `Last told ${new Date(d.last_used_at).toLocaleDateString(undefined, { day: "numeric", month: "long" })}` : "Not told anything yet"}
                  action={
                    <>
                      <Toggle label={`Notifications on ${name}`} checked={d.enabled} onChange={(on) => void turn(d, on)} />
                      <MenuButton
                        label={`More for ${name}`}
                        items={[
                          { label: "Rename", onSelect: () => void rename(d) },
                          { label: "Remove", danger: true, onSelect: () => void remove(d) },
                        ]}
                      />
                    </>
                  }
                />
              );
            })}
          </Rows>
        </div>
      )}
    </>
  );
}

function nameOf(d: SubscriptionSummary): string {
  if (d.desktop) return /Mac OS X/i.test(d.user_agent ?? "") ? "Promptly for Mac" : "Promptly for Windows";
  if (d.app) return "The Promptly app";
  const ua = d.user_agent ?? "";
  const on = /iPhone/i.test(ua) ? "iPhone" : /iPad/i.test(ua) ? "iPad" : /Android/i.test(ua) ? "Android" : /Windows/i.test(ua) ? "Windows" : /Mac/i.test(ua) ? "a Mac" : /Linux/i.test(ua) ? "Linux" : "";
  const what = /Edg\//i.test(ua) ? "Edge" : /Firefox/i.test(ua) ? "Firefox" : /Chrome/i.test(ua) ? "Chrome" : /Safari/i.test(ua) ? "Safari" : "";
  if (/^i/.test(on)) return on;
  return what && on ? `${what} on ${on}` : what || on || "A device";
}
