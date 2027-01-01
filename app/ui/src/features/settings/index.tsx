import { BookOpenText, ChevronDown, History, Keyboard, Laptop, ListChecks, Palette, Plug, Shield, ShieldCheck, Info, Bot, Network, SlidersHorizontal, Users, Webhook } from "lucide-react";
import type { ReactNode } from "react";
import { PHONE_WIDTH, useWindowWidth } from "@/app/layout";
import { href, navigate } from "@/app/router";
import { Button, DropdownMenu } from "@/components/ui";
import { registerCommand, type Command } from "@/lib/commands";
import { useProjectsOn } from "@/features/promptly";
import { cn } from "@/lib/cn";
import { useWebStore } from "@/features/browser/store";
import { AboutSection } from "./AboutSection";
import { BrowserLogo, Logo, PromptlyLogo } from "@/components/Logo";
import { AppearanceSection, ProjectsAppearance } from "./AppearanceSection";
import { BrowserAppearance } from "./browser/Appearance";
import { HistorySettings } from "./browser/History";
import { ShieldSettings } from "./browser/Shield";
import { BrowserDevices, BrowserSection, BrowserSites, ForProfile, useProfileHere } from "./BrowserSection";
import { GeneralSection, ProjectsSection } from "./GeneralSection";
import { KeyboardSection } from "./KeyboardSection";
import { HelpersSection } from "./HelpersSection";
import { HooksSection } from "./HooksSection";
import { McpSection } from "./McpSection";
import { MemorySection } from "./MemorySection";
import { TeamSection } from "./TeamSection";
import { PermissionsSection } from "./PermissionsSection";
import { PrivacySection } from "./PrivacySection";
import { ProvidersSection } from "./ProvidersSection";
import { SectionTitle } from "./ui";

/*
 * Settings: `#/settings/<section>`. Each setting is saved as it changes through the settings
 * store (optimistic; the engine's error is shown and the value put back on failure).
 */


type Area = "app" | "browser" | "projects";

/** Whose settings they are. What is Promptly's own (the chats, the models, the account) is in Promptly. */
const AREAS: { id: Area; name: string; icon: ReactNode }[] = [
  { id: "app", name: "App", icon: <PromptlyLogo className="size-4" /> },
  { id: "browser", name: "Browser", icon: <BrowserLogo className="size-4" /> },
  { id: "projects", name: "Projects", icon: <Logo className="size-4" /> },
];

interface SectionDef {
  area: Area;
  id: string;
  label: string;
  icon: ReactNode;
  render: () => ReactNode;
}

const SECTIONS: SectionDef[] = [
  { area: "app", id: "general", label: "General", icon: <SlidersHorizontal />, render: () => <GeneralSection /> },
  { area: "app", id: "appearance", label: "Appearance", icon: <Palette />, render: () => <AppearanceSection /> },
  { area: "app", id: "providers", label: "Providers", icon: <Bot />, render: () => <ProvidersSection /> },
  { area: "app", id: "privacy", label: "Privacy", icon: <ShieldCheck />, render: () => <PrivacySection /> },
  { area: "app", id: "about", label: "About", icon: <Info />, render: () => <AboutSection /> },
  { area: "browser", id: "browser", label: "General", icon: <SlidersHorizontal />, render: () => <BrowserSection /> },
  { area: "browser", id: "browser-look", label: "Appearance", icon: <Palette />, render: () => <BrowserAppearance /> },
  { area: "browser", id: "browser-shield", label: "Ads and trackers", icon: <Shield />, render: () => <BrowserShield /> },
  { area: "browser", id: "browser-sites", label: "Site permissions", icon: <ListChecks />, render: () => <BrowserSites /> },
  { area: "browser", id: "browser-history", label: "History", icon: <History />, render: () => <BrowserHistory /> },
  { area: "browser", id: "browser-devices", label: "Profiles and devices", icon: <Laptop />, render: () => <BrowserDevices /> },
  { area: "projects", id: "projects", label: "General", icon: <SlidersHorizontal />, render: () => <ProjectsSection /> },
  { area: "projects", id: "projects-look", label: "Appearance", icon: <Palette />, render: () => <ProjectsAppearance /> },
  { area: "projects", id: "team", label: "Team", icon: <Network />, render: () => <TeamSection /> },
  { area: "projects", id: "permissions", label: "Permissions", icon: <ListChecks />, render: () => <PermissionsSection /> },
  { area: "projects", id: "memory", label: "Memory", icon: <BookOpenText />, render: () => <MemorySection /> },
  { area: "projects", id: "hooks", label: "Hooks", icon: <Webhook />, render: () => <HooksSection /> },
  { area: "projects", id: "mcp", label: "MCP servers", icon: <Plug />, render: () => <McpSection /> },
  { area: "projects", id: "helpers", label: "Helper agents", icon: <Users />, render: () => <HelpersSection /> },
  { area: "projects", id: "keyboard", label: "Keyboard", icon: <Keyboard />, render: () => <KeyboardSection /> },
];

