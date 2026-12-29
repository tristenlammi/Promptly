// The tools that aren't needed every day. They're under More tools in Settings, and typing their
// name in the search box finds them too.
import { Activity, AtSign, Bookmark, FileUp, FolderInput, LifeBuoy, LockKeyhole, MonitorSmartphone, Palette, Plane, Send, ShieldCheck, Trash2, Users, Wand2, Laptop, Archive, Fingerprint } from "lucide-react";
import type { ComponentType } from "react";

export type Tool = { id: string; route: string; label: string; detail?: string; icon: ComponentType<{ className?: string }>; words?: string };

export const TOOLS: Tool[] = [
  { id: "generator", route: "generator", label: "Make a password", detail: "Any length, words, or by a site's rules", icon: Wand2, words: "generator password maker random" },
  { id: "sends", route: "sends", label: "Send something once", detail: "A link that locks after it's been opened", icon: Send, words: "sends secure send link" },
  { id: "aliases", route: "aliases", label: "Email aliases", detail: "An address of its own for every site", icon: AtSign },
  { id: "bookmarks", route: "bookmarks", label: "Bookmarks", icon: Bookmark },
  { id: "browser-sync", route: "browser-sync", label: "Tabs and history", detail: "From your other browsers", icon: Laptop },
  { id: "travel", route: "settings/travel", label: "Travel mode", detail: "Takes what you choose off this device for a while", icon: Plane, words: "border hide" },
  { id: "archive", route: "archive", label: "Put away", detail: "Kept, but out of the list", icon: Archive, words: "archive archived" },
  { id: "activity", route: "activity", label: "What happened", detail: "Sign-ins and changes, and from which device", icon: Activity, words: "activity log history" },
];

/** Settings a person might look for by name. */
const PLACES: Tool[] = [
  { id: "transfer", route: "transfer", label: "Bring in passwords", icon: FolderInput, words: "import csv 1password bitwarden chrome google" },
  { id: "backup", route: "settings/backup", label: "Save a backup", icon: FileUp, words: "export copy file" },
  { id: "devices", route: "devices", label: "Devices", icon: MonitorSmartphone, words: "phone computer browser approve" },
  { id: "backin", route: "settings/backin", label: "If I get locked out", icon: LifeBuoy, words: "recovery forgot trusted person sheet kit emergency" },
  { id: "password", route: "settings/password", label: "Change my vault password", icon: LockKeyhole, words: "vault password change secret key" },
  { id: "look", route: "settings/look", label: "Look", icon: Palette, words: "layout list wallet icons theme" },
  { id: "unlock", route: "settings/unlock", label: "Open with a fingerprint or PIN", icon: Fingerprint, words: "passkey hello pin biometrics" },
  { id: "trash", route: "trash", label: "Trash", icon: Trash2, words: "recently deleted bin undo restore" },
  { id: "check", route: "check-up", label: "Check-up", icon: ShieldCheck, words: "security weak reused leaked duplicates" },
  { id: "family", route: "family", label: "Family", icon: Users, words: "shared vaults sharing people trusted" },
];

export function findTools(query: string): Tool[] {
  const q = query.toLowerCase();
  return [...TOOLS, ...PLACES].filter((t) => t.label.toLowerCase().includes(q) || t.words?.split(" ").some((w) => w.startsWith(q))).slice(0, 4);
}
