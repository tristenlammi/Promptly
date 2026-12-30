/** "Save as contact": what the other app says about somebody, to look over and
 *  change, into your Contacts. Somebody you have already gets it added. */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router-dom";

import { personPath } from "@/api/peopleHub";
import { roomAppsApi, type ContactCard, type SamePerson } from "@/api/roomApps";
import type { Bootstrap } from "@/api/rooms";
import { Button } from "@/components/shared/Button";
import { Tick } from "@/components/shared/CheckRow";
import { Dialog } from "@/components/shared/Dialog";
import { Field, TextInput } from "@/components/shared/Field";
import { ListRow } from "@/components/shared/ListRow";
import { Skeleton } from "@/components/shared/Skeleton";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { appName } from "./model";

export interface WhoToSave {
  roomId: string;
  personId?: string | null;
  name: string;
}

const WHY: Record<SamePerson["why"], string> = { number: "The same number", email: "The same email address", link: "The same profile", name: "The same name. Is it them?" };

export function SaveContact({ b, who, onClose }: { b: Bootstrap; who: WhoToSave | null; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["rooms", "contact-card", who?.roomId, who?.personId],
    queryFn: () => roomAppsApi.contactCard(who!.roomId, who!.personId),
    enabled: !!who,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  return (
    <Dialog open={!!who} onClose={onClose} title="Save as contact" size="sm">
      {q.isError ? (
        <p className="pb-3">{apiErrorMessage(q.error, "Their details couldn't be fetched just now.")}</p>
      ) : !q.data || q.isFetching ? (
        <div className="flex items-center gap-4 pb-6" role="status" aria-label="Looking up what's known">
          <Skeleton className="h-16 w-16 !rounded-full" />
          <Skeleton className="h-11 flex-1" />
        </div>
      ) : (
        who && <Card key={q.data.person_id} b={b} roomId={who.roomId} card={q.data} onClose={onClose} />
      )}
    </Dialog>
  );
}

function Card({ b, roomId, card, onClose }: { b: Bootstrap; roomId: string; card: ContactCard; onClose: () => void }) {
  const navigate = useNavigate();
  const sure = card.already.find((c) => c.why !== "name");
  const [into, setInto] = useState<string | null>(sure?.id ?? null);
  const [name, setName] = useState(card.name);
  const [phones, setPhones] = useState(card.phones.join(", "));
  const [picture, setPicture] = useState(!!card.picture_url);
  const [link, setLink] = useState(!!card.link);
  const [busy, setBusy] = useState(false);
  const app = appName(b, card.app);
  const target = card.already.find((c) => c.id === into);
  const save = async () => {
    setBusy(true);
    try {
      const got = await roomAppsApi.saveContact(roomId, { person_id: card.person_id, name: name.trim(), phones: phones.split(",").map((p) => p.trim()).filter(Boolean), picture, link, ...(into ? { into } : {}) });
      onClose();
      toast.success(got.added_to ? `Added to ${got.name} in Contacts` : `${got.name} is in your contacts`, { action: { label: "Open", onClick: () => navigate(personPath({ kind: "c", fileId: got.file_id, contactId: got.contact_id })) } });
    } catch (err) {
      toast.error(apiErrorMessage(err, "That couldn't be saved. Try again."));
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4 pb-2">
      {card.already.length > 0 && (
        <div role="radiogroup" aria-label="Where to">
          {card.already.map((c) => (
            <ListRow key={c.id} leading={<UserAvatar name={c.name} userId={c.id} size={36} title="" />} title={`Add to ${c.name}`} subtitle={WHY[c.why]} trailing={<Tick done={into === c.id} />} selected={into === c.id} onClick={() => setInto(c.id)} className="-mx-3" />
          ))}
          <ListRow title="Make a new contact" trailing={<Tick done={!into} />} selected={!into} onClick={() => setInto(null)} className="-mx-3" />
        </div>
      )}
      <div className="flex items-end gap-4">
        <button type="button" disabled={!card.picture_url} onClick={() => setPicture((v) => !v)} aria-pressed={picture} aria-label="Save their picture too" className="relative shrink-0 rounded-full transition-opacity" style={{ opacity: card.picture_url && !picture ? 0.35 : 1 }}>
          <UserAvatar name={card.name} userId={card.person_id} avatarUrl={card.picture_url} size={64} title="" />
        </button>
        {into ? (
          <p className="min-w-0 flex-1 pb-2">
            <b className="block truncate font-semibold">{target?.name}</b>
            <span className="ui-small">{target?.photo ? "Their own photo there stays." : "What's missing there is added."}</span>
          </p>
        ) : (
          <Field label="Name" className="min-w-0 flex-1">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
          </Field>
        )}
      </div>
      <Field label="Phone number" hint={card.phones.length ? undefined : `${app} doesn't tell their number. Leave it empty or add it.`}>
        <TextInput type="tel" value={phones} onChange={(e) => setPhones(e.target.value)} maxLength={200} />
      </Field>
      {card.link && <ListRow title={`Their ${app} profile`} subtitle={card.link.replace(/^https?:\/\/(www\.)?/, "")} trailing={<Tick done={link} />} onClick={() => setLink((v) => !v)} className="-mx-3" />}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={busy || (!into && !name.trim())} onClick={() => void save()}>
          Save
        </Button>
      </div>
    </div>
  );
}
