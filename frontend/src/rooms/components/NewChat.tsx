import { useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useEffect, useState } from "react";

import { roomsApi, type Bootstrap, type RoomUser, type SameGroup } from "@/api/rooms";
import { Button } from "@/components/shared/Button";
import { Tick } from "@/components/shared/CheckRow";
import { Dialog } from "@/components/shared/Dialog";
import { Field, SearchField, TextInput } from "@/components/shared/Field";
import { ListRow } from "@/components/shared/ListRow";
import { SkeletonAvatarRows } from "@/components/shared/Skeleton";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { BOOTSTRAP_KEY, upsertRoom } from "../cache";
import { nameList, personMatches } from "../chats";
import { useRoomPeople } from "./PickChats";
import { UserAvatar } from "./ui";

const COLOURS = ["#5B6DD9", "#3E8E5A", "#C08B2C", "#C2557A", "#3B7DD8", "#7B6CD9", "#4F8A8B", "#8A6F5A"];

/** Tick people: with two letters anybody here, before that those you know. */
export function PickPeople({ b, picked, onPicked, without = [] }: { b: Bootstrap; picked: RoomUser[]; onPicked: (p: RoomUser[]) => void; without?: string[] }) {
  const [q, setQ] = useState("");
  const people = useRoomPeople(q);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hidden = new Set([b.me.id, ...without]);
  const shown = (people.data ?? []).filter((u) => !hidden.has(u.id) && personMatches(u, words));
  const toggle = (u: RoomUser) => {
    onPicked(picked.some((p) => p.id === u.id) ? picked.filter((p) => p.id !== u.id) : [...picked, u]);
    setQ("");
  };
  return (
    <div className="flex min-h-0 flex-col gap-2">
      <SearchField value={q} onChange={setQ} label="Search people" placeholder="Who?" />
      {picked.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Chosen">
          {picked.map((u) => (
            <li key={u.id}>
              <button type="button" className="rm-chosen ui-reach" onClick={() => toggle(u)} aria-label={`Leave out ${u.name || u.username}`}>
                <UserAvatar user={u} size={24} />
                {u.short || u.name || u.username}
                <X aria-hidden className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {people.isLoading ? (
        <SkeletonAvatarRows count={5} />
      ) : (
        <ul aria-label="People" className="-mx-2 max-h-[42dvh] overflow-y-auto">
          {shown.map((u) => {
            const on = picked.some((p) => p.id === u.id);
            return (
              <li key={u.id}>
                <ListRow leading={<UserAvatar user={u} size={40} />} title={u.name || u.username} subtitle={u.name && u.name !== u.username ? u.username : undefined} trailing={<Tick done={on} />} selected={on} onClick={() => toggle(u)} />
              </li>
            );
          })}
          {!shown.length && <li className="ui-small px-3 py-6 text-center">{q.trim().length >= 2 ? (people.isFetching ? "Looking…" : "Nobody by that name.") : "Type two letters of a name to find anybody here."}</li>}
        </ul>
      )}
    </div>
  );
}

/** Start a chat: with one person, or with several as a group. A group with
 *  the same people that's already there is offered first. */
export function NewChat({ b, open, onClose, onOpen, start }: { b: Bootstrap; open: boolean; onClose: () => void; onOpen: (roomId: string) => void; start?: RoomUser[] }) {
  const qc = useQueryClient();
  const [picked, setPicked] = useState<RoomUser[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [same, setSame] = useState<SameGroup[] | null>(null);
  useEffect(() => {
    if (!open) return;
    setPicked(start ?? []);
    setName("");
    setSame(null);
    setBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only as it opens
  }, [open]);
  const many = picked.length > 1;
  const names = nameList(picked.map((u) => u.short || u.name || u.username));

  const go = async (again = false) => {
    if (!picked.length || busy) return;
    setBusy(true);
    try {
      if (!many) {
        const room = await roomsApi.openDm([picked[0].id]);
        upsertRoom(qc, room, { [picked[0].id]: picked[0] });
        onOpen(room.id);
        return;
      }
      const colour = COLOURS[[...names].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % COLOURS.length];
      const got = await roomsApi.createSpace({ name: name.trim(), color: colour, user_ids: picked.map((u) => u.id), again });
      if ("same" in got) {
        setSame(got.same);
        return;
      }
      await qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      onOpen(got.main_room_id ?? got.rooms[0].id);
    } catch (err) {
      toast.error(apiErrorMessage(err, "That chat couldn't be started. Try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={same ? "You have a group with them" : "New chat"}
      size="md"
      footer={
        same ? (
          <>
            <Button variant="ghost" onClick={() => setSame(null)}>
              Back
            </Button>
            <Button loading={busy} onClick={() => void go(true)}>
              Start another one
            </Button>
          </>
        ) : (
          <Button variant="primary" block disabled={!picked.length} loading={busy} onClick={() => void go()}>
            {many ? "Start the group" : "Start"}
          </Button>
        )
      }
    >
      {same ? (
        <div className="flex flex-col gap-1">
          <p className="ui-small mb-2">With {names}, and nobody else:</p>
          {same.map((s) => (
            <ListRow key={s.id} title={s.name} subtitle="Open it" onClick={() => onOpen(s.room_id)} />
          ))}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <PickPeople b={b} picked={picked} onPicked={setPicked} />
          {many && (
            <Field label="What's it called?" hint="It can go without: then it's called after the people in it.">
              <TextInput value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void go()} />
            </Field>
          )}
        </div>
      )}
    </Dialog>
  );
}
