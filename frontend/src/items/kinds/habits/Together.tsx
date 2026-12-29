import { X } from "lucide-react";
import { useEffect, useState } from "react";

import type { RoomUser } from "@/api/rooms";
import type { HabitCircleState } from "@/api/today";
import { PeoplePicker } from "@/components/people/PeoplePicker";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { IconButton } from "@/components/shared/IconButton";
import { ListRow } from "@/components/shared/ListRow";
import { UserAvatar } from "@/components/shared/UserAvatar";

import { habitsApi } from "./api";
import { sayIt } from "./press";
import type { Habit } from "./types";
import { useAtHome, type HabitTools } from "./useHabits";

/** Who does this one habit with me: ask more people, or stop doing it together. */
export function Together({ open, onClose, habit, circle, fileId, tools }: { open: boolean; onClose: () => void; habit: Habit; circle: HabitCircleState | undefined; fileId: string; tools: HabitTools }) {
  const [picked, setPicked] = useState<RoomUser[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => setPicked([]), [open]);
  const run = async (fn: () => Promise<unknown>, said: string) => {
    setBusy(true);
    const ok = (await tools.away(async () => (await fn(), true))) === true;
    setBusy(false);
    if (!ok) return;
    onClose();
    sayIt(said);
  };
  const mine = !circle || circle.mine;
  // Who no longer lives here stays in the ones they're in, and asks nobody.
  const asks = useAtHome() && mine;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={circle ? "Doing it together" : "Do it together"}
      description="Everyone gets a piece of the circle. They see this habit, who's done it today, and the days you all did. Never who missed one, and never your other habits."
      widthClass="max-w-[440px]"
      footer={
        <>
          {circle && (
            <Button variant="ghost" className="mr-auto" disabled={busy} onClick={() => void run(() => habitsApi.leave(circle.id), `${habit.name} is only yours again`)}>
              Stop doing it together
            </Button>
          )}
          {asks && (
            <Button variant="primary" loading={busy} disabled={!picked.length} onClick={() => void run(() => habitsApi.invite(fileId, habit.id, picked.map((p) => p.id)), picked.length === 1 ? "Asked. Their piece shows when they say yes." : "Asked. Their pieces show when they say yes.")}>
              {picked.length > 1 ? `Ask ${picked.length} people` : "Ask them"}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {circle && (
          <div className="flex flex-col">
            {circle.people
              .filter((p) => !p.you)
              .map((p) => (
                <ListRow
                  key={p.id}
                  leading={<UserAvatar name={p.name} userId={p.id} avatarUrl={p.avatar_url} color={p.color} size={32} />}
                  title={p.name}
                  subtitle={p.joined ? undefined : "Asked, no answer yet"}
                  action={circle.mine ? <IconButton label={`Take ${p.name} off`} icon={X} disabled={busy} onClick={() => void run(() => habitsApi.leave(circle.id, p.id), `${p.name} isn't in it any more`)} /> : undefined}
                />
              ))}
          </div>
        )}
        {asks && <PeoplePicker home selected={picked} onChange={setPicked} exclude={circle?.people.map((p) => p.id) ?? []} />}
      </div>
    </Dialog>
  );
}
