import type { Message, Room, RoomUser } from "@/api/rooms";

import type { Tag } from "../mentions";

/** What a plan starts from: the words it was read out of, and the poll. */
export interface PlanFrom {
  words?: string;
  title?: string;
  pollId?: string;
}

/** What every message of the open chat needs to know. It stays the same object
 *  while messages come and go, so that only what changed is drawn again. */
export interface MessageCtx {
  meId: string;
  meName: string;
  users: Record<string, RoomUser>;
  /** Everybody in the chat, you too. */
  people: RoomUser[];
  tags: Tag[];
  /** More than two people: names and faces help. */
  group: boolean;
  canModerate: boolean;
  phone: boolean;
  canCall: boolean;
  /** The rooms read here: one, or somebody's chats of several apps. What can be
   *  done with a message depends on where it is (``apps/model.ts``). */
  roomOf: (m: Pick<Message, "room_id">) => Room;
  /** What another app is called ("Messenger"). */
  appName: (app: string) => string;
  /** Nothing can be sent here (a block). */
  readOnly: boolean;
  onReply: (m: Message) => void;
  onEdit: (m: Message) => void;
  onAsk: (m: Message) => void;
  onForward: (m: Message) => void;
  onJump: (seq: number, id?: string, roomId?: string) => void;
  onPhoto: (id: string, m: Message) => void;
  onPlan?: (from: PlanFrom) => void;
  /** Hold, right-click or Enter: the message comes up with all you can do. */
  onLift: (m: Message, el: HTMLElement) => void;
  /** Who reacted. */
  onReacted: (m: Message, emoji: string) => void;
}
