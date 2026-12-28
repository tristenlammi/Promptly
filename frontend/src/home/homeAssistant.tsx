import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Lightbulb } from "lucide-react";

import { homeApi, type Home } from "@/api/home";
import { Sheet } from "@/components/shared/Sheet";

/**
 * Where new lights, rooms and names are made: in Home Assistant itself.
 * Promptly shows them by themselves; this is only the way there.
 */

/** The address as this browser can open it; ``null`` when it probably can't. */
export function openable(address: string, page: Pick<Location, "protocol" | "hostname"> = window.location): string | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  // The server's own word for "the computer I run on": from here that's the computer this page came from.
  if (/(^|\.)docker\.internal$/.test(url.hostname)) {
    if (page.protocol !== "http:") return null;
    url.hostname = page.hostname;
  }
  return url.origin + url.pathname.replace(/\/+$/, "");
}

export const connectionKey = (home: Home) => ["home", "connection", home.id, home.boxes[0]?.id];
/** Where it is and how it's going: only whoever looks after the home is told. */
export function useConnection(home: Home) {
  const box = home.boxes[0];
  return useQuery({ queryKey: connectionKey(home), queryFn: () => homeApi.connection(home.id, box.id), enabled: !!box && home.can_manage, staleTime: 60_000 });
}

export function OpenHomeAssistant({ home, children = "Open Home Assistant", className = "hm-btn go" }: { home: Home; children?: string; className?: string }) {
  const { data } = useConnection(home);
  const to = data ? openable(data.address) : null;
  if (!to) return null;
  return <a className={className} href={to} target="_blank" rel="noopener noreferrer">{children}<ExternalLink className="h-4 w-4" aria-hidden /></a>;
}

export function AddSheet({ open, home, onClose }: { open: boolean; home: Home; onClose: () => void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Add a device" size="sm">
      <div className="hm hm-stack pb-2">
        <div className="hm-door !h-32"><span className="hm-bolt !h-24 !w-24"><Lightbulb width={36} height={36} aria-hidden /></span></div>
        <p className="text-[15px]">Add it in Home Assistant, and put it in a room there. It shows up here by itself, a moment later.</p>
        <OpenHomeAssistant home={home}>Add it in Home Assistant</OpenHomeAssistant>
      </div>
    </Sheet>
  );
}
