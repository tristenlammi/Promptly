import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import {
  BarChart3,
  Bell,
  Bookmark,
  Brain,
  EyeOff,
  FolderInput,
  LayoutGrid,
  Palette,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  UserRound,
  UserX,
  Volume2,
} from "lucide-react";

import { BlockedPeoplePanel } from "@/components/account/BlockedPeoplePanel";
import { ComputersPanel } from "@/components/account/ComputersPanel";
import { ChangePasswordPanel } from "@/components/account/ChangePasswordPanel";
import { ChatPreferencesPanel } from "@/components/account/ChatPreferencesPanel";
import { FeatureVisibilityPanel } from "@/components/account/FeatureVisibilityPanel";
import { ImportExportPanel } from "@/components/account/ImportExportPanel";
import { MemoryPanel } from "@/components/account/MemoryPanel";
import { NotificationsPanel } from "@/components/account/NotificationsPanel";
import { PersonalContextPanel } from "@/components/account/PersonalContextPanel";
import { BodyProfilePanel } from "@/components/account/BodyProfilePanel";
import { UnitsPanel } from "@/components/account/UnitsPanel";
import { ProfilePanel } from "@/components/account/ProfilePanel";
import { ThemePanel } from "@/components/account/ThemePanel";
import { PrivacyStatementPanel } from "@/components/account/PrivacyStatementPanel";
import { RecentActivityPanel } from "@/components/account/RecentActivityPanel";
import { SavedPromptsPanel } from "@/components/account/SavedPromptsPanel";
import { SignOutEverywherePanel } from "@/components/account/SignOutEverywherePanel";
import { DevicesPanel } from "@/components/account/DevicesPanel";
import { PasswordDevices } from "@/components/account/PasswordDevices";
import { UsagePanel } from "@/components/account/UsagePanel";
import { VoicePanel } from "@/components/account/VoicePanel";
import { TestCallsPanel } from "@/components/calls/TestCallsPanel";
import { VoiceSettingsPanel } from "@/rtc/ui/VoiceSettings";
import { MfaSettingsPanel } from "@/components/mfa/MfaSettingsPanel";
import { TopNav } from "@/components/layout/TopNav";
import { useAuthStore } from "@/store/authStore";
import { cn } from "@/utils/cn";

/** User-facing account settings. Lives at /account (and /account/<section>
 * for a deep link to one section) and is
 * accessible to every authenticated user (admin or otherwise). The
 * admin-only "App settings" panel for org-wide MFA enforcement and
 * SMTP config lives separately on the admin page.
 *
 * The page kept its security-focused name and route for backwards
 * compatibility, but now houses the broader account-preferences surface.
 * A section rail (sticky on desktop, a scrollable chip strip on mobile)
 * lets users jump straight to a group instead of scrolling the whole
 * stack — and the shared TopNav restores the mobile nav hamburger that
 * the old bespoke header was missing.
 */
interface Section {
  id: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  node: ReactNode;
}

