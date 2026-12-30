import { useCallback, useState, type ReactNode } from "react";

import type { Home } from "@/api/home";
import { Dialog } from "@/components/shared/Dialog";

import { DoProvider } from "./act";
import { itemsOf, nameOf, type Widget } from "./board/layout";
import { DeviceRows } from "./DeviceRow";
import { DeviceSheet } from "./DeviceSheet";
import { HomeSheets, type SheetName } from "./HomeSheets";
import { keyOf } from "./kinds";
import { RoomSheet } from "./RoomSheet";
import { ShowOnToday } from "./today/ShowOnToday";

/**
 * Around anything that shows a home's cards, and what they open: a device, a
 * room, a group, a list. Each is a window over the page (from below on a
 * phone), closed with Escape, its X or a press beside it, the top one first.
 * The Home page has one of these; on Today every card of a home has its own.
 */
export function Windows({ home, room, onRoom, children }: { home: Home; /** Which room is open, where the page's address says so. */ room?: string | null; onRoom?: (id: string | null) => void; children: ReactNode }) {
  const [device, setDevice] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SheetName | null>(null);
  const [group, setGroup] = useState<Widget | null>(null);
  const [own, setOwn] = useState<string | null>(null);
  const area = room !== undefined ? room : own;
  const toRoom = onRoom ?? setOwn;
  const open = useCallback((key: string) => {
    // A device opened from a list: the list makes way for it.
    setSheet(null);
    setDevice(key);
  }, []);
  const opened = device ? (home.entities.find((e) => keyOf(e) === device) ?? null) : null;
  return (
    <DoProvider home={home} open={open} room={toRoom} sheet={setSheet} group={setGroup}>
      {children}
      <RoomSheet home={home} id={area} onClose={() => toRoom(null)} />
      <GroupSheet home={home} w={group} onClose={() => setGroup(null)} />
      <HomeSheets home={home} open={sheet} onClose={() => setSheet(null)} />
      <DeviceSheet home={home} entity={opened} onClose={() => setDevice(null)} onOpen={(other) => setDevice(keyOf(other))} />
    </DoProvider>
  );
}

function GroupSheet({ home, w, onClose }: { home: Home; w: Widget | null; onClose: () => void }) {
  return (
    <Dialog open={w !== null} onClose={onClose} title={w ? nameOf(home, w) : undefined} size="sm">
      {w && (
        <div className="hm hm-stack">
          {itemsOf(home, w).length > 0 ? <DeviceRows home={home} list={itemsOf(home, w)} label={nameOf(home, w)} /> : <p className="hm-muted">Nothing in here yet.</p>}
          <ShowOnToday w={w} />
        </div>
      )}
    </Dialog>
  );
}
