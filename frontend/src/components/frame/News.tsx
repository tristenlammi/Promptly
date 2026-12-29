import { AlertTriangle, AppWindow, Bell, Cake, PhoneMissed, Server, SlidersHorizontal, SquareTerminal, type LucideIcon } from "lucide-react";
import { useNavigate } from "react-router-dom";

import type { BellLine } from "@/api/bell";
import { timeLabel } from "@/calendar/dates";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { ListRow } from "@/components/shared/ListRow";
import { Mark } from "@/components/shared/Mark";
import { SkeletonRows } from "@/components/shared/Skeleton";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { appIcon } from "@/components/today/parts";
import { useBell, useBellActions } from "@/hooks/useBell";
import { APP_COLOURS } from "@/items/appColours";

/** Those that are no app in All apps. */
const OWN: Record<string, LucideIcon> = { server: Server, browser: AppWindow, projects: SquareTerminal };

/** Who or what it's from: a face, or the app it's in. */
export function BellFace({ line, size = 30 }: { line: BellLine; size?: number }) {
  if (line.actor) return <UserAvatar name={line.actor.username} userId={line.actor.id} avatarUrl={line.actor.avatar_url} color={line.actor.avatar_color} size={size} />;
  const Icon = line.kind === "person" ? Cake : line.level === "danger" && line.app === "server" ? AlertTriangle : (OWN[line.app] ?? appIcon(line.app));
  return <Mark icon={Icon} colour={APP_COLOURS[line.app] ?? "var(--tile-2)"} size={size} />;
}

const isToday = (d: Date) => d.toDateString() === new Date().toDateString();

/** "14:20" today; before that, the day. */
export function when(line: BellLine, now = new Date()): string {
  // What the day asks for has no moment it came.
  if (line.quiet && line.kind !== "waits") return "";
  const at = new Date(line.at);
  if (isToday(at)) return timeLabel(at);
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 1) return "Yesterday";
  return at.toLocaleDateString([], days < 7 ? { weekday: "long" } : { day: "numeric", month: "short" });
}

/** One line: what happened, and what you can do about it right here. */
export function NewsRow({ line, onLeave }: { line: BellLine; onLeave?: () => void }) {
  const { open, press, callBack } = useBellActions(onLeave);
  const buttons = line.call ? [{ do: "call", title: "Call back" }] : line.buttons;
  return (
    <div className="bell-row motion-fade-in" data-app={line.app}>
      <ListRow
        leading={line.kind === "missed_call" && !line.actor ? <Mark icon={PhoneMissed} colour="var(--danger)" /> : <BellFace line={line} />}
        title={line.title}
        subtitle={[line.body, line.also.length > 0 && `and ${line.also.join(", ")}`].filter(Boolean).join(" ") || undefined}
        trailing={when(line)}
        unread={line.unread && (line.count > 1 ? line.count : true)}
        onClick={line.url || line.anchor ? () => open(line) : undefined}
        action={
          buttons.length > 0 ? (
            <>
              {buttons.map((b, i) => (
                <Button key={b.do} size="sm" variant={i === 0 ? "secondary" : "ghost"} aria-label={`${b.title}: ${line.title}`} onClick={() => void (b.do === "call" ? callBack(line) : press(line, b.do))}>
                  {b.title}
                </Button>
              ))}
            </>
          ) : undefined
        }
      />
    </div>
  );
}

/** All of it, read or not: today's, then what came before. */
export function NewsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data, isLoading, isError, refetch } = useBell();
  const { readAll } = useBellActions();
  const navigate = useNavigate();
  const lines = data?.lines ?? [];
  const today = lines.filter((l) => isToday(new Date(l.at)));
  const groups: [string, BellLine[]][] = [
    ["Today", today],
    ["Earlier", lines.filter((l) => !today.includes(l))],
  ];
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="What's new"
      footer={
        <>
          <Button
            variant="ghost"
            className="mr-auto"
            leftIcon={<SlidersHorizontal className="h-4 w-4" />}
            onClick={() => {
              onClose();
              navigate("/settings/notifications");
            }}
          >
            What tells you
          </Button>
          {(data?.unread ?? 0) > 0 && <Button onClick={() => void readAll()}>Mark all as read</Button>}
        </>
      }
    >
      {isLoading ? (
        <SkeletonRows count={4} label="Loading" />
      ) : isError && !data ? (
        <EmptyState compact icon={<Bell className="h-5 w-5" />} title="Couldn't load this" action={<Button onClick={() => void refetch()}>Try again</Button>} />
      ) : lines.length === 0 ? (
        <EmptyState compact icon={<Bell className="h-5 w-5" />} title="Nothing new" description="Messages, reminders and invitations from all your apps come here." />
      ) : (
        <div className="flex flex-col gap-4">
          {groups.map(
            ([name, of]) =>
              of.length > 0 && (
                <section key={name} aria-label={name}>
                  <h3 className="ui-small pb-1">{name}</h3>
                  <div className="-mx-2">
                    {of.map((l) => (
                      <NewsRow key={l.id} line={l} onLeave={onClose} />
                    ))}
                  </div>
                </section>
              ),
          )}
        </div>
      )}
    </Dialog>
  );
}
