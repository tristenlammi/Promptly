import { Archive, Clock, FileText, Hourglass, Inbox, Send, ShieldAlert, Trash2, type LucideIcon } from "lucide-react";

import type { MailAccount } from "./api";

export type Role = "inbox" | "snoozed" | "owed" | "drafts" | "sent" | "archive" | "spam" | "trash";

export const PLACES: { role: Role; label: string; icon: LucideIcon }[] = [
  { role: "inbox", label: "Inbox", icon: Inbox },
  { role: "snoozed", label: "Later", icon: Clock },
  { role: "owed", label: "Waiting on others", icon: Hourglass },
  { role: "drafts", label: "Drafts", icon: FileText },
  { role: "sent", label: "Sent", icon: Send },
  { role: "archive", label: "Archive", icon: Archive },
  { role: "spam", label: "Spam", icon: ShieldAlert },
  { role: "trash", label: "Trash", icon: Trash2 },
];

/** Where an email can be dragged to. */
export const CAN_LAND: ReadonlySet<Role> = new Set<Role>(["inbox", "snoozed", "archive", "spam", "trash"]);

export interface View {
  role: Role;
  account?: string;
  label?: string;
}

// Shown as people say them: the rest is the part of the address that tells yours apart.
const KNOWN: Record<string, string> = { "gmail.com": "Gmail", "googlemail.com": "Gmail", "outlook.com": "Outlook", "hotmail.com": "Hotmail", "live.com": "Live", "icloud.com": "iCloud", "me.com": "iCloud", "proton.me": "Proton", "protonmail.com": "Proton", "pm.me": "Proton", "yahoo.com": "Yahoo", "fastmail.com": "Fastmail", "gmx.com": "GMX" };

/** A short name for a mailbox: where it's from, or who it is when there are two there. */
export function boxName(account: Pick<MailAccount, "id" | "email">, all: Pick<MailAccount, "id" | "email">[]): string {
  const [who, domain = ""] = account.email.toLowerCase().split("@");
  const short = (d: string) => KNOWN[d] ?? (d.split(".")[0].replace(/^./, (c) => c.toUpperCase()) || account.email);
  const same = all.some((a) => a.id !== account.id && short(a.email.toLowerCase().split("@")[1] ?? "") === short(domain));
  return same ? who : short(domain);
}
