import {
  Archive,
  ArchiveRestore,
  ArrowDownAZ,
  ArrowLeft,
  BellPlus,
  Box,
  Check,
  CheckSquare,
  CloudOff,
  Copy,
  FileText,
  Heading,
  History,
  LayoutDashboard,
  LayoutGrid,
  ListChecks,
  ListTodo,
  Mic,
  MoreHorizontal,
  PanelRight,
  Pencil,
  Pin,
  PinOff,
  Send,
  ShoppingBasket,
  SlidersHorizontal,
  Sparkles,
  Square,
  StickyNote,
  Store,
  Tag,
  Trash2,
  Type,
  UserPlus,
  WandSparkles,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router-dom";
import type { Editor } from "@tiptap/react";

import type { PhotoItem } from "@/api/photos";
import { tagColor } from "@/api/tags";
import { ask, useAsk } from "@/components/ask/state";
import { IconButton } from "@/components/shared/IconButton";
import { Menu, type MenuItem } from "@/components/shared/Menu";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { SendToSheet } from "@/components/share/SendToSheet";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useKeyboardInset } from "@/hooks/useKeyboardInset";
import { useAvailableModels } from "@/hooks/useProviders";
import { useWakeLock } from "@/items/kinds/mealplan/helpers";
import { useEditorModel } from "@/lib/editorModel";
import { toast } from "@/store/toastStore";
import { cn } from "@/utils/cn";

import { makeCopy, openAsDocument } from "../across";
import { noteOps } from "../actions";
import { leavesAt, onBoard } from "../board";
import { forShop } from "../lists";
import { notesActions, useNotes } from "../store";
import { COLOR_NAMES, displayTitle, NOTE_COLORS, textDoc, uuid, type Note, type NoteAttachment, type NoteLabel } from "../types";
import { addFiles, cancelUpload, retryUpload, useNoteAttachments } from "../uploads";
import { AddImageButton } from "./AddImage";
import { AddLine } from "./AddLine";
import { AudioPlayer } from "./AudioPlayer";
import { BodyEditor, FormatBar, type BodyEditorHandle } from "./BodyEditor";
import { CopyToWorkspace } from "./CopyToWorkspace";
import { Found } from "./Found";
import { useHere } from "./here";
import { ListEditor } from "./ListEditor";
import { ListView } from "./ListView";
import { stillPlease, useModal } from "./modal";
import { NoteImages } from "./NoteImages";
import { AiSheet, TasksSheet } from "./NoteTools";
import { LabelChooser } from "./pickers";
import { Pop } from "./Pop";
import { Recorder } from "./Recorder";
import { ReminderChip, ReminderPicker } from "./Reminder";
import { ShareDialog } from "./ShareDialog";
import { useWriting } from "./useWriting";
import { momentOf, Versions } from "./Versions";

type Tool = "tidy" | "to_list" | "title" | "tasks" | "send" | "workspace" | "versions" | "share" | "record";
type MenuOf = "main" | "list" | "ai" | "copy";

/**
 * An open note: it grows out of its card. The text or the list first; under
 * it, what the note says something can be done with; at the bottom where the
 * note stays, and the few tools. The rest is behind "More". There is no Save:
 * everything is kept as you type, also without a connection.
 */
