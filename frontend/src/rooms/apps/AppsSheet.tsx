/**
 * "Your chat apps": how much you hear of each, connecting one, and the chats
 * you've put out of sight. Behind an app's name: whose account it is, whether
 * people hear that you've read them, and disconnecting it.
 */
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { roomAppsApi, type ChatApp, type ChatMode } from "@/api/roomApps";
import type { Bootstrap } from "@/api/rooms";
import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { Dialog } from "@/components/shared/Dialog";
import { IconButton } from "@/components/shared/IconButton";
import { Segmented } from "@/components/shared/Segmented";
import { ToggleRow } from "@/components/shared/Toggle";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { BOOTSTRAP_KEY, updateBootstrap } from "../cache";
import { dmChat } from "../chats";
import { putOverview, setLevel, setModes } from "./actions";
import { AppMark } from "./marks";
import { appMode, appOf, begun, connected, isOutside, OWN } from "./model";
import { SignIn } from "./SignIn";

const MODES: { value: ChatMode; label: string }[] = [
  { value: "show", label: "Show" },
  { value: "quiet", label: "Quiet" },
  { value: "hide", label: "Hide" },
];

type Page = { what: "all" } | { what: "app" | "signin"; app: string };

export function AppsSheet({ b, open, onClose, start }: { b: Bootstrap; open: boolean; onClose: () => void; start?: string | null }) {
  const [page, setPage] = useState<Page>({ what: "all" });
  const apps = b.apps?.apps ?? [];
  // "Sign in again" goes straight there.
  useEffect(() => {
    if (open) setPage(start && apps.some((a) => a.id === start) ? { what: "signin", app: start } : { what: "all" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as it opens
  }, [open]);
  const app = page.what === "all" ? undefined : apps.find((a) => a.id === page.app);
  const back = () => setPage({ what: "all" });
  const title = !app ? "Your chat apps" : page.what === "signin" ? `Connect ${app.name}` : app.name;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      // Half a sign-in isn't lost to a tap beside it.
      dismissible={page.what !== "signin"}
      size="lg"
      label={title}
      title={
        app ? (
          <span className="-ml-2 flex items-center gap-1">
            <IconButton label="Back to your chat apps" icon={ArrowLeft} onClick={back} />
            {title}
          </span>
        ) : (
          title
        )
      }
    >
      {!app ? <All b={b} onPage={setPage} /> : page.what === "signin" ? <SignIn key={app.id} app={app} onDone={onClose} onBack={back} /> : <One app={app} onAgain={() => setPage({ what: "signin", app: app.id })} onGone={back} />}
    </Dialog>
  );
}

const chatsWord = (n: number) => `${n} ${n === 1 ? "chat" : "chats"}`;

function Row({ app, name, second, children }: { app: string; name: ReactNode; second: string; children: ReactNode }) {
  return (
    <div className="rm-set">
      <AppMark app={app} name={typeof name === "string" ? name : app} size={36} />
      {typeof name === "string" ? (
        <span className="rm-set-name">
          <b>{name}</b>
          <small>{second}</small>
        </span>
      ) : (
        name
      )}
      {children}
    </div>
  );
}

function All({ b, onPage }: { b: Bootstrap; onPage: (p: Page) => void }) {
  const qc = useQueryClient();
  const on = connected(b);
  const rest = b.apps?.apps.filter((a) => !a.account) ?? [];
  const count = (app: string) => (app === OWN ? b.spaces.length : 0) + b.dms.filter((r) => appOf(r) === app && begun(r)).length;
  const hidden = b.dms.filter((r) => isOutside(r) && r.own_mode === "hide");
  const mode = (app: string, name: string) => <Segmented label={`${name}: how much you hear`} value={appMode(b, app)} onChange={(m) => void setModes(qc, { [app]: m })} options={MODES} className="rm-set-seg" />;
  const grouped = !!b.apps?.grouped;
  const setGrouped = async (g: boolean) => {
    updateBootstrap(qc, (x) => (x.apps ? { ...x, apps: { ...x.apps, grouped: g } } : x));
    try {
      putOverview(qc, await roomAppsApi.setGrouped(g));
    } catch (err) {
      void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      toast.error(apiErrorMessage(err, "That didn't work. Try again."));
    }
  };
  return (
    <div className="pb-2">
      {on.length > 0 && (
        <Row app={OWN} name="Rooms" second={chatsWord(count(OWN))}>
          {mode(OWN, "Rooms")}
        </Row>
      )}
      {on.map((a) => (
        <Row
          key={a.id}
          app={a.id}
          name={
            <button type="button" className="rm-set-name rm-set-open" onClick={() => onPage({ what: "app", app: a.id })} aria-label={`${a.name}: account and settings`}>
              <b>
                {a.name} <ChevronRight aria-hidden />
              </b>
              <small>{STATE[a.account!.state] ?? a.account!.partly ?? chatsWord(count(a.id))}</small>
            </button>
          }
          second=""
        >
          {mode(a.id, a.name)}
        </Row>
      ))}
      {rest.length > 0 && (
        <>
          <h3 className="rm-set-h">Add an app</h3>
          {rest.map((a) => (
            <Row key={a.id} app={a.id} name={a.name} second="Unofficial. Your account could be limited">
              <Button onClick={() => onPage({ what: "signin", app: a.id })} aria-label={`Connect ${a.name}`}>
                Connect
              </Button>
            </Row>
          ))}
        </>
      )}
      {on.length > 0 && (
        <>
          <h3 className="rm-set-h">The list</h3>
          <Segmented label="How chats are listed" value={grouped ? "app" : "all"} onChange={(v) => void setGrouped(v === "app")} options={[{ value: "all", label: "All together" }, { value: "app", label: "Grouped by app" }]} className="w-full" />
        </>
      )}
      {hidden.length > 0 && (
        <>
          <h3 className="rm-set-h">Hidden chats</h3>
          {hidden.map((r) => {
            const chat = dmChat(b, r, true);
            const only = { ...chat, rooms: [r] };
            return (
              <Row key={r.id} app={appOf(r)} name={chat.title} second={r.group ? "A group" : "One person"}>
                <Button onClick={() => void setLevel(qc, only, "show", { say: false })} aria-label={`Show ${chat.title}`}>
                  Show
                </Button>
              </Row>
            );
          })}
        </>
      )}
      <p className="ui-small pt-4">{on.length > 0 ? "Hiding an app only changes what you see. Chats stay connected and nothing is deleted. Messages pass through your Promptly server, and its AI never reads them." : "Your chats from another app come into Rooms, beside your own. Only you see them. Messages pass through your Promptly server, and its AI never reads them."}</p>
    </div>
  );
}

const STATE: Partial<Record<string, string>> = { asks: "Needs you to sign in again", waiting: "Reconnecting by itself", off: "Not connected. Its chats are kept here" };

/** One connected app. */
function One({ app, onAgain, onGone }: { app: ChatApp; onAgain: () => void; onGone: () => void }) {
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const acc = app.account;
  if (!acc) return null;
  const marks = async (on: boolean) => {
    updateBootstrap(qc, (x) => (x.apps ? { ...x, apps: { ...x.apps, apps: x.apps.apps.map((a) => (a.id === app.id && a.account ? { ...a, account: { ...a.account, read_marks: on } } : a)) } } : x));
    try {
      putOverview(qc, await roomAppsApi.setReadMarks(app.id, on));
    } catch (err) {
      void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      toast.error(apiErrorMessage(err, "That didn't work. Try again."));
    }
  };
  const leave = async (forget: boolean) => {
    setBusy(true);
    try {
      putOverview(qc, await roomAppsApi.disconnect(app.id, forget));
      await qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      toast.success(forget ? `${app.name} is disconnected, and its chats are gone from here` : `${app.name} is disconnected`);
      setAsking(false);
      onGone();
    } catch (err) {
      toast.error(apiErrorMessage(err, `${app.name} couldn't be disconnected just now. Try again.`));
    } finally {
      setBusy(false);
    }
  };
  const off = acc.state === "off";
  return (
    <div className="flex flex-col gap-4 pb-2">
      <div className="flex items-center gap-4">
        <AppMark app={app.id} name={app.name} size={48} />
        <span className="min-w-0 flex-1">
          <b className="block truncate font-semibold">{acc.name || app.name}</b>
          <span className="ui-small">{STATE[acc.state] ?? acc.partly ?? "Connected"}</span>
        </span>
        {(off || acc.state === "asks") && (
          <Button variant="primary" onClick={onAgain}>
            Sign in
          </Button>
        )}
      </div>
      {!off && <ToggleRow title="Tell people when I've read their messages" detail="Only for a chat you've opened. Off: nobody there sees that you did." checked={acc.read_marks} onChange={(v) => void marks(v)} className="-mx-3" />}
      {app.leaves && !off && <p className="ui-small">{app.leaves}</p>}
      <div>
        <Button onClick={() => setAsking(true)}>
          {off ? "Remove its chats from here" : `Disconnect ${app.name}`}
        </Button>
      </div>
      <Dialog
        open={asking}
        onClose={() => !busy && setAsking(false)}
        size="sm"
        title={off ? `Remove the ${app.name} chats?` : `Disconnect ${app.name}?`}
        footer={
          <div className="flex w-full flex-col gap-2">
            {!off && (
              <Button disabled={busy} onClick={() => void leave(false)}>
                Disconnect and keep the chats here
              </Button>
            )}
            <Button variant="danger" disabled={busy} onClick={() => void leave(true)}>
              {off ? "Remove them" : "Disconnect and remove them here"}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </div>
        }
      >
        <p>{off ? "They go from this server for good." : "Promptly signs out and forgets the sign-in."} In {app.name} itself nothing is deleted.</p>
        {busy && (
          <Callout tone="info" className="mt-3">
            One moment…
          </Callout>
        )}
      </Dialog>
    </div>
  );
}
