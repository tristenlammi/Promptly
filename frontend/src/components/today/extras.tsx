import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Download, X } from "lucide-react";

import { authApi } from "@/api/auth";
import { JOIN_SETUP_KEY, joinApi } from "@/api/invites";
import { recentsApi } from "@/api/recents";
import { SETUP_QUERY_KEY, setupApi, type SetupChecklist, type SetupRow } from "@/api/setup";
import { IconButton } from "@/components/shared/IconButton";
import { ProgressBar } from "@/components/shared/Progress";
import { Tile } from "@/components/shared/Tile";
import { whatIsLeft } from "@/join/plan";
import { desktopInfo } from "@/lib/desktop";
import { useInstallPrompt } from "@/lib/installPrompt";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import type { BoardTile } from "@/components/board/Board";
import { fits, listRows } from "@/components/board/layout";
import { AppMark, Line, Lines } from "./parts";
import { RECENTS_KEY, RecentMark, recentWords, useRecents } from "./recents";

/** Tiles that don't come from ``/api/today``: what was opened last, what a
 *  half-done setup still needs, and where to begin. */

type Def = Omit<BoardTile, "key" | "label">;

const LinkButton = ({ to, children, main, label }: { to: string; children: ReactNode; main?: boolean; label?: string }) => (
  <Link to={to} aria-label={label} className="ui-btn ui-reach" data-variant={main ? "primary" : "secondary"} data-size="sm">
    {children}
  </Link>
);

// ------------------------------------------------------------- opened last

export function useRecentTile(on: boolean): Def | undefined {
  const qc = useQueryClient();
  const { data } = useRecents(on);
  if (!on || !data?.length) return undefined;
  const clear = async () => {
    try {
      await recentsApi.clear();
      qc.setQueryData(RECENTS_KEY, []);
    } catch (err) {
      toast.error(apiErrorMessage(err, "Couldn't clear that."));
    }
  };
  return {
    w: 1,
    h: listRows(Math.min(5, data.length), 44),
    full: true,
    body: (r) => (
      <Tile title="Go on with" aside={<IconButton label="Clear this list" icon={X} onClick={() => void clear()} className="!-my-2 !-mr-2" />}>
        <Lines two={r.w > 1}>
          {data.slice(0, r.phone ? 5 : fits(r.h, 44) * Math.min(2, r.w)).map((e) => (
            <Line key={`${e.kind}:${e.id}`} to={e.url} lead={<RecentMark e={e} />} title={e.title} second={recentWords(e)} />
          ))}
        </Lines>
      </Tile>
    ),
  };
}

// ----------------------------------------------------------- setting it up

const ORDER: SetupRow["group"][] = ["essential", "recommended", "outside", "extra"];

/** For admins: what a skipped or half-done setup still needs. Gone when
 *  nothing is left, or for good on the cross (the list stays in Settings). */
export function useSetupTile(on: boolean): Def | undefined {
  const isAdmin = useAuthStore((s) => s.user?.role === "admin") && on;
  const setUser = useAuthStore((s) => s.setUser);
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: SETUP_QUERY_KEY, queryFn: setupApi.checklist, enabled: isAdmin, staleTime: 60_000 });
  if (!isAdmin || !data || data.dismissed || data.left === 0) return undefined;
  const todo = data.rows.filter((r) => r.status === "todo" || r.status === "problem").sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group));
  const dismiss = async () => {
    qc.setQueryData<SetupChecklist>(SETUP_QUERY_KEY, { ...data, dismissed: true });
    try {
      setUser(await authApi.updatePreferences({ setup_card_dismissed: true }));
    } catch {
      // Not saved: it comes back next time, which is the honest outcome.
      void qc.invalidateQueries({ queryKey: SETUP_QUERY_KEY });
    }
  };
  const mute = data.rows.some((r) => r.id === "provider" && r.status !== "done");
  return {
    w: 1,
    h: 4,
    full: true,
    fixed: true,
    body: () => (
      <div data-testid="today-setup-card" className="grid">
        <Tile title="Finish setting up" aside={<IconButton label="Hide this (the list stays in Settings, under This Promptly)" icon={X} onClick={() => void dismiss()} className="!-my-2 !-mr-2" />} foot={<Link to="/settings/server" className="hover:text-[var(--text)]">{todo.length > 3 ? `See all ${todo.length} things left` : "See the whole list"}</Link>}>
          <ProgressBar value={data.done / Math.max(1, data.total)} label={`${data.done} of ${data.total} done`} className="mb-1.5 mt-1" />
          {mute && <p className="tl-second">Promptly can't answer yet.</p>}
          {todo.slice(0, 3).map((r) => (
            <div key={r.id} className="flex min-h-[44px] items-center gap-2 text-sm">
              <span className="line-clamp-2 min-w-0 flex-1">{r.title}</span>
              {r.to && r.action && (
                <LinkButton to={r.to} label={`${r.action}: ${r.title}`}>
                  {r.action}
                </LinkButton>
              )}
            </div>
          ))}
        </Tile>
      </div>
    ),
  };
}

