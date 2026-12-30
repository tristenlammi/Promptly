/**
 * Where you write. A plus with everything that can go along, the box with the
 * camera in it, and one round button: the microphone while there's nothing to
 * send, Send as soon as there is.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, BarChart3, CalendarPlus, Camera, Check, ChevronDown, Clapperboard, FileText, Images, MapPin, Paperclip, Pencil, Plus, Smile, Sparkles, Users, X } from "lucide-react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";

import { crossApi, type ShareKind } from "@/api/crossapp";
import type { PhotoItem } from "@/api/photos";
import { roomsApi, type Attachment, type GifSearchConfig, type LibraryGif, type Message, type Room, type RoomUser, type SavedGif, type SharedPlace } from "@/api/rooms";
import { useThingMentions } from "@/components/links/useThingMentions";
import { Dialog } from "@/components/shared/Dialog";
import { IconButton } from "@/components/shared/IconButton";
import { Menu } from "@/components/shared/Menu";
import { Popover } from "@/components/shared/Popover";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { editMessage, sendMessage } from "../actions";
import { AppMark } from "../apps/marks";
import { canEditIn, fileProblem, type Rights } from "../apps/model";
import { shortName } from "../cache";
import { personMatches, saidWords, whatOf } from "../chats";
import { clearDraft, getDraft, setDraft } from "../drafts";
import { useRoomFeatures } from "../features";
import { fileSize } from "../format";
import { takeIncomingShare, useIncomingShare } from "../incomingShare";
import { continueList } from "../listContinue";
import { asksPromptly, toSent, toShown, type Tag } from "../mentions";
import { useRoomsStore, type LocalFile } from "../store";
import { useCamera } from "../useCamera";
import { useUploads } from "../useUploads";
import { canRecord } from "../voiceRecorder";
import { canChange } from "./Bubble";
import { CameraView } from "./CameraView";
import { GifPicker } from "./GifPicker";
import { isImage, isVideo } from "./Pictures";
import { AskSheet } from "./Poll";
import { SHARE_ICONS } from "./ShareCard";
import { Tray, type TrayAction } from "./Tray";
import { EmojiGrid, UserAvatar } from "./ui";
import { VoiceButton } from "./VoiceButton";
import { AttachedPlace, WhereSheet } from "./Where";

export interface ComposerAttachment {
  kind: ShareKind;
  id: string;
}

export interface ComposerHandle {
  addFiles: (files: File[]) => void;
  focus: () => void;
  /** "@promptly " in front, ready for your question. */
  ask: () => void;
}

/** One of the apps this chat can be written in. */
export interface Via {
  roomId: string;
  app: string;
  name: string;
}

const HERE: Via[] = [];

interface Candidate {
  key: string;
  insert: string;
  label: string;
  hint?: string;
  user?: RoomUser;
}

export const Composer = forwardRef<
  ComposerHandle,
  {
    roomId: string;
    room: Room;
    /** What this chat takes: everything, or what the other app does. */
    rights: Rights;
    /** Where it can go, this one among them; empty without other apps. */
    via?: Via[];
    onVia?: (roomId: string) => void;
    /** What you're writing is kept under this: one for a whole person. */
    draftKey: string;
    title: string;
    people: RoomUser[];
    tags: Tag[];
    meId: string;
    phone: boolean;
    users: Record<string, RoomUser>;
    replyTo: Message | null;
    onCancelReply: () => void;
    editing: Message | null;
    onEdit: (m: Message | null) => void;
    onPlan: () => void;
    /** Something that goes as a card with the next message (``?share=``). */
    attachment?: ComposerAttachment | null;
    onClearAttachment?: () => void;
    gifSearch?: GifSearchConfig | null;
  }
