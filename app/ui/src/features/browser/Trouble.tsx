import { CloudOff, Compass, Download, Hourglass, PlugZap, RefreshCcwDot, RotateCw, ServerCrash, ShieldAlert, Unplug, Wrench, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import type { PpTrouble, PpWebTab } from "@/lib/shell";
import { usePageSize } from "./Site";
import { hostOf, web } from "./store";

interface Said {
  icon: LucideIcon;
  title: string;
  text: string;
  /** For somebody who helps. */
  code?: string;
}

const CERTIFICATE: Record<string, string> = {
  expired: "Its certificate has run out. A site that is looked after renews it in time.",
  name: "Its certificate belongs to another address.",
  invalid: "Its certificate was not made by anyone this computer trusts.",
  revoked: "Its certificate was taken back, which happens when it was stolen or misused.",
};

/** A machine at home: there a certificate of its own making is nothing unusual. */
export const atHome = (host: string) => /^(10|127|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(host) || /\.(local|lan|home|internal|home\.arpa)$/.test(host) || !host.includes(".");

/** What to tell the person, without a word that only means something to a programmer. */
export function told({ kind, why, status, url }: PpTrouble, online: boolean): Said {
  const host = hostOf(url).replace(/^www\./, "") || "This page";
  const home = atHome(host);
  if (!online && !home && kind !== "unsafe" && kind !== "crashed" && kind !== "saved") return { icon: CloudOff, title: "You're offline", text: "This page opens by itself as soon as the connection is back." };
  switch (kind) {
    case "name":
      return { icon: Compass, title: `There is no site at ${host}`, text: "Check the address for a slip, or search for it." };
    case "refused":
      return { icon: Unplug, title: `${host} doesn't answer`, text: home ? "The machine may be off, or the service on it not running." : "The site may be down for a moment." };
    case "slow":
      return { icon: Hourglass, title: `${host} takes too long`, text: home ? "The machine may be off, or on another network than this computer." : "The site may be busy, or your connection slow." };
    case "cut":
      return { icon: PlugZap, title: "The connection was cut", text: `${host} hung up before the page was here.` };
    case "saved":
      return { icon: Download, title: "This is a download", text: "You'll find it under Downloads, at the top." };
    case "loop":
      return { icon: RefreshCcwDot, title: `${host} goes round in circles`, text: "It keeps sending the browser from one address to the next. Clearing what it saved here usually helps, and signs you out there." };
    case "crashed":
      return { icon: Wrench, title: "This page stopped working", text: "Your other tabs are fine." };
    case "unsafe":
      return { icon: ShieldAlert, title: `This may not be the real ${host}`, text: `${CERTIFICATE[why ?? ""] ?? CERTIFICATE.invalid} Somebody in between could read what you type.` };
    case "http":
      if (status === 404 || status === 410) return { icon: Compass, title: "There is no such page", text: `${host} has nothing at this address any more.`, code: `${status}` };
      if (status === 401 || status === 403) return { icon: ShieldAlert, title: `${host} doesn't let you in`, text: "You may have to sign in there first.", code: `${status}` };
      return { icon: ServerCrash, title: `${host} has a problem`, text: "It is on their side. Try again in a little while.", code: `${status}` };
    default:
      return { icon: Unplug, title: "This page could not be opened", text: "Try it once more." };
  }
}

/** What stands in a tab when its page did not come. */
export function Trouble({ tab, trouble }: { tab: PpWebTab; trouble: PpTrouble }) {
  const [online, setOnline] = useState(navigator.onLine);
  const [sure, setSure] = useState(false);
  const { kind, url } = trouble;
  const waits = !online && kind !== "unsafe" && kind !== "crashed" && kind !== "saved";
  useEffect(() => {
    const now = () => setOnline(navigator.onLine);
    window.addEventListener("online", now);
    window.addEventListener("offline", now);
    return () => {
      window.removeEventListener("online", now);
      window.removeEventListener("offline", now);
    };
  }, []);
  const [was, setWas] = useState(waits);
  useEffect(() => {
    if (was && !waits && online) void web("reload", { id: tab.id });
    setWas(waits);
  }, [was, waits, online, tab.id]);

  const size = usePageSize();
  const said = told(trouble, online);
  const host = hostOf(url);
  const again = () => void web("reload", { id: tab.id });
  const Icon = said.icon;
  return (
    <div className="trouble" role="alert" style={{ zoom: size / 100 }}>
      <div>
        <Icon className="big" aria-hidden />
        <h2>{said.title}</h2>
        <p>{said.text}</p>
        {kind === "unsafe" ? (
          <>
            <div className="do">
              {atHome(host) && trouble.why !== "revoked" ? (
                <Button variant="primary" loading={tab.loading} onClick={() => void web("trust", { id: tab.id, on: true })}>
                  Open it, it's mine
                </Button>
              ) : (
                <Button variant="primary" onClick={() => void web(tab.back || trouble.held ? "back" : "close", { id: tab.id })}>
                  {tab.back || trouble.held ? "Go back" : "Close this tab"}
                </Button>
              )}
              <Button variant="ghost" loading={tab.loading && !atHome(host)} onClick={again}>
                Try again
              </Button>
            </div>
            {atHome(host) ? (
              <p className="small">On your own network this is common. The app remembers this certificate, and warns you if it ever changes.</p>
            ) : trouble.why === "revoked" ? null : sure ? (
              <p className="small">
                Don't type a password or anything private there.{" "}
                <button type="button" onClick={() => void web("trust", { id: tab.id, on: true })}>
                  Open {host}
                </button>
              </p>
            ) : (
              <p className="small">
                <button type="button" onClick={() => setSure(true)}>
                  Open it anyway
                </button>
              </p>
            )}
          </>
        ) : kind === "saved" ? (
          <div className="do">
            <Button variant="primary" onClick={() => void web("close", { id: tab.id })}>
              Close this tab
            </Button>
          </div>
        ) : (
          <div className="do">
            <Button variant="primary" icon={<RotateCw />} loading={tab.loading} onClick={again}>
              {kind === "crashed" ? "Load it again" : "Try again"}
            </Button>
            {kind === "name" && online ? (
              <Button variant="ghost" onClick={() => void web("go", { id: tab.id, text: host.replace(/^www\./, ""), kind: "search" })}>
                Search for it
              </Button>
            ) : null}
            {kind === "loop" ? (
              <Button variant="ghost" onClick={() => void web("site-clear", { id: tab.id })}>
                Clear what it saved
              </Button>
            ) : null}
          </div>
        )}
        {said.code ? <p className="small">The site's own code for this is {said.code}.</p> : null}
      </div>
    </div>
  );
}
