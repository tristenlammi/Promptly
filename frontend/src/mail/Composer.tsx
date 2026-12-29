import Link from "@tiptap/extension-link";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Bold, CalendarClock, FolderOpen, HardDriveUpload, Italic, Link as LinkIcon, List, ListOrdered, Loader2, Minus, Paperclip, PictureInPicture2, Send, Sparkles, Trash2, Type, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { filesApi } from "@/api/files";
import { MyFilesPicker } from "@/components/admin/MyFilesPicker";
import { useInFrame } from "@/components/frame/dockState";
import { IconButton } from "@/components/shared/IconButton";
import { MenuButton } from "@/components/shared/Menu";
import { useKeyboardInset } from "@/hooks/useKeyboardInset";
import { useAuthStore } from "@/store/authStore";
import { useSelectedModel } from "@/store/modelStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { uuid } from "@/utils/uuid";

import { FromAliasRow } from "./Aliases";
import { mailApi, type DraftFile, type MailAccount, type ServerDraft } from "./api";
import { DraftKeeper, type KeptState, type Words } from "./keeper";
import { whenWords } from "./later";
import { sizeWords } from "./listFiles";
import { PeopleInput } from "./PeopleInput";
import { SendLaterSheet } from "./Sheets";
import { addresses, asParagraphs, type Start } from "./starting";

const MAX_FILES_BYTES = 25 * 1024 * 1024;
const LOOK_EVERY_MS = 15_000;

/** In the email, a window along the bottom, a line you can come back to, or the whole phone. */
export type Shape = "inline" | "window" | "line" | "page";

export interface SentNow {
  id: string;
  undo_seconds: number;
  send_at: string;
  later: boolean;
}

function Formatting({ editor }: { editor: Editor }) {
  const [url, setUrl] = useState<string | null>(null);
  const addLink = () => {
    let href = (url ?? "").trim();
    if (!href) return setUrl(null);
    // "example.com" and "sam@example.com" are what people actually type.
    if (!/^[a-z][a-z0-9+.-]*:/i.test(href)) href = /^[^\s@/]+@[^\s@/]+$/.test(href) ? `mailto:${href}` : `https://${href}`;
    if (!/^(https?:|mailto:)/i.test(href)) { toast.error("That doesn't look like a web or email address."); return; }
    if (editor.state.selection.empty) editor.chain().focus().insertContent({ type: "text", text: (url ?? "").trim(), marks: [{ type: "link", attrs: { href } }] }).run();
    else editor.chain().focus().setLink({ href }).run();
    setUrl(null);
  };
  const on = (what: string) => editor.isActive(what);
  if (url !== null) {
    return (
      <form className="em-help" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); addLink(); }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setUrl(null); editor.commands.focus(); } }}>
        <input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Paste or type a link" aria-label="Link address" autoComplete="off" inputMode="url" />
        <button type="submit" className="em-pill">Add</button>
      </form>
    );
  }
  return (
    <div className="em-format" role="toolbar" aria-label="How it looks" onMouseDown={(e) => e.preventDefault()}>
      <IconButton label="Bold" icon={Bold} active={on("bold")} onClick={() => editor.chain().focus().toggleBold().run()} />
      <IconButton label="Italic" icon={Italic} active={on("italic")} onClick={() => editor.chain().focus().toggleItalic().run()} />
      <IconButton label="List" icon={List} active={on("bulletList")} onClick={() => editor.chain().focus().toggleBulletList().run()} />
      <IconButton label="Numbered list" icon={ListOrdered} active={on("orderedList")} onClick={() => editor.chain().focus().toggleOrderedList().run()} />
      <IconButton label={on("link") ? "Remove link" : "Link"} icon={LinkIcon} active={on("link")} onClick={() => (on("link") ? editor.chain().focus().unsetLink().run() : setUrl(""))} />
    </div>
  );
}

