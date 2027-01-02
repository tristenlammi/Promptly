import { Briefcase, ChevronsUpDown, CodeXml, GraduationCap, Heart, House, Settings2, Star, User, Wallet, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { DropdownMenu } from "@/components/ui";
import { openAppSettings } from "@/features/promptly/store";
import { cn } from "@/lib/cn";
import type { PpWebProfile, PpWebState } from "@/lib/shell";
import { keyText } from "@/lib/keys/chords";
import { useChatStore } from "./chat/chats";
import { loadMarks, useWebStore, web } from "./store";

/** The pictures a profile can have. The shell knows them by the same names (`web/profiles.rs`). */
export const PROFILE_ICONS: Record<string, { icon: LucideIcon; label: string }> = {
  user: { icon: User, label: "Person" },
  work: { icon: Briefcase, label: "Work" },
  home: { icon: House, label: "Home" },
  school: { icon: GraduationCap, label: "School" },
  heart: { icon: Heart, label: "Heart" },
  money: { icon: Wallet, label: "Money" },
  code: { icon: CodeXml, label: "Code" },
  star: { icon: Star, label: "Star" },
};

export function ProfileTile({ of, size = 20 }: { of: Pick<PpWebProfile, "colour" | "icon">; size?: number }) {
  const Icon = (PROFILE_ICONS[of.icon] ?? PROFILE_ICONS.user!).icon;
  return (
    <span aria-hidden className="grid shrink-0 place-items-center text-white" style={{ width: size, height: size, borderRadius: size * 0.3, background: `var(--tile-${of.colour})` }}>
      <Icon style={{ width: size * 0.6, height: size * 0.6, color: "#fff" }} strokeWidth={2} />
    </span>
  );
}

/** Which profile this is, under its tabs, and the way to the others. Not there while there is one. */
export function ProfileButton({ state, rail }: { state: PpWebState; rail: boolean }) {
  const open = useWebStore((s) => s.profiles);
  const { profile } = state;
  const here = profile?.list.find((p) => p.no === profile.now);
  if (!profile || !here) return null;
  const came = profile.now === 0 ? 0 : (profile.came ?? 0);
  const news = came === 1 ? "1 new tab from another device" : `${came} new tabs from another device`;
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(profiles) => useWebStore.setState({ profiles })}
      side="top"
      align="start"
      trigger={
        <button type="button" className={cn("who", rail && "small")} title={`Profile: ${here.name} (${keyText("mod+shift+m")})${came ? `. ${profile.list[0]?.name}: ${news}` : ""}`} aria-label={`Profile: ${here.name}. Change it${came ? `. ${profile.list[0]?.name} has ${news}` : ""}`}>
          <span className="tile">
            <ProfileTile of={here} />
            {came ? <i className="dot" /> : null}
          </span>
          {rail ? null : (
            <>
              <span className="n">{here.name}</span>
              <ChevronsUpDown className="i" />
            </>
          )}
        </button>
      }
      items={[
        ...profile.list.map((p, i) => ({
          label: p.no === here.no ? <b className="font-semibold">{p.name}</b> : p.no === 0 && came ? <>{p.name} <span className="text-fg-subtle">({came} new)</span></> : p.name,
          icon: <ProfileTile of={p} size={18} />,
          chord: i < 9 ? `mod+shift+${i + 1}` : undefined,
          onSelect: () => void web("profile", { id: p.no }),
        })),
        {},
        { label: "Profiles…", icon: <Settings2 />, onSelect: () => openAppSettings("browser-devices") },
      ]}
    />
  );
}

/** Another profile is shown: its tabs come in from the side it is on, and what the page had of the
 *  last one's goes. */
export function useProfileChange(state: PpWebState, body: React.RefObject<HTMLElement | null>) {
  const now = state.profile?.now;
  const at = state.profile?.list.findIndex((p) => p.no === now) ?? 0;
  const was = useRef({ now, at });
  useLayoutEffect(() => {
    const had = was.current;
    was.current = { now, at };
    if (had.now === undefined || now === undefined || had.now === now) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const from = at > had.at ? 14 : -14;
    for (const e of body.current?.querySelectorAll<HTMLElement>(".pins, .tl, .marks") ?? [])
      e.animate?.([{ opacity: 0, transform: `translateX(${from}px)` }, { opacity: 1, transform: "none" }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" });
  }, [now, at, body]);
  const first = useRef(now);
  useEffect(() => {
    if (first.current === now) return;
    first.current = now;
    useWebStore.setState({ icons: {}, marks: [] });
    useChatStore.setState({ off: {} });
    void web("icons").then((icons) => icons && useWebStore.setState({ icons: icons as Record<string, string> }));
    void loadMarks();
  }, [now]);
}
