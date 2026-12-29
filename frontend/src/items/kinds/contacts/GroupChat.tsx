import { Mail, MessageCircle } from "lucide-react";

import type { RoomUser } from "@/api/rooms";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";

import type { Facts } from "./book";
import { shortName } from "./model";
import { useReach } from "./reach";
import { ContactAvatar } from "./shared";
import type { Contact } from "./types";

/* Message all: who the chat reaches is said first. Nothing is sent here. */

/** A conversation holds this many others. */
const MOST = 20;

export function split(people: Contact[], users: Facts["users"]) {
  const here: { c: Contact; user: RoomUser }[] = [];
  const mail: Contact[] = [];
  const neither: Contact[] = [];
  for (const c of people) {
    const user = users[c.id];
    if (user) {
      if (!here.some((h) => h.user.id === user.id)) here.push({ c, user });
    } else if (c.emails.some((e) => e.value.trim())) mail.push(c);
    else neither.push(c);
  }
  return { here, mail, neither };
}

/** "Mum, Sam and Priya". */
export function names(l: Contact[]): string {
  const n = l.slice(0, 6).map(shortName);
  if (l.length > 6) n.push(`${l.length - 6} more`);
  return n.length < 2 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
}

export function GroupChat({ title, people, users, open, onClose }: { title: string; people: Contact[]; users: Facts["users"]; open: boolean; onClose: () => void }) {
  const reach = useReach();
  const { here, mail, neither } = split(people, users);
  const tooMany = here.length > MOST;
  const emails = mail.map((c) => c.emails.find((e) => e.value.trim())?.value ?? "");
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="sm"
      title={`Message ${title}`}
      description={here.length && !tooMany ? `One chat on Promptly with ${names(here.map((h) => h.c))}.` : undefined}
      footer={
        <>
          {mail.length > 0 && (
            <Button
              variant={here.length && !tooMany ? undefined : "primary"}
              leftIcon={<Mail className="h-4 w-4" />}
              onClick={() => {
                onClose();
                void reach.email(emails);
              }}
            >
              {here.length ? "Email the others" : "Write an email"}
            </Button>
          )}
          {here.length > 0 && !tooMany && (
            <Button
              variant="primary"
              leftIcon={<MessageCircle className="h-4 w-4" />}
              onClick={() => {
                onClose();
                void reach.openChat(here.map((h) => h.user.id));
              }}
            >
              Open the chat
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3 pb-2">
        {here.length > 0 && (
          <div className="flex justify-center py-3">
            {here.slice(0, 7).map(({ c, user }) => (
              <ContactAvatar key={c.id} contact={c} size={54} also={user.avatar_url} className="-mx-1.5 shadow-[0_0_0_3px_var(--pop)]" />
            ))}
          </div>
        )}
        {tooMany && <p>{here.length} people are on Promptly. One chat holds {MOST}, so choose fewer, or start a group in Rooms.</p>}
        {!here.length && !mail.length && <p className="ct-small">Nobody in {title} is on Promptly or has an email address here yet.</p>}
        {mail.length > 0 && (
          <p className="ct-small">
            {names(mail)} {mail.length === 1 ? "isn’t" : "aren’t"} on Promptly, but {mail.length === 1 ? "has" : "have"} an email address.
          </p>
        )}
        {neither.length > 0 && (here.length > 0 || mail.length > 0) && <p className="ct-small">Left out, with only a phone number or nothing: {names(neither)}.</p>}
      </div>
    </Dialog>
  );
}