/** Say what it should say, or have your own words said another way. Always undone with one tap. */
function Help({ start, account, subject, editor, onClose }: { start: Start; account: string; subject: string; editor: Editor; onClose: () => void }) {
  const model = useSelectedModel();
  const [wish, setWish] = useState("");
  const [busy, setBusy] = useState("");
  const [mine, setMine] = useState<string | null>(null);
  const written = editor.getText().trim();
  const run = async (way: "write" | "shorter" | "warmer") => {
    if (!model || busy) return;
    const before = editor.getHTML();
    const which = { provider_id: model.provider_id, model_id: model.model_id, account_id: account, subject };
    setBusy(way);
    try {
      const { text } = await mailApi.draft(way === "write" ? { ...which, thread_key: start.thread_key, instruction: wish } : { ...which, way, words: editor.getText({ blockSeparator: "\n\n" }) });
      if (!text) throw new Error("empty");
      if (editor.isDestroyed) return;
      // Written on meanwhile: those words stay, and are what "put mine back" brings.
      setMine(editor.getText().trim() ? (editor.getHTML() === before ? before : editor.getHTML()) : null);
      editor.commands.setContent(asParagraphs(text), { emitUpdate: true });
      setWish("");
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't do that just now."));
    } finally {
      setBusy("");
    }
  };
  const face = (way: string, words: string) => <>{busy === way && <Loader2 size={15} className="animate-spin" />}{words}</>;
  return (
    <form className="em-help" aria-label="Help me write" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }} onSubmit={(e) => { e.preventDefault(); void run("write"); }}>
      <input autoFocus value={wish} onChange={(e) => setWish(e.target.value)} maxLength={2000} placeholder={start.reply_to ? "What should your answer say?" : "What's it about?"} aria-label="What should it say" />
      <button type="submit" className="em-pill" disabled={!!busy || !model}>{face("write", "Write it")}</button>
      {written && <button type="button" className="em-pill" disabled={!!busy || !model} onClick={() => void run("shorter")}>{face("shorter", "Shorter")}</button>}
      {written && <button type="button" className="em-pill" disabled={!!busy || !model} onClick={() => void run("warmer")}>{face("warmer", "Warmer")}</button>}
      {mine !== null && !busy && <button type="button" className="em-pill" onClick={() => { editor.commands.setContent(mine, { emitUpdate: true }); setMine(null); }}>Put mine back</button>}
    </form>
  );
}

const textOf = (editor: Editor) => editor.getText({ blockSeparator: "\n\n" });

/**
 * One email you're writing. It's kept on the server as you go (``DraftKeeper``), so it's
 * there on your other devices, files and all. It only goes when you press Send.
 */