export function AccountSecurityPage() {
  const user = useAuthStore((s) => s.user);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const { section } = useParams<{ section?: string }>();
  const navigate = useNavigate();
  // The statement of what an admin can see isn't put in front of people
  // (owner's call): it shows only at /account/privacy#privacy-statement.
  const showStatement = useLocation().hash === "#privacy-statement";
  const [active, setActive] = useState<string>(section ?? "profile");

  const sections: Section[] = [
    { id: "profile", label: "Profile", icon: UserRound, node: <ProfilePanel /> },
    { id: "appearance", label: "Appearance", icon: Palette, node: <ThemePanel /> },
    { id: "about", label: "About you", icon: UserRound, node: (
        <>
          <PersonalContextPanel />
          <UnitsPanel />
          <BodyProfilePanel />
        </>
      ) },
    { id: "chat", label: "Chat defaults", icon: SlidersHorizontal, node: <ChatPreferencesPanel /> },
    { id: "memory", label: "Memory", icon: Brain, node: <MemoryPanel /> },
    { id: "data", label: "Import & export", icon: FolderInput, node: <ImportExportPanel /> },
    { id: "interface", label: "Interface", icon: LayoutGrid, node: <FeatureVisibilityPanel /> },
    { id: "voice", label: "Voice & video", icon: Volume2, node: <div className="space-y-4"><VoiceSettingsPanel /><TestCallsPanel /><VoicePanel /></div> },
    { id: "usage", label: "AI usage", icon: BarChart3, node: <UsagePanel /> },
    { id: "prompts", label: "Saved prompts", icon: Bookmark, node: <SavedPromptsPanel /> },
    { id: "notifications", label: "Notifications", icon: Bell, node: <NotificationsPanel /> },
    { id: "blocked", label: "Blocked people", icon: UserX, node: <BlockedPeoplePanel /> },
    { id: "devices", label: "Devices", icon: Smartphone, node: <><ComputersPanel /><DevicesPanel /><PasswordDevices /></> },
    {
      id: "security",
      label: "Security & MFA",
      icon: ShieldCheck,
      node: (
        <div className="space-y-6">
          <ChangePasswordPanel />
          <MfaSettingsPanel defaultEmail={user?.email} />
          <SignOutEverywherePanel />
        </div>
      ),
    },
    {
      // This account's own history, admin changes included (admin privacy
      // AP5). The id stays "privacy": banners and emails link here.
      id: "privacy",
      label: "Recent activity",
      icon: EyeOff,
      node: (
        <div className="space-y-6">
          {showStatement && <PrivacyStatementPanel />}
          <RecentActivityPanel />
        </div>
      ),
    },
  ];

  // Scroll-spy: highlight the rail entry for whichever section is near
  // the top of the scroll viewport. The -70% bottom rootMargin biases
  // selection toward the section that's just entered the upper third.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0])
          setActive(visible[0].target.id.replace(/^section-/, ""));
      },
      { root, rootMargin: "0px 0px -70% 0px", threshold: 0 },
    );
    root.querySelectorAll("[data-section]").forEach((el) => observer.observe(el));
    return () => observer.disconnect();
    // Sections array is stable in shape; re-running on user change is fine.
  }, [user?.email]);

  // Open at the section the address names (a notification or a link
  // elsewhere can point straight at Security or Memory).
  const jumpedRef = useRef(false);
  useEffect(() => {
    if (!section) return;
    // A click on the rail already scrolled there (smoothly).
    if (jumpedRef.current) {
      jumpedRef.current = false;
      return;
    }
    // The panels above load their data after this runs and grow, pushing
    // the section down — so re-anchor a few times while the page settles,
    // and stop as soon as the user scrolls themselves.
    const root = scrollRef.current;
    if (!root) return;
    const anchor = () =>
      root.querySelector(`#section-${section}`)?.scrollIntoView({ block: "start" });
    let userScrolled = false;
    const stop = () => {
      userScrolled = true;
    };
    root.addEventListener("wheel", stop, { passive: true });
    root.addEventListener("touchmove", stop, { passive: true });
    root.addEventListener("keydown", stop);
    anchor();
    const timers = [150, 400, 800, 1500].map((ms) =>
      window.setTimeout(() => {
        if (!userScrolled) anchor();
      }, ms),
    );
    return () => {
      timers.forEach(clearTimeout);
      root.removeEventListener("wheel", stop);
      root.removeEventListener("touchmove", stop);
      root.removeEventListener("keydown", stop);
    };
  }, [section]);

  const jump = (id: string) => {
    // Keep the address in step so it can be copied or bookmarked.
    jumpedRef.current = id !== section;
    navigate(`/account/${id}`, { replace: true });
    scrollRef.current
      ?.querySelector(`#section-${id}`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <>
      <TopNav
        title="Account"
        subtitle="Personalisation, chat defaults, notifications, and security"
      />
      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto">
        {/* Mobile: horizontal chip strip pinned under the top bar. */}
        <div className="sticky top-0 z-10 border-b border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_95%,transparent)] px-3 py-2 backdrop-blur md:hidden">
          <div className="promptly-scroll flex gap-1.5 overflow-x-auto">
            {sections.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => jump(s.id)}
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition",
                  active === s.id
                    ? "border-[var(--highlight)] bg-[var(--highlight-soft)] text-[var(--accent-text)]"
                    : "border-[var(--border)] text-[var(--text-muted)] hover:bg-[var(--hover)]",
                )}
              >
                <s.icon className="h-3.5 w-3.5" />
                {s.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mx-auto flex w-full max-w-5xl gap-6 px-4 py-5 md:px-6">
          {/* Desktop: sticky vertical rail. */}
          <nav className="hidden w-48 shrink-0 md:block">
            <div className="sticky top-4 space-y-0.5">
              {sections.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => jump(s.id)}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm transition",
                    active === s.id
                      ? "bg-[color-mix(in_srgb,var(--text)_7%,transparent)] font-medium text-[var(--accent-text)]"
                      : "text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)]",
                  )}
                >
                  <s.icon className="h-4 w-4 shrink-0" />
                  {s.label}
                </button>
              ))}
            </div>
          </nav>

          <div className="min-w-0 flex-1 space-y-6">
            {sections.map((s) => (
              <section
                key={s.id}
                id={`section-${s.id}`}
                data-section
                className="scroll-mt-16 md:scroll-mt-4"
              >
                {s.node}
              </section>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