/** For someone who joined with an invite and put some of the setup off. */
export function useJoiningTile(on: boolean): Def | undefined {
  const joining = useAuthStore((s) => s.user?.settings?.joining);
  const patchSettings = useAuthStore((s) => s.patchSettings);
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: JOIN_SETUP_KEY, queryFn: joinApi.setup, enabled: !!joining && on, staleTime: 60_000 });
  if (!on || !joining || !data?.card) return undefined;
  const dismiss = async () => {
    try {
      qc.setQueryData(JOIN_SETUP_KEY, await joinApi.dismiss());
      patchSettings({ joining: undefined });
    } catch {
      toast.error("Couldn't save that. Try again in a moment.");
    }
  };
  return {
    w: 1,
    h: 2,
    full: true,
    fixed: true,
    body: () => (
      <div data-testid="today-joining-card" className="grid">
        <Tile title="Finish setting up" to="/welcome" aside={<IconButton label="Don't show this again" icon={X} onClick={() => void dismiss()} className="!-my-2 !-mr-2" />}>
          <p className="tl-say">Still to do: {whatIsLeft(data.steps)}.</p>
        </Tile>
      </div>
    ),
  };
}

const NUDGE = "promptly.today.install-nudge.dismissed";
function nudgedBefore(): boolean {
  try {
    return localStorage.getItem(NUDGE) === "1";
  } catch {
    return false;
  }
}

/** "Put Promptly on this device", for people using it in a browser tab. */
export function useInstallTile(on: boolean): Def | undefined {
  const { standalone, installed, ios } = useInstallPrompt();
  const [hidden, setHidden] = useState(nudgedBefore);
  // Inside Promptly for Windows it already is an app. Nothing until that's known.
  const [inTab, setInTab] = useState(false);
  useEffect(() => {
    let here = true;
    void desktopInfo().then((app) => here && setInTab(!app));
    return () => void (here = false);
  }, []);
  if (!on || !inTab || standalone || installed || hidden) return undefined;
  const dismiss = () => {
    setHidden(true);
    try {
      localStorage.setItem(NUDGE, "1");
    } catch {
      // Private mode: it just comes back next time.
    }
  };
  return {
    w: 1,
    h: 2,
    fixed: true,
    full: true,
    body: () => (
      <div data-testid="today-install-nudge" className="grid">
        <Tile title="As an app" aside={<IconButton label="Hide this" icon={X} onClick={dismiss} className="!-my-2 !-mr-2" />} actions={<LinkButton to={ios ? "/apps/install#iphone" : "/apps/install"}>Show me how</LinkButton>}>
          <p className="tl-say flex gap-2">
            <Download className="mt-0.5 h-[18px] w-[18px] shrink-0 text-[var(--text-muted)]" aria-hidden />
            {ios ? "Add Promptly to your Home Screen" : "Put Promptly on this device"}
          </p>
        </Tile>
      </div>
    ),
  };
}

// ------------------------------------------------------------ to begin with

const BEGIN: { key: string; app: string; title: string; words: string; foot: string; to: string; unless: string[] }[] = [
  { key: "begin-chat", app: "chat", title: "Ask Promptly", words: "Anything you'd like to know, or have done", foot: "Start a chat", to: "/chat?new=1", unless: [] },
  { key: "begin-calendar", app: "calendar", title: "Calendar", words: "Put the first thing on it", foot: "Your day shows up here", to: "/calendar", unless: ["events"] },
  { key: "begin-notes", app: "notes", title: "Notes", words: "Write something down", foot: "Pin it, and it stays on this board", to: "/notes", unless: ["notes"] },
  { key: "begin-photos", app: "photos", title: "Photos", words: "Bring your pictures", foot: "From your phone or computer", to: "/photos", unless: ["photos"] },
  { key: "begin-apps", app: "", title: "Apps", words: "Tasks, budget, recipes, habits and more", foot: "Take what you like", to: "/apps/store", unless: ["discover"] },
];

/** A new person's board: a few places to begin, gone by themselves once the
 *  apps have something to say. */
export function beginTiles(there: string[]): BoardTile[] {
  if (there.length > 3) return [];
  return BEGIN.filter((b) => !b.unless.some((k) => there.includes(k)))
    .slice(0, 5 - Math.min(2, there.length))
    .map((b) => ({
      key: b.key,
      label: b.title,
      w: 1,
      h: 2,
      to: b.to,
      fixed: true,
      body: () => (
        <Tile mark={b.app ? <AppMark app={b.app} /> : undefined} title={b.title} foot={b.foot} to={b.to}>
          <p className="tl-say">{b.words}</p>
        </Tile>
      ),
    }));
}
