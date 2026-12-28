import {
  Blocks, BookOpen, Box, Boxes, Bug, ChartColumn, CircleCheck, Cloud, CreditCard, Database, DatabaseZap, Gamepad2, GitBranch, GitMerge, Globe, GraduationCap, House, Joystick, LayoutGrid, LayoutTemplate, ListTodo, NotebookText, Palette, PenTool, Server, Smile, Table, Ticket,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/cn";

/** One per offer. The makers' own marks are theirs, so these are ours. */
const ICONS: Record<string, LucideIcon> = {
  "promptly-apps": LayoutGrid,
  blender: Box, unreal: Gamepad2, unity: Boxes, godot: Joystick,
  figma: PenTool, canva: Palette, webflow: LayoutTemplate,
  github: GitBranch, gitlab: GitMerge, databases: DatabaseZap, sentry: Bug, supabase: Database, neon: Database, cloudflare: Cloud, netlify: Globe, stripe: CreditCard, posthog: ChartColumn,
  linear: ListTodo, notion: NotebookText, atlassian: Ticket, todoist: CircleCheck, airtable: Table,
  "home-assistant": House, unraid: Server,
  context7: BookOpen, "microsoft-learn": GraduationCap, "hugging-face": Smile,
};

export function PluginIcon({ offer, large }: { offer?: string | null; large?: boolean }) {
  const Icon = ICONS[offer ?? ""] ?? Blocks;
  return (
    <span aria-hidden className={cn("flex shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-subtle text-fg-muted", large ? "size-11 [&_svg]:size-5" : "size-9 [&_svg]:size-4")}>
      <Icon strokeWidth={1.75} />
    </span>
  );
}