function BrowserShield() {
  const { no } = useProfileHere();
  return (
    <>
      <SectionTitle title="Ads and trackers" />
      <ForProfile />
      <ShieldSettings key={no} />
    </>
  );
}

function BrowserHistory() {
  const { no } = useProfileHere();
  return (
    <>
      <SectionTitle title="History" />
      <ForProfile />
      <HistorySettings key={no} />
    </>
  );
}

/** As the command palette names it, where there are no headings. */
const fullName = (s: SectionDef) => (s.area === "app" || !SECTIONS.some((x) => x !== s && x.label === s.label) ? s.label : `${AREAS.find((a) => a.id === s.area)!.name}, ${s.label}`);

const COMMANDS: Command[] = SECTIONS.map((s) => ({
  id: `settings.${s.id}`,
  title: `Settings: ${fullName(s)}`,
  group: "Settings",
  keywords: ["preferences", "options"],
  icon: s.icon,
  when: s.area === "browser" ? () => useWebStore.getState().state !== null : undefined,
  run: () => navigate({ name: "settings", section: s.id }),
}));

/** Names other parts of the app (or the first placeholder) may link to. */
const ALIASES: Record<string, string> = { keys: "keyboard", keybindings: "keyboard", agents: "providers", servers: "mcp", tools: "mcp", instructions: "memory", helpers_team: "team", orchestration: "team", subagents: "helpers", "sub-agents": "helpers", rules: "permissions" };

// For the life of the app (this module loads at boot), so the palette lists them before settings is ever opened.
for (const c of COMMANDS) registerCommand(c);

export function SettingsPage({ section }: { section: string }) {
  // An old name from the first placeholder, and anything unknown, land somewhere sensible.
  const id = ALIASES[section] ?? section;
  const on = useProjectsOn();
  // The browser is only in the desktop app for Windows, and Projects can be turned off.
  const there: Record<Area, boolean> = { app: true, browser: useWebStore((w) => w.state !== null), projects: on };
  const groups = AREAS.filter((a) => there[a.id]).map((a) => ({ ...a, sections: SECTIONS.filter((s) => s.area === a.id) }));
  const sections = groups.flatMap((g) => g.sections);
  const current = sections.find((s) => s.id === id) ?? sections[0]!;
  // On a phone the list of parts is behind the name of the one that is open.
  if (useWindowWidth() < PHONE_WIDTH)
    return (
      <div className="flex h-full min-h-0 flex-col">
        <nav aria-label="Settings sections" className="shrink-0 px-3 pt-3">
          <DropdownMenu
            align="start"
            items={groups.flatMap((g) => [{ label: g.name, heading: true }, ...g.sections.map((s) => ({ label: s.label, icon: s.icon, onSelect: () => navigate({ name: "settings", section: s.id }) }))])}
            trigger={
              <Button variant="ghost" icon={AREAS.find((a) => a.id === current.area)!.icon}>
                {AREAS.find((a) => a.id === current.area)!.name}, {current.label}
                <ChevronDown className="size-4 text-fg-muted" />
              </Button>
            }
          />
        </nav>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="px-4 py-4">{current.render()}</div>
        </div>
      </div>
    );
  return (
    <div className="flex h-full min-h-0">
      <nav aria-label="Settings sections" className="w-60 shrink-0 overflow-y-auto py-5 pl-4 pr-2">
        {groups.map((g, i) => (
          <section key={g.name} aria-label={g.name}>
            <h2 className={cn("flex items-center gap-2 px-2.5 pb-1.5 pt-1 text-sm font-semibold text-fg", i > 0 && "mt-5")}>
              {g.icon}
              {g.name}
            </h2>
            <ul className="flex flex-col gap-0.5">
              {g.sections.map((s) => (
                <li key={s.id}>
                  <a
                    href={href({ name: "settings", section: s.id })}
                    aria-current={s.id === current.id ? "page" : undefined}
                    className={cn(
                      "flex h-control items-center gap-2.5 rounded-btn px-2.5 text-sm text-fg-muted transition-colors hover:bg-hover hover:text-fg focus-ring [&_svg]:size-4",
                      s.id === current.id && "bg-active font-medium text-fg",
                    )}
                  >
                    {s.icon}
                    {s.label}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-2xl px-6 py-7">{current.render()}</div>
      </div>
    </div>
  );
}
