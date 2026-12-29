import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import {
  AudioLines,
  BarChart3,
  DatabaseBackup,
  HardDrive,
  Plug,
  ScrollText,
  Settings,
  Settings2,
  Terminal,
  Users,
  Users2, ListChecks, MessageSquare, MessagesSquare, KeyRound, ClipboardList, PhoneCall, House, Router } from "lucide-react";

import { AnalyticsPanel } from "@/components/admin/AnalyticsPanel";
import { CostSettingsPanel } from "@/components/admin/CostSettingsPanel";
import { AppSettingsPanel } from "@/components/admin/AppSettingsPanel";
import { AuditLogPanel } from "@/components/admin/AuditLogPanel";
import { BackupsPanel } from "@/components/admin/BackupsPanel";
import { FeedbackPanel } from "@/components/admin/FeedbackPanel";
import { FormsAdminPanel } from "@/components/admin/FormsAdminPanel";
import { CallsPanel } from "@/components/admin/CallsPanel";
import { PasswordsPanel } from "@/components/admin/PasswordsPanel";
import { PorchPanel } from "@/components/admin/PorchPanel";
import { RoomsPanel } from "@/components/admin/RoomsPanel";
import { HomePanel } from "@/components/admin/HomePanel";
import { SetupPanel } from "@/components/admin/SetupPanel";
import { StoragePanel } from "@/components/admin/StoragePanel";
import { TalkAdminPanel } from "@/components/admin/TalkAdminPanel";
import { ConsolePanel } from "@/components/admin/ConsolePanel";
import { GroupsPanel } from "@/components/admin/GroupsPanel";
import { McpConnectorsPanel } from "@/components/admin/McpConnectorsPanel";
import { ModelsPanel } from "@/components/admin/ModelsPanel";
import { SearchProvidersPanel } from "@/components/admin/SearchProvidersPanel";
import { UsersPanel } from "@/components/admin/UsersPanel";
import { TopNav } from "@/components/layout/TopNav";
import { cn } from "@/utils/cn";

type TabId =
  | "users"
  | "groups"
  | "analytics"
  | "console"
  | "audit"
  | "feedback"
  | "settings"
  | "backups"
  | "passwords"
  | "porch"
  | "storage"
  | "talk"
  | "models"
  | "connectors"
  // Forms (WP-F1.3)
  | "forms"
  | "rooms"
  | "calls"
  | "home"
  | "setup";

interface TabDef {
  id: TabId;
  label: string;
  icon: React.ReactNode;
}

const TABS: TabDef[] = [
  {
    id: "users",
    label: "Users",
    icon: <Users className="h-3.5 w-3.5" />,
  },
  {
    id: "setup",
    label: "Setup",
    icon: <ListChecks className="h-3.5 w-3.5" />,
  },
  {
    id: "groups",
    label: "Groups",
    icon: <Users2 className="h-3.5 w-3.5" />,
  },
  {
    id: "models",
    label: "Models",
    icon: <Settings2 className="h-3.5 w-3.5" />,
  },
  {
    id: "connectors",
    label: "Connectors",
    icon: <Plug className="h-3.5 w-3.5" />,
  },
  {
    id: "analytics",
    label: "Analytics",
    icon: <BarChart3 className="h-3.5 w-3.5" />,
  },
  {
    id: "console",
    label: "Console",
    icon: <Terminal className="h-3.5 w-3.5" />,
  },
  {
    id: "audit",
    label: "Audit log",
    icon: <ScrollText className="h-3.5 w-3.5" />,
  },
  {
    id: "feedback",
    label: "Feedback",
    icon: <MessageSquare className="h-3.5 w-3.5" />,
  },
  {
    id: "backups",
    label: "Backups",
    icon: <DatabaseBackup className="h-3.5 w-3.5" />,
  },
  {
    id: "passwords",
    label: "Passwords",
    icon: <KeyRound className="h-3.5 w-3.5" />,
  },
  {
    id: "forms",
    label: "Forms",
    icon: <ClipboardList className="h-3.5 w-3.5" />,
  },
  {
    id: "porch",
    label: "Porch",
    icon: <House className="h-3.5 w-3.5" />,
  },
  {
    id: "storage",
    label: "Storage",
    icon: <HardDrive className="h-3.5 w-3.5" />,
  },
  {
    id: "rooms",
    label: "Rooms",
    icon: <MessagesSquare className="h-3.5 w-3.5" />,
  },
  {
    id: "calls",
    label: "Calls",
    icon: <PhoneCall className="h-3.5 w-3.5" />,
  },
  {
    id: "home",
    label: "Home",
    icon: <Router className="h-3.5 w-3.5" />,
  },
  {
    id: "talk",
    label: "Talk",
    icon: <AudioLines className="h-3.5 w-3.5" />,
  },
  {
    id: "settings",
    label: "App settings",
    icon: <Settings className="h-3.5 w-3.5" />,
  },
];

