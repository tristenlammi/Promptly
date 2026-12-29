import { CornerDownLeft, Sparkles, File, Folder, Keyboard, MessageSquare, Plus, Zap } from "lucide-react";
import type { ReactNode } from "react";
import { Kbd, StatusDot, type Tone } from "@/components/ui";
import { shortAgo } from "@/lib/format";
import { chordFor } from "@/lib/keys";
import type { ThreadStatus } from "@/protocol";
import type { Row } from "./build";

const STATUS: Record<ThreadStatus, { tone: Tone; label: string; pulse?: boolean } | null> = {
  idle: null,
  running: { tone: "info", label: "Running", pulse: true },
  needs_you: { tone: "warning", label: "Needs you" },
  failed: { tone: "danger", label: "Failed" },
};

/** What a row says, for its accessible name and the screen reader. */
export function rowLabel(row: Row): string {
  switch (row.kind) {
    case "command":
      return row.command.title;
    case "thread":
      return `${row.thread.title}, ${row.projectName}`;
    case "project":
      return `Go to ${row.project.name}`;
    case "newThread":
      return `New thread in ${row.project.name}`;
    case "file":
      return row.path;
    case "shortcut":
      return row.action.title;
    case "link":
      return row.title;
    case "answer":
      return row.text;
    case "ask":
      return `Ask “${row.text}” in a new thread`;
  }
}

function Line({ icon, title, hint, end }: { icon: ReactNode; title: ReactNode; hint?: ReactNode; end?: ReactNode }) {
  return (
    <>
      <span className="flex size-5 shrink-0 items-center justify-center text-fg-muted [&_svg]:size-[17px]">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {hint ? <span className="max-w-[40%] shrink-0 truncate text-xs text-fg-subtle">{hint}</span> : null}
      {end}
    </>
  );
}

/** The inside of one row. */
export function RowContent({ row, heading }: { row: Row; heading: string }) {
  switch (row.kind) {
    case "command": {
      const c = row.command;
      const chord = c.shortcut ? chordFor(c.shortcut) : null;
      const disabled = c.disabledReason?.() ?? null;
      return (
        <Line
          icon={c.icon ?? <Zap />}
          title={disabled ? <span className="text-fg-disabled">{c.title}</span> : c.title}
          hint={disabled ?? (c.group && c.group !== heading ? c.group : undefined)}
          end={chord ? <Kbd chord={chord} /> : undefined}
        />
      );
    }
    case "thread": {
      const st = STATUS[row.thread.status];
      return (
        <Line
          icon={<MessageSquare />}
          title={row.thread.title}
          hint={`${row.projectName} · ${shortAgo(row.thread.updated_at)}`}
          end={
            st ? (
              <StatusDot tone={st.tone} pulse={st.pulse} label={st.label} />
            ) : row.thread.unread ? (
              <StatusDot tone="accent" label="Unread" />
            ) : undefined
          }
        />
      );
    }
    case "project":
      return <Line icon={<Folder />} title={row.project.name} hint="Project" />;
    case "newThread":
      return <Line icon={<Plus />} title={`New thread in ${row.project.name}`} hint="Thread" />;
    case "file": {
      const dir = row.path.slice(0, Math.max(0, row.path.length - row.name.length - 1));
      return <Line icon={<File />} title={row.name} hint={dir || undefined} />;
    }
    case "shortcut":
      return (
        <Line
          icon={<Keyboard />}
          title={row.action.title}
          end={row.chord ? <Kbd chord={row.chord} /> : <span className="text-xs text-fg-subtle">Not set</span>}
        />
      );
    case "link":
      return <Line icon={<Keyboard />} title={row.title} />;
    case "ask":
      return <Line icon={<Sparkles />} title={`Ask “${row.text}”`} hint="In a new thread" />;
    case "answer":
      return <Line icon={<CornerDownLeft />} title={row.text} hint="Enter to run" />;
  }
}