export function NoteSheet({ note, onClose, onShop, autoFocus, startWith }: { note: Note; onClose: () => void; onShop: () => void; autoFocus?: "title" | "body" | "list"; startWith?: "record" }) {
  const id = note.id;
  const phone = useIsMobile();
  const asking = useAsk((s) => s.open);
  const covered = useKeyboardInset();
  const navigate = useNavigate();
  const me = useNotes((s) => s.uid);
  const users = useNotes((s) => s.users);
  const sync = useNotes((s) => s.sync);
  const everyNote = useNotes((s) => s.notes);
  const pending = useNotes((s) => s.outbox.some((q) => q.op.id === id && !q.landed));
  const isDraft = useNotes((s) => !!s.drafts[id]);
  const trashed = !!note.trashed_at;
  const isList = note.kind === "list";
  const shop = forShop(note);
  const left = note.items.filter((i) => !i.checked && i.text.trim()).length;

  const w = useWriting(note);
  const { flush } = w;
  const here = useHere(note);
  useWakeLock(shop && left > 0 && !trashed);
  useAvailableModels();
  const model = useEditorModel();
  const hasModel = !!model.providerId && !!model.modelId && !isDraft;

  const [menu, setMenu] = useState<MenuOf | null>(null);
  const [tool, setTool] = useState<Tool | null>(startWith === "record" && !trashed ? "record" : null);
  const [pop, setPop] = useState<null | "labels" | "remind">(null);
  const [colours, setColours] = useState(false);
  const [letters, setLetters] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editOn, setEditOn] = useState<string | null>(null);
  const [point, setPoint] = useState<{ ids: string[] } | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);

  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLButtonElement>(null);
  const moreBtn = useRef<HTMLButtonElement>(null);
  const bellBtn = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const body = useRef<BodyEditorHandle>(null);
  const addField = useRef<HTMLInputElement>(null);

  // -------------------------------------------------------- growing and going
  useLayoutEffect(() => {
    grow(id, box.current, inner.current, shade.current);
    return () => document.querySelectorAll("[data-note-open]").forEach((el) => el.removeAttribute("data-note-open"));
  }, [id]);
  const leaving = useRef(false);
  const leave = () => {
    if (leaving.current) return;
    leaving.current = true;
    flush();
    shrink(id, box.current, inner.current, shade.current, onClose);
  };
  useModal(box, leave);

  // Someone else changed it: opening it is having seen it.
  useEffect(() => {
    if (!isDraft && note.changed && !trashed) notesActions.me(id, { seen: true });
  }, [id, isDraft, note.changed, note.change_seq, trashed]);

  useLayoutEffect(() => {
    const t = titleRef.current;
    if (!t) return;
    t.style.height = "auto";
    t.style.height = `${t.scrollHeight}px`;
  }, [w.title.value, phone]);

  const editable = !trashed;
  useEffect(() => {
    if (!autoFocus || !editable) return;
    const t = window.setTimeout(() => {
      // Already writing somewhere in it: the keyboard stays there.
      const at = document.activeElement;
      if (at && box.current?.contains(at) && at.matches("input, textarea, [contenteditable='true']")) return;
      if (autoFocus === "title") titleRef.current?.focus();
      else if (autoFocus === "list") addField.current?.focus();
      else {
        // At once, not with the editor's own focus command: that one waits a
        // frame, and would take the keyboard from a title begun meanwhile.
        const ed = body.current?.editor;
        if (!ed) return;
        ed.commands.setTextSelection(ed.state.doc.content.size);
        ed.view.focus();
      }
    }, 30);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // -------------------------------------------------------- pictures, recordings
  const atts = useNoteAttachments(note);
  const images = atts.filter((a) => a.kind === "image");
  const recordings = atts.filter((a) => a.kind === "audio");
  const putFiles = (files: File[], extra?: { duration_ms?: number; peaks?: number[] }) => {
    flush();
    const n = addFiles(id, files, extra);
    if (n < files.length) toast.error(n ? "Only pictures and recordings can go in a note. The rest were left out." : "Only pictures and recordings can go in a note.");
  };
  const putPhotos = (items: PhotoItem[]) => {
    flush();
    for (const p of items)
      notesActions.attach(id, { id: uuid(), kind: "image", file_id: p.id, filename: p.filename, width: p.width, height: p.height, urls: { original: null, thumb: p.thumb, preview: p.thumb, play: null } });
  };
  const removeAttachment = (a: NoteAttachment) => {
    if (a.local) return cancelUpload(a.id);
    notesActions.detach(id, a.id, a.kind);
    toast.info(a.kind === "image" ? "Picture removed" : "Recording removed", {
      action: a.file_id ? { label: "Undo", onClick: () => notesActions.attach(id, { ...a, id: uuid(), local: undefined }) } : undefined,
    });
  };
  const addWords = (text: string) => {
    flush();
    const s = useNotes.getState();
    const cur = s.drafts[id] ?? s.notes[id] ?? note;
    const lines = text.replace(/^\[\d+:\d{2}:\d{2}\] /gm, "");
    if (cur.kind === "list") for (const l of lines.split(/\n+/).map((x) => x.trim()).filter(Boolean)) notesActions.addItem(id, { text: l.slice(0, 1000) }, null);
    else notesActions.patch(id, { body_doc: { type: "doc", content: [...(cur.body_doc?.content ?? []), ...(textDoc(lines)?.content ?? [])] } });
    toast.success("Added to the note");
  };

  // A voice note without a name: a title is offered, once.
  const [offerGone, setOfferGone] = useState(() => localStorageHas(`notes-title-offer:${id}`));
  const offerTitle = editable && hasModel && !offerGone && !w.title.value.trim() && recordings.some((a) => a.transcript_state === "done" && !!a.transcript);
  const noOffer = () => {
    setOfferGone(true);
    try {
      localStorage.setItem(`notes-title-offer:${id}`, "1");
    } catch {
      // private mode: it comes back next time
    }
  };

  // -------------------------------------------------------- the menus
  const pick = (t: Tool) => {
    flush();
    if (t === "title") noOffer();
    setTool(t);
  };
  const go = async (work: Promise<string | null>, to: (got: string) => string) => {
    const got = await work;
    if (got) navigate(to(got), got.startsWith("/") ? undefined : { replace: true, state: { from: "/notes" } });
  };
  const ticks = !isList && note.items.length > 0;
  const menus: Record<MenuOf, MenuItem[]> = {
    main: [
      !note.shopping && { label: note.pinned ? "Don't keep at hand" : "Keep at hand", icon: note.pinned ? PinOff : Pin, onSelect: () => noteOps.pin([id], !note.pinned) },
      { label: "Labels", icon: Tag, onSelect: () => setPop("labels") },
      !isDraft && { label: "Send to…", icon: Send, onSelect: () => pick("send") },
      !isDraft && { label: "Make tasks…", icon: ListTodo, onSelect: () => pick("tasks") },
      isList && { label: "Change the list…", icon: SlidersHorizontal, onSelect: () => setMenu("list") },
      !isList && { label: "Turn into a list", icon: CheckSquare, onSelect: () => (flush(), notesActions.patch(id, { kind: "list" })) },
      hasModel && !isDraft && { label: "Ask about this note", icon: PanelRight, onSelect: () => (flush(), ask()) },
      hasModel && { label: "With AI…", icon: Sparkles, onSelect: () => setMenu("ai") },
      !isDraft && { label: "Make a copy…", icon: Copy, onSelect: () => setMenu("copy") },
      !isDraft && { label: "Earlier versions", icon: History, onSelect: () => pick("versions") },
      { type: "divider" },
      !isDraft && {
        label: note.archived ? "Unarchive" : "Archive",
        icon: note.archived ? ArchiveRestore : Archive,
        onSelect: () => {
          noteOps.archive([id], !note.archived);
          leave();
        },
      },
      {
        label: isDraft ? "Throw it away" : note.is_owner ? "Delete" : "Remove from my notes",
        icon: Trash2,
        danger: true,
        onSelect: () => {
          flush();
          if (isDraft) notesActions.trash(id);
          else noteOps.trash([id]);
          onClose();
        },
      },
    ],
    list: [
      note.items.some((i) => i.checked) && { label: "Untick all", icon: Square, onSelect: () => notesActions.itemsBulk(id, "untick_all") },
      note.items.length > 1 && !note.list_opts.aisles && { label: "Sort A–Z", icon: ArrowDownAZ, onSelect: () => (flush(), notesActions.itemsBulk(id, "sort")) },
      { label: "Keep sorted by aisle", icon: Store, checked: !!note.list_opts.aisles, onSelect: () => (flush(), notesActions.patch(id, { list_opts: { ...note.list_opts, aisles: !note.list_opts.aisles } })) },
      { label: "This is my shopping list", icon: ShoppingBasket, checked: !!note.shopping, onSelect: () => beShopping(note) },
      { type: "divider" },
      { label: "Turn into text", icon: Type, onSelect: () => (flush(), setEditing(false), notesActions.patch(id, { kind: "text" })) },
    ],
    ai: [
      !isList && !ticks && { label: "Tidy up the words", icon: Sparkles, onSelect: () => pick("tidy") },
      !isList && { label: "Pick out a list", icon: WandSparkles, onSelect: () => pick("to_list") },
      { label: "Suggest a title", icon: Heading, onSelect: () => pick("title") },
    ],
    copy: [
      { label: "In Notes", icon: StickyNote, onSelect: () => (flush(), void go(makeCopy(note), (x) => `/notes/n/${x}`)) },
      note.is_owner && !note.document && { label: "As a document", icon: FileText, onSelect: () => (flush(), void go(openAsDocument(note), (x) => x)) },
      note.is_owner && !phone && { label: "In a workspace…", icon: LayoutDashboard, onSelect: () => pick("workspace") },
    ],
  };

  const labelsAround = Object.values(everyNote).flatMap((n) => n.labels);
  const toggleLabel = (l: NoteLabel, on: boolean) => noteOps.label([id], l, on);

  // -------------------------------------------------------- who, where, when
  const people = note.is_owner ? note.member_ids : [note.owner_id, ...note.member_ids.filter((u) => u !== me)];
  const nameOf = (u: string) => users[u]?.username ?? "someone";
  const shareWords = !people.length ? "Share" : note.is_owner ? `Shared with ${people.map(nameOf).join(", ")}` : `${nameOf(note.owner_id)}'s note`;
  const offline = pending && (sync === "offline" || sync === "retrying" || sync === "signed_out");
  const stay = staysWords(note);
  const up = onBoard(note);

  const setEdit = (on: boolean, line: string | null = null) => {
    flush();
    setEditOn(line);
    setEditing(on);
  };

  const someone = here.length > 0 && (
    <p role="status" className="note-here">
      <span aria-hidden />
      <b className="truncate">{here.length === 1 ? here[0].username : `${here.length} others`}</b> {here.length === 1 ? "is" : "are"} here
    </p>
  );

  return createPortal(
    <div className={cn("fixed inset-0", asking ? "z-[29]" : "z-50")} data-beside={asking || undefined}>
      <button type="button" aria-label="Close note" tabIndex={-1} ref={shade} onClick={leave} className="note-shade" />
      <div ref={box} role="dialog" aria-modal={!asking} aria-label={displayTitle(note)} tabIndex={-1} data-color={note.color} className="note-c note-sheet">
        <div ref={inner} className="note-sheet-in-box" style={covered ? { paddingBottom: covered } : undefined}>
          <div className="note-sheet-top">
            <IconButton label={phone ? "Back to notes" : "Close"} icon={phone ? ArrowLeft : X} tooltip={false} onClick={leave} className="h-11 w-11 rounded-full" />
            <div className="min-w-0 flex-1">{!phone && someone}</div>
            {editable && shop && left > 0 && !editing && !isDraft && (
              <button type="button" className="note-pill" onClick={() => (flush(), onShop())}>
                <ShoppingBasket className="h-[18px] w-[18px]" aria-hidden />
                Start shopping
              </button>
            )}
            {editable && (
              <button type="button" aria-label={shareWords} title={shareWords} onClick={() => pick("share")} className="ui-ib h-11 min-w-11 w-auto rounded-full px-1">
                {people.length ? (
                  <span className="flex -space-x-2">
                    {people.slice(0, 3).map((u) => (
                      <UserAvatar key={u} name={nameOf(u)} userId={u} avatarUrl={users[u]?.avatar_url} color={users[u]?.color} size={28} className="ring-2 ring-[var(--note-bg)]" />
                    ))}
                  </span>
                ) : (
                  <UserPlus className="h-5 w-5" aria-hidden />
                )}
              </button>
            )}
            {editable && isList && note.items.length > 0 && (
              <IconButton label={editing ? "Done changing the list" : "Edit the list"} icon={editing ? Check : Pencil} active={editing} onClick={() => setEdit(!editing)} className="h-11 w-11 rounded-full" />
            )}
            {editable && (
              <button ref={moreBtn} type="button" aria-label="More" title="More" aria-haspopup="menu" aria-expanded={menu !== null} onClick={() => setMenu(menu ? null : "main")} className="ui-ib h-11 w-11 rounded-full">
                <MoreHorizontal className="h-5 w-5" aria-hidden />
              </button>
            )}
          </div>

          {phone && someone && <div className="-mt-1 pb-1 pl-[18px]">{someone}</div>}
          {offline && (
            <p role="status" className="note-strip">
              <CloudOff className="h-4 w-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1">
                {sync === "retrying" ? "Couldn't save, trying again. Your changes are kept on this device." : sync === "signed_out" ? "Sign in again to save. Your changes are kept on this device." : "No connection. Your changes are kept and saved later."}
              </span>
            </p>
          )}
          {trashed && (
            <div className="note-strip">
              <span className="flex-1">This note is in the Trash.</span>
              <button type="button" className="note-text-btn" onClick={() => noteOps.restore([id])}>
                Restore
              </button>
              <button
                type="button"
                className="note-text-btn text-[var(--danger-ink)]"
                onClick={async () => {
                  if (await noteOps.forever([id])) onClose();
                }}
              >
                Delete forever
              </button>
            </div>
          )}

          {/* Pressing the empty page under the words carries on writing. */}
          {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events */}
          <div className="note-page promptly-scroll" onClick={(e) => e.target === e.currentTarget && editable && !isList && body.current?.continueBelow()}>
            {images.length > 0 && (
              <div className="mb-4 overflow-hidden rounded-2xl">
                <NoteImages images={images} editable={editable} onRemove={removeAttachment} onRetryUpload={(a) => retryUpload(a.id)} />
              </div>
            )}
            <textarea
              ref={titleRef}
              rows={1}
              value={w.title.value}
              readOnly={!editable}
              maxLength={300}
              placeholder="Title"
              aria-label="Title"
              onFocus={w.title.focus}
              onBlur={w.title.blur}
              onChange={(e) => w.title.set(e.target.value.replace(/\n/g, " "))}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                if (isList) addField.current?.focus();
                else body.current?.continueBelow();
              }}
              className="note-sheet-title"
            />
            {offerTitle && (
              <div className="flex flex-wrap items-center gap-1 pt-1">
                <button type="button" onClick={() => pick("title")} className="note-tag">
                  <Sparkles className="h-4 w-4" aria-hidden />
                  Suggest a title
                </button>
                <button type="button" onClick={noOffer} className="note-text-btn">
                  No thanks
                </button>
              </div>
            )}

            {recordings.length > 0 && (
              <div className="flex flex-col gap-2 pt-3">
                {recordings.map((a) => (
                  <AudioPlayer key={a.id} att={a} editable={editable} transcriptionOn={note.transcription ?? true} onRemove={() => removeAttachment(a)} onAddToNote={addWords} onRetryTranscript={() => notesActions.transcribe(id, a.id)} onRetryUpload={() => retryUpload(a.id)} />
                ))}
              </div>
            )}

            <div className="pt-2.5" data-note-editor={id}>
              {!isList ? (
                <BodyEditor
                  ref={body}
                  value={w.body}
                  editable={editable}
                  placeholder={isDraft ? "Start writing" : "Note"}
                  theirName={note.edited_by && note.edited_by !== me ? users[note.edited_by]?.username : undefined}
                  noteId={id}
                  onEditor={setEditor}
                  onChange={w.setBody}
                />
              ) : editing && editable ? (
                <ListEditor note={note} focusOn={editOn} />
              ) : (
                <ListView note={note} disabled={!editable} point={point} onEdit={(line) => setEdit(true, line)} />
              )}
            </div>

            {(note.reminder || note.labels.length > 0) && (
              <div className="flex flex-wrap items-center gap-2 pt-4">
                {note.reminder && <ReminderChip reminder={note.reminder} className="h-9 px-3 text-sm" onOpen={editable ? () => setPop("remind") : undefined} onRemove={editable ? () => notesActions.remind(id, null) : undefined} />}
                {note.labels.map((l) => (
                  <button key={l.id || l.name} type="button" disabled={!editable} aria-label={`Label ${l.name}. Change the labels`} onClick={() => setPop("labels")} className="note-tag">
                    <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: tagColor(l) }} />
                    {l.name}
                  </button>
                ))}
              </div>
            )}
            {note.document && (
              <div className="note-found mt-3">
                <FileText className="h-5 w-5" aria-hidden />
                <span className="min-w-0 flex-1 truncate text-[15px]">
                  It goes on as a document: <span className="font-medium">{note.document.title}</span>
                </span>
                <Link to={note.document.href} className="note-text-btn inline-flex items-center">
                  Open
                </Link>
              </div>
            )}
            {editable && !isDraft && !editing && <Found note={note} />}
            {!isDraft && (
              <p className="pt-6 text-[13px] note-muted">
                Changed {momentOf(note.updated_at).replace(/^(Today|Yesterday)/, (x) => x.toLowerCase())}
                {note.edited_by && note.edited_by !== me && users[note.edited_by] ? ` by ${users[note.edited_by].username}` : ""}
              </p>
            )}
          </div>

          {editable && isList && <AddLine note={note} field={addField} showOften={!editing} onAdded={(ids) => setPoint({ ids })} />}
          {editable && !isDraft && (
            <div className="note-stay">
              <span className="min-w-0 truncate">{stay}</span>
              {note.archived ? (
                <button type="button" className="note-text-btn" onClick={() => noteOps.archive([id], false)}>
                  Take it out
                </button>
              ) : (
                !note.shopping && (
                  <button
                    type="button"
                    className="note-text-btn"
                    onClick={() => {
                      if (up) {
                        noteOps.away([id]);
                        leave();
                      } else noteOps.board([id]);
                    }}
                  >
                    {up ? <Box className="h-4 w-4" aria-hidden /> : <LayoutGrid className="h-4 w-4" aria-hidden />}
                    {up ? "Put away" : "Put on the board"}
                  </button>
                )
              )}
            </div>
          )}
          {editable && colours && (
            <div role="radiogroup" aria-label="Note colour" className="note-colours">
              {NOTE_COLORS.map((c) => (
                <button key={c} type="button" role="radio" aria-checked={note.color === c} aria-label={COLOR_NAMES[c]} title={COLOR_NAMES[c]} data-color={c} className="note-c" onClick={() => noteOps.color([id], c)} />
              ))}
            </div>
          )}
          {editable && letters && !isList && editor && (
            <div className="px-3 md:px-5">
              <FormatBar editor={editor} />
            </div>
          )}
          {editable && (
            <div className="note-tools">
              {!isList && (
                <IconButton
                  label="Something to tick"
                  icon={ListChecks}
                  className="h-11 w-11 rounded-full"
                  onMouseDown={(e) => e.preventDefault() /* the cursor stays on its line */}
                  onClick={() => editor?.isFocused ? editor.chain().focus().toggleNode("tick", "paragraph").run() : (body.current?.continueBelow(), editor?.chain().focus().setNode("tick").run())}
                />
              )}
              <AddImageButton onFiles={(f) => putFiles(f)} onPhotos={putPhotos} className="ui-ib h-11 w-11 rounded-full" iconClassName="h-5 w-5" label="Add a picture" />
              <IconButton label="Record a voice note" icon={Mic} className="h-11 w-11 rounded-full" onClick={() => pick("record")} />
              <button ref={bellBtn} type="button" aria-label={note.reminder ? "Change the reminder" : "Remind me"} title="Remind me" aria-expanded={pop === "remind"} onClick={() => setPop(pop === "remind" ? null : "remind")} className="ui-ib h-11 w-11 rounded-full">
                <BellPlus className="h-5 w-5" aria-hidden />
              </button>
              {!isList && <IconButton label="Letters: bold, headings, links" icon={Type} active={letters} aria-expanded={letters} className="h-11 w-11 rounded-full" onMouseDown={(e) => e.preventDefault()} onClick={() => (setLetters(!letters), setColours(false))} />}
              <button type="button" aria-label="Colour" title="Colour" aria-expanded={colours} onClick={() => (setColours(!colours), setLetters(false))} className="ui-ib h-11 w-11 rounded-full" data-on={colours || undefined}>
                <span aria-hidden className="note-inkpot" />
              </button>
            </div>
          )}
        </div>
      </div>

      <Menu open={menu !== null} onClose={() => setMenu(null)} anchor={moreBtn.current} placement="bottom-end" items={menus[menu ?? "main"]} label="More" />
      {pop === "remind" && <ReminderPicker note={note} anchor={bellBtn.current} onClose={() => setPop(null)} />}
      {pop === "labels" && (
        <Pop anchor={moreBtn.current} label="Labels" onClose={() => setPop(null)} width={280}>
          <LabelChooser value={note.labels} onToggle={toggleLabel} extra={labelsAround} />
        </Pop>
      )}
      {tool === "record" && (
        <Recorder
          onClose={() => setTool(null)}
          onSave={(r) => {
            setTool(null);
            putFiles([r.file], { duration_ms: r.duration_ms, peaks: r.peaks });
          }}
          onFiles={(files) => {
            setTool(null);
            putFiles(files);
          }}
        />
      )}
      {tool === "share" && <ShareDialog note={note} onClose={() => setTool(null)} onLeft={onClose} />}
      {(tool === "tidy" || tool === "to_list" || tool === "title") && <AiSheet note={note} action={tool} onClose={() => setTool(null)} />}
      {tool === "tasks" && <TasksSheet note={note} onClose={() => setTool(null)} />}
      {tool === "versions" && <Versions note={note} onClose={() => setTool(null)} />}
      {tool === "workspace" && <CopyToWorkspace note={note} onClose={() => setTool(null)} />}
      <SendToSheet open={tool === "send"} onClose={() => setTool(null)} target={{ kind: "note", id: note.id, title: displayTitle(note) }} canGrant={false} />
    </div>,
    document.body,
  );
}