>(function Composer({ roomId, room, rights, via = HERE, onVia, draftKey, title, people, tags, meId, phone, users, replyTo, onCancelReply, editing, onEdit, onPlan, attachment, onClearAttachment, gifSearch }, ref) {
  const qc = useQueryClient();
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // Photos and videos only: on a phone this opens the phone's own picker.
  const photoInput = useRef<HTMLInputElement>(null);
  const emojiBtn = useRef<HTMLButtonElement>(null);
  const plusBtn = useRef<HTMLButtonElement>(null);
  const viaBtn = useRef<HTMLButtonElement>(null);
  const [choosing, setChoosing] = useState(false);
  const own = rights.own;
  const here = via.find((v) => v.roomId === roomId);
  const features = useRoomFeatures();
  const [micCapable] = useState(canRecord);
  const camera = useCamera(roomId, meId, replyTo?.id ?? null, onCancelReply);
  const { uploads, add, remove, handOver } = useUploads(roomId);

  const [text, setText] = useState(() => getDraft(meId, draftKey));
  const [caret, setCaret] = useState(0);
  const [place, setPlace] = useState<SharedPlace | null>(null);
  const [chosen, setChosen] = useState<PhotoItem[]>([]);
  const [tray, setTray] = useState(false);
  const [sheet, setSheet] = useState<"poll" | "gif" | "emoji" | "where" | null>(null);
  const [voiceActive, setVoiceActive] = useState(false);
  const [sharing, setSharing] = useState(false);
  const thing = useThingMentions({ ref: ta, value: own ? text : "", onChange: setText });
  const lastTyping = useRef(0);
  const savedDraft = useRef<string | null>(null);

  useEffect(() => {
    if (!editing) setDraft(meId, draftKey, text);
  }, [text, draftKey, editing, meId]);

  const focusEnd = () =>
    requestAnimationFrame(() => {
      const el = ta.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
      setCaret(el.value.length);
    });

  // Changing something you said, and back to what you were writing.
  const editingId = editing?.id ?? null;
  useEffect(() => {
    if (editing) {
      savedDraft.current = text;
      setText(toShown(editing.body, tags));
      setTray(false);
      focusEnd();
    } else if (savedDraft.current !== null) {
      setText(savedDraft.current);
      savedDraft.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as it begins and ends
  }, [editingId]);

  useEffect(() => {
    if (!replyTo) return;
    setTray(false);
    ta.current?.focus({ preventScroll: true });
  }, [replyTo]);

  // As high as what's in it.
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, Math.max(132, Math.round(window.innerHeight * 0.3)))}px`;
  }, [text]);

  const addFiles = useCallback(
    (files: File[]) => {
      if (editing) return;
      const good = files.filter((f) => {
        const no = fileProblem(here?.name ?? "That app", rights, f);
        if (no) toast.error(no);
        return !no;
      });
      if (good.length) add(good);
      setTray(false);
    },
    [editing, add, rights, here?.name],
  );
  const ask = useCallback(() => {
    setText((t) => (asksPromptly(toSent(t, tags)) ? t : `@promptly ${t}`));
    focusEnd();
  }, [tags]);
  useImperativeHandle(ref, () => ({ addFiles, focus: () => ta.current?.focus({ preventScroll: true }), ask }), [addFiles, ask]);

  // Shared into Rooms from another app, and this chat was chosen: the files
  // are attached and the words wait in the box. Nothing is sent yet.
  const incoming = useIncomingShare();
  useEffect(() => {
    if (!incoming || incoming.roomId !== roomId || editing) return;
    const got = takeIncomingShare(roomId);
    if (!got) return;
    if (got.files.length) addFiles(got.files);
    if (got.place) setPlace(got.place);
    if (got.text) setText((cur) => (cur.trim() ? `${cur.replace(/\s+$/, "")}\n${got.text}` : got.text));
    ta.current?.focus({ preventScroll: true });
  }, [incoming, roomId, editing, addFiles]);

  // ---- @ ----
  const mention = useMemo(() => {
    if (!own) return null;
    const before = text.slice(0, caret);
    const m = /(^|\s)@([\p{L}\p{N}._-]{0,32})$/u.exec(before);
    return m ? { q: m[2].toLowerCase(), start: before.length - m[2].length - 1 } : null;
  }, [text, caret, own]);
  const [at, setAt] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const candidates = useMemo<Candidate[]>(() => {
    if (!mention) return [];
    const q = mention.q;
    const tagOf = new Map(tags.map((t) => [t.username, t.shown]));
    const found = people
      .filter((u) => u.id !== meId && (!q || personMatches(u, [q])))
      .map((u) => ({ key: u.id, insert: tagOf.get(u.username) ?? u.username, label: u.name || u.username, user: u }))
      .sort((a, b) => Number(!a.label.toLowerCase().startsWith(q)) - Number(!b.label.toLowerCase().startsWith(q)));
    return [
      ...("promptly".startsWith(q) ? [{ key: "promptly", insert: "promptly", label: "Promptly", hint: "sees this message only" }] : []),
      ...found.slice(0, 8),
      ...("everyone".startsWith(q) && people.length > 2 ? [{ key: "everyone", insert: "everyone", label: "Everyone", hint: "everybody here hears about it" }] : []),
    ];
  }, [mention, people, tags, meId]);
  const mentioning = !!mention && candidates.length > 0 && dismissed !== mention.start;
  useEffect(() => setAt(0), [mention?.q]);

  const put = (start: number, end: number, s: string) => {
    const pos = start + s.length;
    setText(text.slice(0, start) + s + text.slice(end));
    requestAnimationFrame(() => {
      ta.current?.focus({ preventScroll: true });
      ta.current?.setSelectionRange(pos, pos);
      setCaret(pos);
    });
  };
  const pick = (c: Candidate) => mention && put(mention.start, caret, `@${c.insert} `);
  const insert = (s: string) => put(ta.current?.selectionStart ?? text.length, ta.current?.selectionEnd ?? text.length, s);

  // ---- send ----
  const attached = !editing && attachment ? attachment : null;
  const withPlace = !editing && !attached ? place : null;
  const good = uploads.filter((u) => !u.error);
  const canSend = !sharing && (text.trim().length > 0 || (!editing && (good.length > 0 || chosen.length > 0)) || !!attached || !!withPlace);
  const showMic = (own ? features.voice_messages : rights.voice) && micCapable && !editing && (voiceActive || !canSend);
  const asks = own && asksPromptly(toSent(text, tags));

  /** What was chosen, for the message: shown from here, sent when it's up. */
  const takeFiles = (): { files: LocalFile[]; ready: () => Promise<Attachment[]> } | undefined => {
    const mine = handOver();
    const picked = chosen;
    setChosen([]);
    if (!mine.length && !picked.length) return undefined;
    const got = new Map<string, Promise<Attachment>>();
    return {
      files: [
        ...mine.map(({ name, mime, size, url, ratio }) => ({ name, mime, size, url, ratio })),
        ...picked.map((p) => ({ name: p.filename, mime: "image/jpeg", size: 0, url: p.thumb, ratio: p.width && p.height ? p.width / p.height : undefined })),
      ],
      ready: () =>
        Promise.all([
          ...mine.map((u) => u.get()),
          ...picked.map((p) => {
            const had = got.get(p.id);
            if (had) return had;
            const now = roomsApi.attachPhoto(roomId, p.id);
            got.set(p.id, now);
            now.catch(() => got.delete(p.id));
            return now;
          }),
        ]),
    };
  };

  const submit = async () => {
    if (!canSend) return;
    const body = own ? toSent(text.trim(), tags) : text.trim();
    if (rights.textMax && body.length > rights.textMax) {
      toast.error(`That's too long for ${here?.name ?? "that app"}: ${body.length} of ${rights.textMax} characters.`);
      return;
    }
    if (editing) {
      if (body && body !== editing.body && !(await editMessage(editing, body))) return;
      onEdit(null);
      return;
    }
    if (attached) {
      // The card goes as its own message, with the words as its note.
      setSharing(true);
      try {
        await crossApi.share({ room_id: roomId, kind: attached.kind, id: attached.id, note: body });
      } catch (err) {
        const gone = (err as { response?: { status?: number } })?.response?.status === 404;
        toast.error(gone ? "That can't be sent: it's gone, or it isn't shared with you." : apiErrorMessage(err, "That couldn't be sent. Try again."));
        return;
      } finally {
        setSharing(false);
      }
      onClearAttachment?.();
    }
    setText("");
    clearDraft(meId, draftKey);
    lastTyping.current = 0;
    setTray(false);
    const uploading = takeFiles();
    if (attached) {
      if (uploading) void sendMessage(qc, roomId, { body: "", reply_to_id: null, attachments: [], uploading });
      return;
    }
    setPlace(null);
    const reply = replyTo?.id ?? null;
    onCancelReply();
    void sendMessage(qc, roomId, { body, reply_to_id: reply, attachments: [], place: withPlace, uploading });
  };

  // A GIF goes by itself the moment it's picked. What you were writing stays.
  const sendGif = (gif: LibraryGif) => {
    setSheet(null);
    setTray(false);
    const reply = replyTo?.id ?? null;
    onCancelReply();
    void sendMessage(qc, roomId, { body: "", reply_to_id: reply, attachments: [], gif });
  };
  const sendSavedGif = (g: SavedGif) => {
    if (g.source === "provider") return sendGif(g.gif);
    setSheet(null);
    setTray(false);
    const reply = replyTo?.id ?? null;
    onCancelReply();
    let got: ReturnType<typeof roomsApi.attachSaved> | null = null;
    void sendMessage(qc, roomId, {
      body: "",
      reply_to_id: reply,
      attachments: [],
      uploading: {
        files: [{ name: g.filename, mime: g.mime, size: g.size, url: g.url, ratio: g.width && g.height ? g.width / g.height : undefined }],
        ready: async () => {
          got ??= roomsApi.attachSaved(roomId, g.id);
          try {
            return [await got];
          } catch (err) {
            got = null;
            throw err;
          }
        },
      },
    });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (thing.onKeyDown(e)) return;
    if (mentioning) {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (step) {
        e.preventDefault();
        return setAt((i) => (i + step + candidates.length) % candidates.length);
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        return pick(candidates[at] ?? candidates[0]);
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        return setDismissed(mention!.start);
      }
    }
    if (e.key === "Escape" && (editing || replyTo || tray)) {
      e.preventDefault();
      e.stopPropagation();
      if (editing) onEdit(null);
      else if (tray) setTray(false);
      else onCancelReply();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !phone && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
      return;
    }
    if (e.key === "ArrowUp" && !phone && !editing && text === "" && !e.altKey) {
      const mine = useRoomsStore.getState().windows[roomId]?.messages.slice().reverse().find((m) => canChange(m, meId) && canEditIn(room, m));
      if (mine) {
        e.preventDefault();
        onEdit(mine);
      }
    }
  };

  const onChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const el = e.target;
    const pos = el.selectionStart ?? el.value.length;
    // A new line after a list's line carries the list on ("2. ", "- ").
    const list = continueList(text, el.value, pos);
    setText(list ? list.value : el.value);
    setCaret(list ? list.caret : pos);
    if (list) requestAnimationFrame(() => ta.current?.setSelectionRange(list.caret, list.caret));
    if (rights.typing && !editing && el.value.trim() && Date.now() - lastTyping.current > 3000) {
      lastTyping.current = Date.now();
      void roomsApi.typing(roomId).catch(() => undefined);
    }
  };

  const actions: TrayAction[] = [
    ...(rights.photo ? [{ label: "Photos", icon: Images, run: () => photoInput.current?.click() }] : []),
    ...(rights.file ? [{ label: "File", icon: FileText, run: () => fileInput.current?.click() }] : []),
    // What another app can't take isn't offered.
    ...(own
      ? [
          { label: "GIF", icon: Clapperboard, run: () => setSheet("gif") },
          ...(features.polls ? [{ label: "Poll", icon: BarChart3, run: () => setSheet("poll") }] : []),
          { label: "Plan", icon: CalendarPlus, run: onPlan },
          { label: "Location", icon: MapPin, run: () => setSheet("where") },
        ]
      : []),
  ];
  const openTray = () => {
    if (!tray) ta.current?.blur(); // The tray takes the keyboard's place.
    setTray(!tray);
  };

  const thumb = replyTo?.attachments.find((a) => isImage(a) || isVideo(a))?.thumb_url;
  const replyName = !replyTo ? "" : replyTo.kind === "promptly" ? "Promptly" : replyTo.author_id === meId ? "yourself" : shortName(users, replyTo.author_id);
  const folded = !!text.trim();
  const inBox = "rm-in-box";

  return (
    <div className="rm-comp">
      <div className="rm-comp-in">
        {mentioning && (
          <div role="listbox" aria-label="Who do you mean?" className="rm-mentions ui-pop promptly-scroll">
            {candidates.map((c, i) => (
              <button key={c.key} type="button" role="option" aria-selected={i === at} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(c)}>
                {c.user ? <UserAvatar user={c.user} size={28} /> : <span className="rm-mention-icon">{c.key === "promptly" ? <Sparkles className="text-[var(--accent)]" /> : <Users />}</span>}
                <b>{c.label}</b>
                {c.hint && <small>{c.hint}</small>}
              </button>
            ))}
          </div>
        )}

        {(replyTo || editing) && (
          <div className="rm-reply">
            {editing ? <Pencil aria-hidden /> : thumb ? <img src={thumb} alt="" /> : null}
            <p>
              {editing ? (
                "Change your message"
              ) : (
                <>
                  Answer to <b>{replyName}</b>: {saidWords({ body: toShown(replyTo!.body, tags), what: whatOf(replyTo!) }, replyTo!.author_id === meId, 90)}
                </>
              )}
            </p>
            <IconButton label={editing ? "Leave it as it was" : "Don't answer this one"} icon={X} onClick={() => (editing ? onEdit(null) : onCancelReply())} />
          </div>
        )}
        {asks && !editing && (
          <p className="rm-note" role="status">
            <Sparkles aria-hidden />
            {replyTo ? "Promptly will see the words of these two messages, and nothing else here." : "Promptly will see the words of this message, and nothing else here."}
          </p>
        )}

        {attached && <AttachedShare attachment={attached} onRemove={() => onClearAttachment?.()} />}
        {withPlace && <AttachedPlace place={withPlace} onRemove={() => setPlace(null)} />}
        {(uploads.length > 0 || (!tray && chosen.length > 0)) && (
          <ul className="rm-ups" aria-label="Goes with your message">
            {uploads.map((u) => (
              <li key={u.key} data-error={u.error ? "" : undefined} data-file={u.url ? undefined : ""} title={u.error ?? u.name}>
                {u.url && !u.mime.startsWith("video/") ? (
                  <img src={u.url} alt={u.name} />
                ) : u.url ? (
                  <video src={`${u.url}#t=0.1`} muted playsInline preload="metadata" aria-label={u.name} />
                ) : (
                  <span>
                    <b>{u.name}</b>
                    <small>{u.error ?? fileSize(u.size)}</small>
                  </span>
                )}
                {!u.att && !u.error && u.progress > 0 && <i style={{ transform: `scaleX(${u.progress})` }} role="progressbar" aria-label={`${u.name}, sending`} aria-valuenow={Math.round(u.progress * 100)} />}
                <button type="button" className="ui-reach" aria-label={`Leave out ${u.name}`} onClick={() => remove(u.key)}>
                  <X aria-hidden />
                </button>
              </li>
            ))}
            {!tray &&
              chosen.map((p) => (
                <li key={p.id}>
                  <img src={p.thumb!} alt="" />
                  <button type="button" className="ui-reach" aria-label="Leave this photo out" onClick={() => setChosen(chosen.filter((x) => x.id !== p.id))}>
                    <X aria-hidden />
                  </button>
                </li>
              ))}
          </ul>
        )}

        <div className="rm-write">
          {!editing && actions.length > 0 && (
            <button ref={plusBtn} type="button" className="rm-plus" aria-label={own ? "Add a photo, poll, plan or place" : "Add a photo or file"} aria-expanded={tray} onClick={openTray}>
              <Plus aria-hidden />
            </button>
          )}
          <div className="rm-box">
            {here && !editing && (via.length > 1 ? (
              <button ref={viaBtn} type="button" className="rm-pick" aria-haspopup="menu" aria-expanded={choosing} aria-label={`Sending on ${here.name}. Change`} onClick={() => setChoosing((v) => !v)}>
                <AppMark app={here.app} name={here.name} size={26} />
                <ChevronDown aria-hidden />
              </button>
            ) : (
              <span className="rm-pick">
                <AppMark app={here.app} name={here.name} size={26} />
              </span>
            ))}
            <textarea
              ref={ta}
              rows={1}
              value={text}
              onChange={onChange}
              onKeyDown={onKeyDown}
              onFocus={() => phone && setTray(false)}
              onSelect={(e) => {
                setCaret(e.currentTarget.selectionStart ?? 0);
                thing.onSelect();
              }}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData.files ?? []);
                if (!files.length) return;
                e.preventDefault();
                addFiles(files);
              }}
              placeholder={editing ? "Your message" : attached || withPlace || uploads.length || chosen.length ? "Say something with it" : here && !phone ? `Message on ${here.name}` : "Message"}
              aria-label={editing ? "Change your message" : here ? `Message ${title} on ${here.name}` : `Message ${title}`}
              enterKeyHint={phone ? "enter" : "send"}
            />
            {thing.popup}
            {(!phone || folded || !!editing) && (
              <button ref={emojiBtn} type="button" className={inBox} aria-label="Emoji" aria-expanded={sheet === "emoji"} onClick={() => setSheet(sheet === "emoji" ? null : "emoji")}>
                <Smile aria-hidden />
              </button>
            )}
            {/* The camera and this phone's photos, one tap away. They step
                aside once you write: the words keep the room. */}
            {phone && !editing && !folded && rights.photo && (
              <>
                <button type="button" className={inBox} aria-label="Photos and videos of this phone" data-testid="composer-photos" onClick={() => photoInput.current?.click()}>
                  <Images aria-hidden />
                </button>
                <button type="button" className={inBox} aria-label="Take a photo or video" data-testid="composer-camera" onClick={camera.start}>
                  <Camera aria-hidden />
                </button>
              </>
            )}
          </div>
          {showMic ? (
            <VoiceButton roomId={roomId} replyToId={replyTo?.id ?? null} onSent={onCancelReply} onActive={setVoiceActive} maxSeconds={features.voice_max_seconds} className="rm-go" />
          ) : (
            <button
              type="button"
              className="rm-go"
              data-send={canSend || undefined}
              aria-label={editing ? "Save" : "Send"}
              disabled={!canSend}
              // Sending mustn't take the box's focus: a phone would drop the
              // keyboard, and the next message means tapping the box again.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (!editing && !tray) ta.current?.focus({ preventScroll: true });
                void submit();
              }}
            >
              {sharing ? <span className="ui-spin" /> : editing ? <Check aria-hidden /> : <ArrowUp aria-hidden />}
            </button>
          )}
        </div>
        <Tray open={tray && !editing} actions={actions} chosen={chosen} onChosen={setChosen} strip={!!rights.photo} />
      </div>

      {via.length > 1 && (
        <Menu
          open={choosing}
          onClose={() => setChoosing(false)}
          anchor={viaBtn.current}
          placement="top-start"
          label="Send on"
          items={via.map((v) => ({
            id: v.roomId,
            text: v.name,
            label: (
              <span className="flex items-center gap-3">
                <AppMark app={v.app} name={v.name} size={24} /> Send on {v.name}
              </span>
            ),
            checked: v.roomId === roomId,
            onSelect: () => {
              onVia?.(v.roomId);
              requestAnimationFrame(() => ta.current?.focus({ preventScroll: true }));
            },
          }))}
        />
      )}

      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          addFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <input
        ref={photoInput}
        type="file"
        accept="image/*,video/*"
        multiple
        hidden
        data-testid="composer-photo-input"
        onChange={(e) => {
          addFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      {camera.open && (
        <CameraView
          roomId={roomId}
          replyToId={replyTo?.id ?? null}
          onClose={camera.close}
          onSent={() => {
            camera.close();
            onCancelReply();
          }}
          onGallery={() => photoInput.current?.click()}
        />
      )}
      <AskSheet open={sheet === "poll"} onClose={() => setSheet(null)} roomId={roomId} />
      <WhereSheet open={sheet === "where"} onClose={() => setSheet(null)} roomId={roomId} chatTitle={title} />
      {phone ? (
        <>
          <Dialog open={sheet === "gif"} onClose={() => setSheet(null)} title="GIFs">
            <GifPicker config={gifSearch ?? null} onPickSaved={sendSavedGif} onPickLibrary={sendGif} className="h-[60dvh] max-h-none" />
          </Dialog>
          <Dialog open={sheet === "emoji"} onClose={() => setSheet(null)} title="Emoji">
            <EmojiGrid
              onPick={(e) => {
                insert(e);
                setSheet(null);
              }}
            />
          </Dialog>
        </>
      ) : (
        <>
          <Popover open={sheet === "gif"} onClose={() => setSheet(null)} anchor={plusBtn.current} placement="top-start" className="w-[400px] overflow-hidden" aria-label="GIFs">
            <GifPicker config={gifSearch ?? null} onPickSaved={sendSavedGif} onPickLibrary={sendGif} />
          </Popover>
          <Popover open={sheet === "emoji"} onClose={() => setSheet(null)} anchor={emojiBtn.current} placement="top-end" className="w-[312px]" aria-label="Emoji">
            <EmojiGrid onPick={insert} />
          </Popover>
        </>
      )}
    </div>
  );
});

/** What ``?share=`` brought along: its card as you see it. */
function AttachedShare({ attachment, onRemove }: { attachment: ComposerAttachment; onRemove: () => void }) {
  const q = useQuery({
    queryKey: ["rooms", "share-preview", attachment.kind, attachment.id],
    queryFn: () => crossApi.preview(attachment.kind, attachment.id),
    staleTime: 60_000,
    retry: false,
  });
  const Icon = SHARE_ICONS[attachment.kind] ?? Paperclip;
  const card = q.data?.card;
  return (
    <div className="rm-with" role="group" aria-label="Goes with your message">
      {card?.thumb ? <img src={card.thumb} alt="" /> : <Icon aria-hidden />}
      <span className={cn("min-w-0 flex-1", q.isPending && "opacity-60")}>
        <b>{q.isPending ? "One moment…" : card ? card.title : "This can't be sent"}</b>
        <small>{q.isPending ? " " : card ? card.subtitle : "It's gone, or it isn't shared with you."}</small>
      </span>
      <IconButton label="Leave it out" icon={X} onClick={onRemove} />
    </div>
  );
}
