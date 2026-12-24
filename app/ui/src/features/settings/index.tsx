import { BookOpenText, Keyboard, ListChecks, Palette, Plug, ShieldCheck, Info, Bot, Network, SlidersHorizontal, Users, Webhook } from "lucide-react";
import type { ReactNode } from "react";
import { href, navigate } from "@/app/router";
import { registerCommand, type Command } from "@/lib/commands";
import { useProjectsOn } from "@/features/promptly";
import { cn } from "@/lib/cn";
import { AboutSection } from "./AboutSection";
import { AppearanceSection } from "./AppearanceSection";
import { GeneralSection } from "./GeneralSection";
import { KeyboardSection } from "./KeyboardSection";
import { HelpersSection } from "./HelpersSection";
import { HooksSection } from "./HooksSection";
import { McpSection } from "./McpSection";
import { MemorySection } from "./MemorySection";
import { TeamSection } from "./TeamSection";
import { PermissionsSection } from "./PermissionsSection";
import { PrivacySection } from "./PrivacySection";
import { ProvidersSection } from "./ProvidersSection";

/*
 * Settings: `#/settings/<section>`. Each setting is saved as it changes through the settings
 * store (optimistic; the engine's error is shown and the value put back on failure).
 */


interface SectionDef {
  /** It is about the app, not about Projects: there with that turned off as well. */
  app?: true;
  id: string;
  label: string;
  icon: ReactNode;
  render: () => ReactNode;
}

const SECTIONS: SectionDef[] = [
  { app: true, id: "general", label: "General", icon: <SlidersHorizontal />, render: () => <GeneralSection /> },
  { app: true, id: "providers", label: "Providers", icon: <Bot />, render: () => <ProvidersSection /> },
  { id: "team", label: "Team", icon: <Network />, render: () => <TeamSection /> },
  { id: "permissions", label: "Permissions", icon: <ListChecks />, render: () => <PermissionsSection /> },
  { id: "memory", label: "Memory", icon: <BookOpenText />, render: () => <MemorySection /> },
  { id: "hooks", label: "Hooks", icon: <Webhook />, render: () => <HooksSection /> },
  { id: "mcp", label: "MCP servers", icon: <Plug />, render: () => <McpSection /> },
  { id: "helpers", label: "Helper agents", icon: <Users />, render: () => <HelpersSection /> },
  { app: true, id: "appearance", label: "Appearance", icon: <Palette />, render: () => <AppearanceSection /> },
  { id: "keyboard", label: "Keyboard", icon: <Keyboard />, render: () => <KeyboardSection /> },
  { app: true, id: "privacy", label: "Privacy", icon: <ShieldCheck />, render: () => <PrivacySection /> },
  { app: true, id: "about", label: "About", icon: <Info />, render: () => <AboutSection /> },
];

const COMMANDS: Command[] = SECTIONS.map((s) => ({
  id: `settings.${s.id}`,
  title: `Settings: ${s.label}`,
  group: "Settings",
  keywords: ["preferences", "options"],
  icon: s.icon,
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
  const sections = on ? SECTIONS : SECTIONS.filter((s) => s.app);
  const current = sections.find((s) => s.id === id) ?? sections[0]!;
  return (
    <div className="flex h-full min-h-0">
      <nav aria-label="Settings sections" className="w-44 shrink-0 overflow-y-auto border-r border-border bg-sidebar p-2">
        <h2 className="px-2 pb-2 pt-1 text-xs font-semibold uppercase tracking-wider text-accent-text">Settings</h2>
        <ul className="flex flex-col gap-0.5">
          {sections.map((s) => (
            <li key={s.id}>
              <a
                href={href({ name: "settings", section: s.id })}
                aria-current={s.id === current.id ? "page" : undefined}
                className={cn(
                  "flex h-7 items-center gap-2 rounded-md px-2 text-sm text-fg-muted hover:bg-hover hover:text-fg focus-ring [&_svg]:size-4",
                  s.id === current.id && "bg-active text-fg",
                )}
              >
                {s.icon}
                {s.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-2xl px-6 py-6">{current.render()}</div>
      </div>
    </div>
  );
}
