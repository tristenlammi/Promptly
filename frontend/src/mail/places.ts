import { Archive, Clock, FileText, Hourglass, Inbox, Send, ShieldAlert, Trash2, type LucideIcon } from "lucide-react";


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
