import { useEffect, useState } from "react";

import type { RoomUser } from "@/api/rooms";
import { PeoplePicker } from "@/components/people/PeoplePicker";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { ListRow } from "@/components/shared/ListRow";
import { UserAvatar } from "@/components/shared/UserAvatar";

import { budgetApi, type BudgetPerson } from "./api";
import { sayIt, type BudgetTools } from "./useBudget";

/** Who's in this budget. One for the house: everybody opens the same one. */
export function House({ open, onClose, people, mine, fileId, tools, onLook, onLeft }: { open: boolean; onClose: () => void; people: BudgetPerson[]; mine: boolean; fileId: string; tools: BudgetTools; onLook?: () => void; onLeft: () => void }) {
  const [picked, setPicked] = useState<RoomUser[]>([]);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setPicked([]);
    setAsking(false);
  }, [open]);
  const run = async (fn: () => Promise<unknown>, said: string): Promise<boolean> => {
    setBusy(true);
    const ok = (await tools.away(async () => (await fn(), true))) === true;
    setBusy(false);
    if (ok) sayIt(said);
    return ok;
  };
  const leave = async () => {
    if (!(await run(() => budgetApi.leave(fileId), "You have your own budget again"))) return;
    onClose();
    onLeft();
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Who's in this budget"
      description="Opening Budget opens this one for everybody in it. They see everything in it, and each purchase shows who added it."
      widthClass="max-w-[440px]"
      footer={
        mine ? (
          asking ? (
            <Button
              variant="primary"
              loading={busy}
              disabled={!picked.length}
              onClick={async () => {
                if (await run(() => budgetApi.invite(fileId, picked.map((p) => p.id)), "Asked. It starts when they say yes.")) setAsking(false);
                setPicked([]);
              }}
            >
              {picked.length > 1 ? `Ask ${picked.length} people` : "Ask them"}
            </Button>
          ) : (
            <>
              {onLook && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    onClose();
                    onLook();
                  }}
                >
                  Let someone only look
                </Button>
              )}
              <Button variant="primary" onClick={() => setAsking(true)}>
                Add someone
              </Button>
            </>
          )
        ) : (
          <Button variant="ghost" loading={busy} onClick={() => void leave()}>
            Leave, and have my own again
          </Button>
        )
      }
    >
      {asking ? (
        <PeoplePicker selected={picked} onChange={setPicked} exclude={people.map((p) => p.id)} autoFocus />
      ) : (
        <div className="flex flex-col">
          {people.map((p) => (
            <ListRow
              key={p.id}
              leading={<UserAvatar name={p.name} userId={p.id} avatarUrl={p.avatar_url} color={p.color} size={36} />}
              title={p.you ? `${p.name} (you)` : p.name}
              subtitle={!p.joined ? "Asked, hasn't said yes yet" : p.owner ? "Started it" : "Can add and change"}
              trailing={
                mine && !p.owner ? (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => budgetApi.leave(fileId, p.id), p.joined ? `${p.name} isn't in it any more` : "Never mind, then")}>
                    Take off
                  </Button>
                ) : undefined
              }
            />
          ))}
        </div>
      )}
    </Dialog>
  );
}