function localStorageHas(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

/** Where it stays, and until when. */
function staysWords(n: Note): string {
  if (n.archived) return "In your archive";
  if (n.shopping) return "Stays on the board";
  if (n.pinned) return "Kept at hand";
  if (!onBoard(n)) return n.labels.length ? `Put away in ${n.labels[0].name}` : "Put away";
  const at = leavesAt(n);
  if (!at || at.getTime() < Date.now()) return "On the board for its reminder";
  return `Leaves the board on ${at.toLocaleDateString(undefined, { day: "numeric", month: "long" })}`;
}

/** The one list to buy from: this one, instead of the one before it. */
function beShopping(note: Note) {
  const was = Object.values(useNotes.getState().notes).find((n) => n.shopping && n.id !== note.id);
  const on = !note.shopping;
  notesActions.me(note.id, { shopping: on });
  if (on && !note.list_opts.aisles) notesActions.patch(note.id, { list_opts: { ...note.list_opts, aisles: true } });
  toast.info(on ? "This is your shopping list now. Recipes and chat add to it." : "Not your shopping list any more", {
    action: { label: "Undo", onClick: () => (on && was ? notesActions.me(was.id, { shopping: true }) : notesActions.me(note.id, { shopping: !on })) },
  });
}

// ------------------------------------------------------------ the movement

const cardOf = (id: string) => document.querySelector<HTMLElement>(`[data-note-card="${id}"]`);
const px = (r: DOMRect, radius: number): Keyframe => ({ left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, borderRadius: `${radius}px`, margin: "0" });
const seen = (r: DOMRect | undefined): r is DOMRect => !!r && r.width > 0 && r.bottom > 0 && r.top < window.innerHeight;

/** The note's words don't reflow while its page grows around them. */
const hold = (inner: HTMLElement | null, r: DOMRect | null) => {
  if (!inner) return;
  inner.style.width = r ? `${r.width}px` : "";
  inner.style.height = r ? `${r.height}px` : "";
};

function grow(id: string, box: HTMLElement | null, inner: HTMLElement | null, shade: HTMLElement | null) {
  if (!box || !inner || typeof box.animate !== "function" || stillPlease()) return;
  const card = cardOf(id);
  const from = card?.getBoundingClientRect();
  const to = box.getBoundingClientRect();
  shade?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: "ease-out" });
  if (!seen(from)) {
    box.animate([{ opacity: 0, transform: "translateY(14px) scale(0.98)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: "cubic-bezier(0.2, 0.85, 0.2, 1)" });
    return;
  }
  card?.setAttribute("data-note-open", "");
  const radius = parseFloat(getComputedStyle(box).borderTopLeftRadius) || 0;
  hold(inner, to);
  box.animate([px(from, 18), px(to, radius)], { duration: 360, easing: "cubic-bezier(0.2, 0.85, 0.2, 1)" }).onfinish = () => hold(inner, null);
  inner.animate([{ opacity: 0 }, { opacity: 0, offset: 0.35 }, { opacity: 1 }], { duration: 360 });
}

function shrink(id: string, box: HTMLElement | null, inner: HTMLElement | null, shade: HTMLElement | null, end: () => void) {
  if (!box || !inner || typeof box.animate !== "function" || stillPlease()) return end();
  let over = false;
  const done = () => {
    if (over) return;
    over = true;
    end();
  };
  window.setTimeout(done, 500);
  const card = cardOf(id);
  const to = card?.getBoundingClientRect();
  shade?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240, easing: "ease-in", fill: "forwards" });
  if (!seen(to)) {
    box.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(0.96)" }], { duration: 180, easing: "ease-in", fill: "forwards" }).onfinish = done;
    return;
  }
  const from = box.getBoundingClientRect();
  const radius = parseFloat(getComputedStyle(box).borderTopLeftRadius) || 0;
  hold(inner, from);
  inner.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: "forwards" });
  window.setTimeout(() => card?.removeAttribute("data-note-open"), 150);
  box.animate([{ ...px(from, radius), opacity: 1 }, { opacity: 1, offset: 0.45 }, { ...px(to, 18), opacity: 0 }], { duration: 320, easing: "cubic-bezier(0.3, 0.7, 0.2, 1)", fill: "forwards" }).onfinish = done;
}
