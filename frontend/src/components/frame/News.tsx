import { AtSign, Bell, Clock, Mail, UserCheck } from "lucide-react";
import { useNavigate } from "react-router-dom";

import type { NotificationRow } from "@/api/notifications";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { ListRow } from "@/components/shared/ListRow";
import { SkeletonRows } from "@/components/shared/Skeleton";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { relativeTime } from "@/components/tasks/RunStatusChip";
import { useInbox, useMarkAllNotificationsRead, useMarkNotificationRead } from "@/hooks/useInbox";

const ICON: Record<string, typeof Bell> = { mention: AtSign, assignment: UserCheck, invite: Mail, task_complete: Clock };

/** One thing that happened: a mention, a card for you, an invite, an AI task
 *  that finished. Opening it reads it. */
export function NewsRow({ n, onOpen }: { n: NotificationRow; onOpen?: () => void }) {
  const navigate = useNavigate();
  const markRead = useMarkNotificationRead();
  const Icon = ICON[n.category] ?? Bell;
  return (
    <ListRow
      leading={
        n.actor ? (
          <UserAvatar name={n.actor.username} avatarUrl={n.actor.avatar_url} color={n.actor.avatar_color} size={30} />
        ) : (
          <span className="grid h-[30px] w-[30px] place-items-center rounded-[9px] bg-[var(--well)]">
            <Icon className="h-4 w-4" aria-hidden />
          </span>
        )
      }
      title={n.title}
      subtitle={n.body || undefined}
      trailing={relativeTime(n.created_at)}
      unread={!n.read_at}
      onClick={() => {
        if (!n.read_at) markRead.mutate(n.id);
        if (!n.url) return;
        onOpen?.();
        navigate(n.url);
      }}
    />
  );
}

/** Everything that happened, read or not. */
export function NewsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data, isLoading } = useInbox();
  const markAll = useMarkAllNotificationsRead();
  const items = data?.items ?? [];
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="What's new"
      footer={
        (data?.unread_count ?? 0) > 0 ? (
          <Button onClick={() => markAll.mutate()} disabled={markAll.isPending}>
            Mark as read
          </Button>
        ) : undefined
      }
    >
      {isLoading ? (
        <SkeletonRows count={4} label="Loading" />
      ) : items.length === 0 ? (
        <EmptyState compact icon={<Bell className="h-5 w-5" />} title="Nothing yet" description="Mentions, invites and what your AI tasks found come here." />
      ) : (
        <div className="-mx-2">
          {items.map((n) => (
            <NewsRow key={n.id} n={n} onOpen={onClose} />
          ))}
        </div>
      )}
    </Dialog>
  );
}