export function AdminPage() {
  // Drive the active tab from ``?tab=...`` so deep links land on the
  // right surface (e.g. the ``/models`` legacy route now redirects to
  // ``/admin?tab=models``) and the back button steps through tabs the
  // user actually visited.
  // Single-tenant self-host: the admin manages the whole instance, so every
  // tab is shown (Users, Models, Groups, Connectors, Analytics, Console,
  // Audit, App settings).
  const visibleTabs = TABS;

  const [searchParams, setSearchParams] = useSearchParams();
  const tab: TabId = useMemo(() => {
    const raw = searchParams.get("tab");
    if (raw && visibleTabs.some((t) => t.id === raw)) {
      return raw as TabId;
    }
    return visibleTabs[0].id;
  }, [searchParams, visibleTabs]);
  const setTab = useCallback(
    (next: TabId) => {
      const params = new URLSearchParams(searchParams);
      if (next === "users") {
        params.delete("tab");
      } else {
        params.set("tab", next);
      }
      setSearchParams(params, { replace: true });
    },
    [searchParams, setSearchParams]
  );

  return (
    <>
      <TopNav title="Admin" />

      <div className="promptly-scroll flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-5xl px-4 py-5 md:px-6 md:py-6">
          <Tabs tabs={visibleTabs} current={tab} onChange={setTab} />
          <div className="mt-5">
            {tab === "setup" && <SetupPanel />}
            {tab === "users" && <UsersPanel />}
            {tab === "groups" && <GroupsPanel />}
            {tab === "models" && <ModelsPanel />}
            {tab === "connectors" && (
              <div className="space-y-8">
                <section>
                  <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                    Web search
                  </h2>
                  <SearchProvidersPanel />
                </section>
                <section className="border-t border-[var(--border)] pt-6">
                  <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                    MCP connectors
                  </h2>
                  <McpConnectorsPanel />
                </section>
              </div>
            )}
            {tab === "analytics" && (
              <div className="space-y-8">
                <AnalyticsPanel />
                <section className="border-t border-[var(--border)] pt-6">
                  <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                    Costs and model prices
                  </h2>
                  <CostSettingsPanel />
                </section>
              </div>
            )}
            {tab === "console" && <ConsolePanel />}
            {tab === "audit" && <AuditLogPanel />}
            {tab === "feedback" && <FeedbackPanel />}
            {tab === "backups" && <BackupsPanel />}
            {tab === "passwords" && <PasswordsPanel />}
            {tab === "porch" && <PorchPanel />}
            {tab === "storage" && <StoragePanel />}
            {tab === "forms" && <FormsAdminPanel />}
            {tab === "rooms" && <RoomsPanel />}
            {tab === "calls" && <CallsPanel />}
            {tab === "home" && <HomePanel />}
            {tab === "talk" && <TalkAdminPanel />}
            {tab === "settings" && <AppSettingsPanel />}
          </div>
        </div>
      </div>
    </>
  );
}

function Tabs({
  tabs,
  current,
  onChange,
}: {
  tabs: TabDef[];
  current: TabId;
  onChange: (next: TabId) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Admin sections"
      className="flex flex-wrap gap-1 border-b border-[var(--border)]"
    >
      {tabs.map((t) => {
        const isActive = t.id === current;
        return (
          <button
            key={t.id}
            role="tab"
            aria-selected={isActive}
            onClick={() => onChange(t.id)}
            className={cn(
              "-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition",
              isActive
                ? "border-[var(--highlight)] text-[var(--text)]"
                : "border-transparent text-[var(--text-muted)] hover:text-[var(--text)]"
            )}
          >
            {t.icon}
            {t.label}
          </button>
        );
      })}
    </div>
  );
}