export function Composer({ start, accounts, shape, onClose, onMinimise, onExpand, onPopOut, onSent, onKept, onReopen }: {
  start: Start;
  accounts: MailAccount[];
  shape: Shape;
  /** Gone from the screen. What was written is in Drafts. */
  onClose: () => void;
  onMinimise: () => void;
  onExpand: () => void;
  /** Out of the email, into a window of its own. */
  onPopOut?: () => void;
  onSent: (sent: SentNow, draftId: string) => void;
  /** The list of drafts has changed. */
  onKept: () => void;
  onReopen: (d: ServerDraft) => void;
}) {
  const inFrame = useInFrame();
  const covered = useKeyboardInset();
  const model = useSelectedModel();
  const who = useAuthStore((s) => s.user?.id ?? "");
  const [account, setAccount] = useState(start.account_id);
  const [to, setTo] = useState(start.to);
  const [cc, setCc] = useState(start.cc ?? "");
  const [bcc, setBcc] = useState(start.bcc ?? "");
  const [showCc, setShowCc] = useState(Boolean(start.cc || start.bcc));
  const [subject, setSubject] = useState(start.subject);
  const [fromAlias, setFromAlias] = useState(start.from_alias ?? "");
  const [fromFiles, setFromFiles] = useState(start.draft?.from_files ?? []);
  const [files, setFiles] = useState<DraftFile[]>(start.draft?.files ?? []);
  const [coming, setComing] = useState<{ id: string; name: string; size: number }[]>([]);
  const [state, setState] = useState<KeptState>(start.draft ? "saved" : "new");
  const [choosing, setChoosing] = useState(false);
  const [picking, setPicking] = useState(false);
  const [sending, setSending] = useState(false);
  const [open, setOpen] = useState<"help" | "look" | null>(null);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const finished = useRef(false);
  const tell = useRef({ onKept, onClose, onReopen });
  tell.current = { onKept, onClose, onReopen };
  const signature = accounts.find((a) => a.id === account)?.signature;
  const answering = Boolean(start.reply_to || start.forward_of);

  const editor = useEditor({
    extensions: [StarterKit.configure({ link: false }), Link.configure({ openOnClick: false, protocols: ["https", "http", "mailto"] }), Placeholder.configure({ placeholder: start.reply_to ? "Your answer" : "Your message" })],
    content: start.html ?? "",
    autofocus: start.to ? "end" : false,
    editorProps: { attributes: { class: "promptly-prose em-wtext", role: "textbox", "aria-multiline": "true", "aria-label": "Message" } },
  });

  // ---- kept as you write

  const words = useCallback((): Words => ({ account_id: account, to, cc, bcc, subject, html: editor && !editor.isEmpty ? editor.getHTML() : "", text: editor ? textOf(editor) : "", from_alias: fromAlias, from_files: fromFiles }), [account, to, cc, bcc, subject, editor, fromAlias, fromFiles]);
  const wordsNow = useRef(words);
  wordsNow.current = words;
  const settling = useRef(false);
  const [keeper] = useState(() => new DraftKeeper({
    id: start.draft?.id ?? uuid(), version: start.draft?.version ?? 0, words: words(), files: start.draft?.files ?? [],
    answers: { reply_to: start.reply_to, forward_of: start.forward_of, thread_key: start.thread_key }, who,
    onState: (s) => { setState(s); if (s === "saved") tell.current.onKept(); },
    onFiles: (f) => setFiles([...f]),
    onNewer: (d) => take.current(d),
    onSplit: (other) => {
      toast.info(other ? `You wrote in this on ${other.device || "another device"} too. That one is in Drafts.` : "This one was sent or thrown away on another device. What you have here is a draft of its own now.");
      tell.current.onKept();
    },
    onGone: () => {
      finished.current = true;
      toast.info("This draft was sent or thrown away on another device.");
      tell.current.onKept();
      tell.current.onClose();
    },
  }));
  /** What another device wrote comes in here. */
  const take = useRef<(d: ServerDraft) => void>(() => undefined);
  take.current = (d) => {
    settling.current = true;
    setAccount(d.account_id); setTo(d.to); setCc(d.cc); setBcc(d.bcc); setSubject(d.subject); setFromAlias(d.from_alias); setFromFiles(d.from_files);
    if (d.cc || d.bcc) setShowCc(true);
    editor?.commands.setContent(d.html, { emitUpdate: false });
  };
  const touch = useCallback(() => {
    if (finished.current) return;
    if (settling.current) { settling.current = false; keeper.settled(wordsNow.current()); return; }
    keeper.changed(wordsNow.current());
  }, [keeper]);
  // What the editor makes of the words it began with isn't something you wrote.
  const began = useRef(false);
  useEffect(() => {
    if (!editor) return;
    if (!began.current) { began.current = true; keeper.settled(wordsNow.current()); }
    editor.on("update", touch);
    return () => { editor.off("update", touch); };
  }, [editor, keeper, touch]);
  useEffect(() => { if (began.current) touch(); }, [account, to, cc, bcc, subject, fromAlias, fromFiles, touch]);

  useEffect(() => {
    const look = () => { if (document.visibilityState === "visible") void keeper.look(); else void keeper.save().catch(() => undefined); };
    const leaving = () => keeper.leaving();
    const t = window.setInterval(look, LOOK_EVERY_MS);
    document.addEventListener("visibilitychange", look);
    window.addEventListener("focus", look);
    window.addEventListener("pagehide", leaving);
    return () => {
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("focus", look);
      window.removeEventListener("pagehide", leaving);
    };
  }, [keeper]);
  // Off the screen in any way: the last words are kept first.
  const shutting = useRef(0);
  useEffect(() => {
    window.clearTimeout(shutting.current);
    return () => {
      if (finished.current) return;
      shutting.current = window.setTimeout(() => void keeper.close().then(() => tell.current.onKept()), 0);
    };
  }, [keeper]);

  // ---- where it is

  useEffect(() => {
    if (shape === "inline") box.current?.scrollIntoView({ block: "nearest" });
  }, [shape]);
  // Back from the line: carry on where the cursor was.
  const wasLine = useRef(shape === "line");
  useEffect(() => {
    if (wasLine.current && shape !== "line") editor?.commands.focus();
    wasLine.current = shape === "line";
  }, [shape, editor]);

  // ---- files

  const addFiles = (picked: FileList | File[] | null) => {
    const list = [...(picked ?? [])];
    if (list.length === 0) return;
    const size = [...files, ...coming, ...list].reduce((n, f) => n + f.size, 0);
    if (size > MAX_FILES_BYTES) { toast.error("Files can be up to 25 MB in all. Most mail servers refuse more."); return; }
    keeper.changed(words());
    for (const f of list) {
      const one = { id: uuid(), name: f.name || "Pasted file", size: f.size };
      setComing((v) => [...v, one]);
      keeper.addFile(f).then(onKept).catch((e) => toast.error(apiErrorMessage(e, `Couldn't add ${one.name}.`))).finally(() => setComing((v) => v.filter((x) => x !== one)));
    }
  };
  const addFromFiles = async (ids: string[]) => {
    setChoosing(false);
    const found = await Promise.all(ids.map((id) => filesApi.getFile(id).then((f) => ({ id, name: f.filename })))).catch(() => null);
    if (found) setFromFiles((v) => [...v, ...found.filter((f) => !v.some((x) => x.id === f.id))]);
    else toast.error("Couldn't get those files.");
  };

  // ---- sent, put away, thrown away

  const send = async (when?: Date) => {
    if (sending || !editor) return;
    if (coming.length) { toast.info("One moment: a file is still on its way."); return; }
    const people = [to, cc, bcc].map(addresses);
    if (!people.some((p) => p.length)) { toast.error("Add someone to send this to."); return; }
    const wrong = people.flat().find((a) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a));
    if (wrong) { toast.error(`"${wrong}" isn't a whole email address.`); return; }
    setSending(true);
    try {
      keeper.changed(words());
      // It has to be a draft first: that is what Undo, a refusal and "stop it" bring back.
      await keeper.save(true);
      const now = words();
      const sent = await mailApi.send({
        account_id: now.account_id, to: people[0], cc: people[1], bcc: people[2], subject: now.subject, text: now.text, html: now.html,
        reply_to_message: start.reply_to, forward_of: start.forward_of, file_ids: now.from_files.map((f) => f.id), from_alias: now.from_alias || undefined,
        draft_id: keeper.id, draft_files: keeper.files.map((f) => f.id), send_at: when?.toISOString(),
      });
      finished.current = true;
      keeper.done();
      onSent(sent, keeper.id);
      onClose();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't send that. It's still here, so try again in a moment."));
      setSending(false);
    }
  };

  const blank = () => !keeper.exists && !keeper.dirty && files.length + coming.length === 0;
  const putAway = () => {
    const nothing = blank();
    onClose();
    if (!nothing) toast.info("It's in Drafts.", { duration: 2500 });
  };
  const throwAway = async () => {
    const nothing = blank();
    finished.current = true;
    onClose();
    if (nothing) { keeper.done(); return; }
    // Kept first, so Undo has it all.
    const kept = await keeper.save(true).then(() => true, () => keeper.exists);
    keeper.done();
    if (!kept) { onKept(); return; }
    try {
      await mailApi.throwAwayDraft(keeper.id);
      const id = keeper.id;
      toast.success("Thrown away", { action: { label: "Undo", onClick: () => void mailApi.restoreDraft(id).then((d) => { tell.current.onKept(); tell.current.onReopen(d); }).catch((e) => toast.error(apiErrorMessage(e, "Couldn't bring that back."))) } });
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't throw that away. It's in Drafts."));
    }
    onKept();
  };
  const escape = () => {
    if (open) setOpen(null);
    else if (blank()) { finished.current = true; keeper.done(); onClose(); }
    else if (shape === "inline") (document.activeElement as HTMLElement | null)?.blur();
    else if (shape === "page") putAway();
    else { void keeper.save().catch(() => undefined); onMinimise(); }
  };

  const names = { ...start.names, ...(start.name && start.to && { [addresses(start.to)[0].toLowerCase()]: start.name }) };
  const title = start.reply_to ? `Reply to ${start.name || addresses(to)[0] || "…"}` : start.forward_of ? "Forward" : "New email";
  const line = subject.trim() || title;
  if (shape === "line") {
    return (
      <div className="em-w" data-shape="line" role="group" aria-label={line} data-mail-composer>
        <button type="button" onClick={onExpand} title="Go on writing" className="h-12 min-w-0 flex-1 truncate pl-4 text-left text-[15px] font-medium">{line}</button>
        <IconButton label={`Close ${line}, it stays in Drafts`} icon={X} onClick={putAway} />
      </div>
    );
  }
  const status = coming.length ? "Adding a file…" : state === "waiting" ? "No connection. Kept on this device." : state === "saved" ? "In Drafts" : "";
  const bin = <IconButton label="Throw away" icon={Trash2} onClick={() => void throwAway()} />;
  return (
    <div
      ref={box}
      role="group"
      aria-label={title}
      data-mail-composer
      data-shape={shape}
      className="em-w"
      style={shape === "page" && !inFrame && covered ? { bottom: covered } : undefined}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); }
        else if (e.key === "Escape" && !choosing && !picking && !e.defaultPrevented) { e.stopPropagation(); escape(); }
      }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(false);
        addFiles(e.dataTransfer.files);
      }}
      onPaste={(e) => {
        // A copied picture or file. Copied words keep going to the message.
        const got = [...e.clipboardData.files];
        const text = e.clipboardData.types.includes("text/plain") || e.clipboardData.types.includes("text/html");
        if (got.length === 0 || text) return;
        e.preventDefault();
        addFiles(got);
      }}
    >
      {over && <div aria-hidden className="em-drop">Let go to add it</div>}
      {shape !== "inline" && (
        <div className="em-whead">
          <h2>{title}</h2>
          {bin}
          {shape === "window" && <IconButton label="Make it small" shortcut="Esc" icon={Minus} onClick={() => { void keeper.save().catch(() => undefined); onMinimise(); }} />}
          <IconButton label="Close, it stays in Drafts" icon={X} onClick={putAway} />
        </div>
      )}
      <div className="em-wbody promptly-scroll">
        {start.from_alias && <FromAliasRow alias={start.from_alias} accountEmail={accounts.find((a) => a.id === account)?.email ?? ""} value={fromAlias} onChange={setFromAlias} />}
        {start.from_alias && fromAlias && start.from_alias_note && <p className="em-wsmall pt-2">{start.from_alias_note}</p>}
        {/* A reply or forward goes from the mailbox the email is in, so it stays in that conversation. */}
        {accounts.length > 1 && !start.from_alias && !answering && (
          <label className="em-wrow"><span>From</span><select value={account} aria-label="From" onChange={(e) => setAccount(e.target.value)}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.email}</option>)}</select></label>
        )}
        <PeopleInput label="To" value={to} onChange={setTo} names={names} autoFocus={!start.to} after={(
          <>
            {!showCc && <button type="button" onClick={() => setShowCc(true)}>Cc, Bcc</button>}
            {shape === "inline" && onPopOut && <IconButton label="Open in its own window" icon={PictureInPicture2} onClick={onPopOut} />}
          </>
        )} />
        {showCc && <PeopleInput label="Cc" value={cc} names={names} onChange={setCc} />}
        {showCc && <PeopleInput label="Bcc" value={bcc} names={names} onChange={setBcc} />}
        {shape !== "inline" && !start.reply_to && <div className="em-wrow"><span>Subject</span><input value={subject} onChange={(e) => setSubject(e.target.value)} aria-label="Subject" maxLength={2000} /></div>}
        <EditorContent editor={editor} />
        {signature && <p className="em-wsmall whitespace-pre-wrap">{signature}</p>}
        {start.quoting && <p className="em-wsmall">{start.quoting}</p>}
        {files.length + fromFiles.length + coming.length > 0 && (
          <div className="em-wfiles" role="list" aria-label="Files">
            {fromFiles.map((f) => <span key={f.id} role="listitem" className="em-wfile"><FolderOpen size={16} aria-hidden /><span>{f.name}</span><IconButton label={`Take ${f.name} off`} icon={X} onClick={() => setFromFiles((v) => v.filter((x) => x.id !== f.id))} /></span>)}
            {files.map((f) => <span key={f.id} role="listitem" className="em-wfile"><Paperclip size={16} aria-hidden /><span>{f.name}</span><small>{sizeWords(f.size)}</small><IconButton label={`Take ${f.name} off`} icon={X} onClick={() => void keeper.dropFile(f.id).catch((e) => toast.error(apiErrorMessage(e, "Couldn't take that off.")))} /></span>)}
            {coming.map((f) => <span key={f.id} role="listitem" className="em-wfile pr-3.5"><Loader2 size={16} className="animate-spin" aria-hidden /><span>{f.name}</span></span>)}
          </div>
        )}
      </div>
      {open === "help" && editor && <Help start={start} account={account} subject={subject} editor={editor} onClose={() => { setOpen(null); editor.commands.focus(); }} />}
      {open === "look" && editor && <Formatting editor={editor} />}
      <div className="em-wbar">
        <input ref={picker} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
        <MenuButton label="Add a file" placement="top-start" items={[
          { label: "From this device", icon: HardDriveUpload, onSelect: () => picker.current?.click() },
          { label: "From Files", icon: FolderOpen, onSelect: () => setChoosing(true) },
        ]}><Paperclip className="h-5 w-5" aria-hidden /><span className="sr-only">Add a file</span></MenuButton>
        {model && <IconButton label="Help me write" icon={Sparkles} active={open === "help"} aria-expanded={open === "help"} onClick={() => setOpen((v) => (v === "help" ? null : "help"))} />}
        <IconButton label="How it looks" icon={Type} active={open === "look"} aria-expanded={open === "look"} onClick={() => setOpen((v) => (v === "look" ? null : "look"))} />
        <IconButton label="Send it later" icon={CalendarClock} onClick={() => setPicking(true)} />
        {shape === "inline" && bin}
        <small className="em-wstate" role="status">{status}</small>
        <button type="button" className="em-send" disabled={sending} aria-busy={sending || undefined} title="Send (Ctrl+Enter)" onClick={() => void send()}>{sending ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} aria-hidden />}Send</button>
      </div>
      {picking && <SendLaterSheet onClose={() => setPicking(false)} onPick={(when) => { setPicking(false); void send(when); }} />}
      <MyFilesPicker open={choosing} onClose={() => setChoosing(false)} onConfirm={(ids) => void addFromFiles(ids)} title="From Files" description="They go with this email when you send it." verb="Add" excludeIds={new Set(fromFiles.map((f) => f.id))} />
    </div>
  );
}

/** "Sending…" with a way back, or when it goes. */
export const sentWords = (sent: SentNow): string => (sent.later ? `Goes ${whenWords(new Date(sent.send_at))}` : "Sending…");
