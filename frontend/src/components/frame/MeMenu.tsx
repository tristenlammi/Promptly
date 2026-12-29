import { Archive, Bell, Download, Inbox, LogOut, MessageSquare, Moon, Palette, Settings, ShieldCheck, Sun, Trash2 } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { Menu, type MenuItem } from "@/components/shared/Menu";
import type { PopoverAnchor } from "@/components/shared/Popover";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { useInbox } from "@/hooks/useInbox";
import { useWorkspaceInvites } from "@/hooks/useWorkspaces";
import { useInstallPrompt } from "@/lib/installPrompt";
import { logout } from "@/lib/session";
import { useAuthStore } from "@/store/authStore";
import { useThemeStore } from "@/store/themeStore";
import { chooseTheme } from "@/theme/choose";

import { useFrame } from "./dockState";

/** Workspaces you were asked to join: a dot on your face until you answer. */
export function useInviteCount(): number {
  return useWorkspaceInvites().data?.length ?? 0;
}

export function MyFace({ size }: { size: number }) {
  const user = useAuthStore((s) => s.user);
  return <UserAvatar name={user?.username ?? ""} userId={user?.id} avatarUrl={user?.avatar_url} color={user?.avatar_color} size={size} />;
}

/** You: settings, what you put away, and out. */
export function MeMenu({ open, onClose, anchor, onPick }: { open: boolean; onClose: () => void; anchor: PopoverAnchor; onPick?: () => void }) {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const theme = useThemeStore((s) => s.theme);
  const invites = useInviteCount();
  const news = useInbox().data?.unread_count ?? 0;
  const show = useFrame((s) => s.show);
  const install = useInstallPrompt();
  const dark = theme === "dark" || (theme === "system" && document.documentElement.classList.contains("dark"));
  const then = (fn: () => void) => () => {
    onPick?.();
    fn();
  };
  const go = (to: string) => then(() => navigate(to));

  const items: MenuItem[] = [
    { type: "label", label: user?.email ? `${user.username}, ${user.email}` : (user?.username ?? "You") },
    { label: "Settings", icon: Settings, onSelect: go("/account") },
    user?.role === "admin" && { label: "Admin", icon: ShieldCheck, onSelect: go("/admin") },
    { label: "What's new", icon: Bell, hint: news || undefined, onSelect: then(() => show("inbox")) },
    invites > 0 && { label: "Workspace invites", icon: Inbox, hint: invites, onSelect: then(() => show("invites")) },
    { type: "divider" },
    { label: dark ? "Light" : "Dark", icon: dark ? Sun : Moon, keepOpen: true, onSelect: () => chooseTheme({ mode: dark ? "light" : "dark" }) },
    { label: "Colours", icon: Palette, onSelect: go("/account/appearance") },
    { type: "divider" },
    { label: "Archived chats", icon: Archive, onSelect: go("/archive") },
    { label: "Trash", icon: Trash2, onSelect: go("/trash") },
    { type: "divider" },
    !install.installed && !install.standalone && install.ios && { label: "Add to Home Screen", icon: Download, onSelect: go("/apps/install#this-device") },
    !install.installed && !install.standalone && !install.ios && install.canPrompt && { label: "Install Promptly", icon: Download, onSelect: then(() => void install.prompt()) },
    { label: "Send feedback", icon: MessageSquare, onSelect: then(() => show("feedback")) },
    { label: "Log out", icon: LogOut, onSelect: then(() => void logout()) },
    { type: "label", label: `Promptly v${__APP_VERSION__}` },
  ];
  return <Menu open={open} onClose={onClose} anchor={anchor} items={items} label="You" placement="top-end" className="w-64" />;
}
