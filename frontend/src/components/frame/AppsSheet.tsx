import { Bell, ChevronRight, ExternalLink, Pin, PinOff, Settings, Store } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";
import { Menu, useContextMenu } from "@/components/shared/Menu";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useBell, useBellActions } from "@/hooks/useBell";
import { useNavBadges } from "@/hooks/useNavBadges";
import { useAllApps, useNavApps, type NavApp } from "@/items/navApps";

import { colourItem } from "./AppColour";
import { AppFace, dockLabel, shortName, type DockIcons } from "./dockParts";
import { useFrame } from "./dockState";
import { MeMenu, MyFace } from "./MeMenu";
import { NewsRow } from "./News";
import { Rise } from "./Rise";

/** All apps: what's new on top, then every app from A to Z. On a phone you are here too. */
export function AppsSheet() {
  const open = useFrame((s) => s.panel === "apps");
  const set = useFrame((s) => s.open);
  const close = () => set(null);
  return (
    <Rise open={open} onClose={close} label="All apps" at="[data-all-apps]" dim className="p-[18px] max-md:px-2.5 max-md:py-3.5">
      {open && <Inside close={close} />}
    </Rise>
  );
}

function Inside({ close }: { close: () => void }) {
  const phone = useIsMobile();
  const navigate = useNavigate();
  const { data: bell } = useBell();
  const { readAll } = useBellActions();
  const show = useFrame((s) => s.show);
  const { all } = useAllApps();
  // By the name that stands under the icon. The dock has their own order.
  const apps = useMemo(() => [...all].sort((a, b) => shortName(a).localeCompare(shortName(b), undefined, { sensitivity: "base" })), [all]);
  const { iconStyle, pinned, toggle } = useNavApps();
  const menu = useContextMenu<NavApp>();
  const held = menu.target;
  const badges = useNavBadges(useMemo(() => all.map((a) => a.id), [all]));
  const lines = bell?.lines ?? [];
  const news = lines.filter((n) => n.unread).slice(0, 3);
  // All that isn't here is behind the one button that says how much it is.
  const more = lines.length - news.length;
  const toNews = () => {
    close();
    show("inbox");
  };
  const [me, setMe] = useState(false);
  const [face, setFace] = useState<HTMLButtonElement | null>(null);
  const grid = useRef<HTMLDivElement>(null);

  // The arrows go through the apps; the first has the keyboard at once.
  useEffect(() => {
    if (!phone) grid.current?.querySelector<HTMLElement>("a")?.focus({ preventScroll: true });
  }, [phone]);
  const keys = (e: React.KeyboardEvent) => {
    const cols = phone ? 4 : 6;
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[e.key];
    if (!by) return;
    const stops = [...(grid.current?.querySelectorAll<HTMLElement>("a") ?? [])];
    const next = stops[stops.indexOf(document.activeElement as HTMLElement) + by];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  return (
    <div className="promptly-scroll min-h-0 overflow-y-auto">
      {news.length > 0 && (
        <section aria-label="What's new" className="mb-3">
          <div className="flex items-center justify-between px-2 pb-1">
            <h2 className="ui-heading">What&apos;s new</h2>
            <Button size="sm" variant="ghost" onClick={() => void readAll()}>
              Mark all as read
            </Button>
          </div>
          {news.map((n) => (
            <NewsRow key={n.id} line={n} onLeave={close} />
          ))}
          {more > 0 && (
            <Button size="sm" variant="ghost" className="ml-1 mt-0.5" rightIcon={<ChevronRight className="h-4 w-4" />} onClick={toNews}>
              {more} more
            </Button>
          )}
        </section>
      )}
      <div className="flex items-center justify-between px-2 pb-1.5">
        <h2 className="ui-heading">Apps</h2>
        <div className="flex items-center gap-0.5">
          {(news.length === 0 || more === 0) && <IconButton label="What's new" icon={Bell} onClick={toNews} />}
          <IconButton
            label="Get and arrange apps"
            icon={Store}
            onClick={() => {
              close();
              navigate("/apps");
            }}
          />
          <IconButton
            label="Settings"
            icon={Settings}
            onClick={() => {
              close();
              navigate("/settings");
            }}
          />
          {phone && (
            <button ref={setFace} type="button" onClick={() => setMe((o) => !o)} aria-label="You" aria-haspopup="menu" aria-expanded={me} className="ui-ib">
              <MyFace size={28} />
            </button>
          )}
        </div>
      </div>
      <div ref={grid} className="apps-grid" onKeyDown={keys}>
        {apps.map((a) => (
          <Link key={a.id} to={a.to} onClick={close} onContextMenu={(e) => menu.open(e, a)} aria-label={dockLabel(a, badges[a.id])} className="apps-one">
            <AppFace app={a} icons={iconStyle as DockIcons} size={42} n={badges[a.id]} />
            <span>{shortName(a)}</span>
          </Link>
        ))}
      </div>
      <Menu
        {...menu.menuProps}
        label={held?.name}
        items={
          held
            ? [
                { label: "Open in a new tab", icon: ExternalLink, onSelect: () => window.open(held.to, "_blank", "noopener") },
                { type: "divider" },
                { label: pinned.includes(held.id) ? "Take off the dock" : "Keep in the dock", icon: pinned.includes(held.id) ? PinOff : Pin, onSelect: () => void toggle(held.id) },
                iconStyle === "color" && colourItem(held),
              ]
            : []
        }
      />
      {phone && <MeMenu open={me} onClose={() => setMe(false)} anchor={face} onPick={close} />}
    </div>
  );
}
