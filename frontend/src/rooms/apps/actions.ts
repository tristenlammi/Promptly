/** What you do with your chat apps and their chats: how much you hear of them,
 *  and who is one person. Shown at once, put back if the server says no. */
import type { QueryClient } from "@tanstack/react-query";

import { roomAppsApi, type AppsOverview, type ChatMode } from "@/api/roomApps";
import { roomsApi, type Bootstrap, type Room } from "@/api/rooms";
import { toast, useToastStore } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { BOOTSTRAP_KEY, patchRoom, updateBootstrap, upsertRoom } from "../cache";
import type { Chat } from "../chats";
import { SAME_KEY } from "../live";
import { appMode, appName, connected, isOutside, OWN, togetherWith } from "./model";

const sorry = (qc: QueryClient, err: unknown) => {
  void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
  toast.error(apiErrorMessage(err, "That didn't work. Try again."));
};

export const putOverview = (qc: QueryClient, apps: AppsOverview) => updateBootstrap(qc, (b) => ({ ...b, apps }));

function withModes(b: Bootstrap, modes: Record<string, ChatMode>): Bootstrap {
  if (!b.apps) return b;
  return {
    ...b,
    apps: {
      ...b.apps,
      rooms_mode: modes[OWN] ?? b.apps.rooms_mode,
      apps: b.apps.apps.map((a) => (a.account && modes[a.id] ? { ...a, account: { ...a.account, mode: modes[a.id] } } : a)),
    },
  };
}

export const modesNow = (b: Bootstrap): Record<string, ChatMode> => Object.fromEntries([OWN, ...connected(b).map((a) => a.id)].map((id) => [id, appMode(b, id)]));

export async function setModes(qc: QueryClient, modes: Record<string, ChatMode>): Promise<boolean> {
  updateBootstrap(qc, (b) => withModes(b, modes));
  try {
    putOverview(qc, await roomAppsApi.setModes(modes));
    void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
    return true;
  } catch (err) {
    sorry(qc, err);
    return false;
  }
}

/** What each app was before it was hidden, on this device: bringing it back
 *  brings back its Quiet too. */
const WAS = "promptly:rooms:modes-before";
function before(): Record<string, ChatMode> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(WAS) ?? "{}");
    return v && typeof v === "object" ? (v as Record<string, ChatMode>) : {};
  } catch {
    return {};
  }
}
function remember(now: Record<string, ChatMode>) {
  try {
    localStorage.setItem(WAS, JSON.stringify({ ...before(), ...Object.fromEntries(Object.entries(now).filter(([, m]) => m !== "hide")) }));
  } catch {
    /* it comes back as Show */
  }
}
const back = (app: string): ChatMode => (before()[app] === "quiet" ? "quiet" : "show");

/** One at a time: the last change is the one to undo. */
let said = "";
function change(qc: QueryClient, b: Bootstrap, to: Record<string, ChatMode>, words: string) {
  const was = modesNow(b);
  remember(was);
  useToastStore.getState().dismiss(said);
  void setModes(qc, to).then((ok) => {
    if (ok) said = toast.success(words, { action: { label: "Undo", onClick: () => void setModes(qc, was) } });
  });
}

/** A tap on an app's mark. */
export function flipApp(qc: QueryClient, b: Bootstrap, app: string) {
  const hide = appMode(b, app) !== "hide";
  change(qc, b, { [app]: hide ? "hide" : back(app) }, `${appName(b, app)} is ${hide ? "hidden" : "back"}`);
}

/** Only this one; once more: every one. */
export function onlyApp(qc: QueryClient, b: Bootstrap, app: string) {
  const now = modesNow(b);
  const all = Object.keys(now);
  const alone = all.every((x) => (now[x] !== "hide") === (x === app));
  const to = Object.fromEntries(all.map((x) => [x, alone || x === app ? (now[x] === "hide" ? back(x) : now[x]) : ("hide" as const)]));
  change(qc, b, to, alone ? "Showing every app" : `Only ${appName(b, app)}`);
}

/** One room of a chat: of another app by its mode, Rooms' own by its Mute. */
interface Loud {
  id: string;
  outside: boolean;
  mode: ChatMode | null;
  mine: { notify: Room["notify"]; muted_until: string | null; hidden: boolean };
}
async function putLevel(qc: QueryClient, x: Loud) {
  const room = x.outside ? await roomAppsApi.setChatMode(x.id, x.mode) : await roomsApi.updateMyRoom(x.id, x.mine);
  if (room) upsertRoom(qc, room);
}

/** Show, quiet or hide one chat, in every app it is of. (A chat of Rooms
 *  alone has its own Mute.) */
export async function setLevel(qc: QueryClient, chat: Chat, mode: ChatMode, opts: { say?: boolean } = {}) {
  const loud = (r: Room): Loud => ({ id: r.id, outside: isOutside(r), mode: r.own_mode ?? null, mine: { notify: r.notify, muted_until: r.muted_until ?? null, hidden: !!r.hidden } });
  const b = qc.getQueryData<Bootstrap>(BOOTSTRAP_KEY);
  const all = b ? togetherWith(b, chat.room) : chat.rooms;
  const was = all.map(loud);
  const mine: Loud["mine"] = { notify: mode === "show" ? "all" : "none", muted_until: null, hidden: mode === "hide" };
  for (const r of all) patchRoom(qc, r.id, (x) => ({ ...x, ...(isOutside(x) ? { own_mode: mode, mode, muted: false, hidden: mode === "hide" } : mine), pinned_at: mode === "hide" ? null : x.pinned_at }));
  try {
    for (const w of was) await putLevel(qc, { ...w, mode, mine });
  } catch (err) {
    return sorry(qc, err);
  }
  if (opts.say === false) return;
  const undo = () =>
    void (async () => {
      try {
        for (const w of was) await putLevel(qc, w);
      } catch (err) {
        sorry(qc, err);
      }
    })();
  toast.success(mode === "hide" ? `${chat.title} is hidden. Bring it back from Your chat apps` : mode === "quiet" ? `${chat.title} is in Quiet` : `You'll hear from ${chat.title}`, { action: { label: "Undo", onClick: undo } });
}

/** "Mark all read": here, and only here. */
export async function readAll(qc: QueryClient, chats: Chat[]) {
  const ids = chats.flatMap((c) => [...c.rooms, ...c.topics]).filter((r) => r.unread > 0).map((r) => r.id);
  if (!ids.length) return;
  for (const id of ids) patchRoom(qc, id, (r) => ({ ...r, unread: 0, mentions: 0, last_read_seq: r.last_seq }));
  try {
    await roomAppsApi.readAll(ids);
  } catch (err) {
    sorry(qc, err);
  }
}

export async function joinChats(qc: QueryClient, ids: string[], name: string) {
  try {
    putOverview(qc, await roomAppsApi.join(ids));
    void qc.invalidateQueries({ queryKey: SAME_KEY });
    toast.success(`${name} is one chat now`, { action: { label: "Undo", onClick: () => void splitChat(qc, ids[ids.length - 1]) } });
    return true;
  } catch (err) {
    toast.error(apiErrorMessage(err, "They couldn't be put together. Try again."));
    return false;
  }
}

export async function splitChat(qc: QueryClient, id: string, words?: string) {
  try {
    putOverview(qc, await roomAppsApi.split(id));
    void qc.invalidateQueries({ queryKey: SAME_KEY });
    if (words) toast.success(words);
  } catch (err) {
    toast.error(apiErrorMessage(err, "That didn't work. Try again."));
  }
}
