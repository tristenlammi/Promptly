import { useQuery } from "@tanstack/react-query";
import { CornerDownLeft, Eye, EyeOff, FileText, FolderOpen, History, MessagesSquare, MoreHorizontal, Paperclip, Plus, SquarePen, TextQuote, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type CSSProperties, type DragEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { askApi } from "@/api/ask";
import { filesApi } from "@/api/files";
import { AttachmentPickerModal, type AttachedFile } from "@/components/chat/AttachmentPickerModal";
import { AnswerActs } from "@/components/chat/answerActs";
import { ChatWindow } from "@/components/chat/ChatWindow";
import { WorkspaceProposalsPanel } from "@/components/chat/WorkspaceProposalsPanel";
import { Button } from "@/components/shared/Button";
import { Composer } from "@/components/shared/Composer";
import { IconButton } from "@/components/shared/IconButton";
import { Menu } from "@/components/shared/Menu";
import { anyLayer } from "@/components/shared/overlayStack";
import { SkeletonRows } from "@/components/shared/Skeleton";
import { usePresence } from "@/components/shared/usePresence";
import { useAvailableModels } from "@/hooks/useProviders";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useKeyboardInset } from "@/hooks/useKeyboardInset";
import { useAllApps } from "@/items/navApps";
import { useOpenEditor, type EditorAiHooks } from "@/lib/editorAiBridge";
import { useAuthStore } from "@/store/authStore";
import { ChatStoreContext } from "@/store/chatStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { usePageActs } from "./acts";
import type { AskPage } from "./context";
import { useAskEngine } from "./engine";
import { keyOf, pageNow, refOf, useShownPages } from "./page";
import { askChat, fitWidth, NARROWEST, USUAL, useAsk, WIDEST } from "./state";
import { closedLine, ideasFor, nameOf, toFinish } from "./words";

const MOST_FILES = 10;

/**
 * Ask, beside the page: a sheet of its own on a computer, and one that comes
 * up from the bottom on a phone. One conversation, wherever you go.
 * `AskHost` keeps it mounted, so an answer goes on while it is closed.
 */
export default function AskPanel({ open, floats }: { open: boolean; floats: boolean }) {
  const phone = useIsMobile();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const engine = useAskEngine(open);
  const { mounted, closing } = usePresence(open, 320);
  const setOpen = useAsk((s) => s.setOpen);
  const close = useCallback(() => setOpen(false), [setOpen]);

  // ---- What it is beside
  const pages = useShownPages((s) => s.pages);
  const { all: apps } = useAllApps();
  const { page, reach } = useStays(useMemo(() => pageNow(pathname, pages), [pathname, pages]), pathname);
  const key = keyOf(page);
  const taken = useAsk((s) => s.taken) === key;
  const takeOff = useAsk((s) => s.takeOff);
  const was = useRef(key);
  useEffect(() => {
    // Another page is another question whether it may be seen.
    if (was.current !== key) takeOff(null);
    was.current = key;
  }, [key, takeOff]);

  // ---- The box
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<AttachedFile[]>([]);
  const [coming, setComing] = useState(0);
  const [plus, setPlus] = useState(false);
  const [picking, setPicking] = useState(false);
  const box = useRef<{ focus: () => void }>(null);
  const root = useRef<HTMLElement>(null);
  const plusAt = useRef<HTMLSpanElement>(null);
  const fromDevice = useRef<HTMLInputElement>(null);
  const answering = askChat((s) => s.isStreaming);
  const some = askChat((s) => s.messages.length > 0);
  const id = askChat((s) => s.activeId);

  const add = useCallback(async (chosen: File[]) => {
    const take = chosen.slice(0, MOST_FILES);
    setComing((n) => n + take.length);
    for (const file of take) {
      try {
        const up = await filesApi.upload("mine", file, null, "chat");
        setFiles((rows) => (rows.length >= MOST_FILES ? rows : [...rows, { id: up.id, filename: up.filename, mime_type: up.mime_type, size_bytes: up.size_bytes }]));
      } catch (e) {
        toast.error(apiErrorMessage(e, `${file.name} couldn't be added.`));
      } finally {
        setComing((n) => n - 1);
      }
    }
  }, []);

  const send = useCallback(
    (text: string, more?: { files?: AttachedFile[]; web?: boolean }) => void engine.send({ text, files: more?.files, web: more?.web, ref: refOf(page, taken) }),
    [engine, page, taken],
  );
  const write = useCallback((text: string) => {
    setDraft((d) => (d.trim() ? `${d.trimEnd()} ${text}` : text));
    window.setTimeout(() => box.current?.focus(), 30);
  }, []);

  // What a page or the dock's box handed over.
  const seeds = useAsk((s) => s.seeds);
  const take = useAsk((s) => s.take);
  useEffect(() => {
    if (!open || !seeds.length) return;
    const seed = take();
    if (!seed) return;
    if (seed.send !== false && (seed.text.trim() || seed.files?.length)) send(seed.text, seed);
    else {
      if (seed.files?.length) setFiles((f) => [...f, ...seed.files!].slice(0, MOST_FILES));
      if (seed.text) write(seed.text);
      // On a phone only where it was meant for typing: the keyboard jumps up.
      else if (!phone || seed.send === false) window.setTimeout(() => box.current?.focus(), 30);
    }
  }, [open, seeds, take, send, write, phone]);

  // The keyboard goes back to where it was.
  const before = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const el = document.activeElement as HTMLElement | null;
    if (el && !root.current?.contains(el)) before.current = el;
    return () => {
      if (root.current?.contains(document.activeElement) || document.activeElement === document.body) before.current?.focus?.({ preventScroll: true });
    };
  }, [open]);

  // ---- How big
  const width = useAsk((s) => s.width);
  const { style, grip, resizing } = useSize({ phone, close, width });

  // ---- Beside a document or a sheet
  const editor = useOpenEditor((s) => s.hooks);
  const selected = useSelected(editor, open);
  const pageActs = usePageActs((s) => s.of);
  const putIn = useMemo(() => {
    const insert = editor?.insert;
    if (!insert)
      return pageActs
        ? (answer: string) => {
            const acts = pageActs(answer);
            if (!acts.length) return null;
            return (
              <span className="ask-acts">
                {acts.map((a) => (
                  <button key={a.label} type="button" onClick={a.run}>
                    <a.icon aria-hidden /> {a.label}
                  </button>
                ))}
              </span>
            );
          }
        : null;
    return (answer: string) => (
      <button type="button" className="ask-put" onClick={() => (insert(answer), toast.success("Added at the cursor"))}>
        <CornerDownLeft aria-hidden /> Put it in
      </button>
    );
  }, [editor, pageActs]);

  if (!mounted) return null;

  const submit = () => {
    if (coming) return;
    send(draft, { files });
    setDraft("");
    setFiles([]);
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || anyLayer()) return;
    e.preventDefault();
    close();
  };
  const paste = (e: ClipboardEvent) => {
    if (!e.clipboardData.files.length) return;
    e.preventDefault();
    void add([...e.clipboardData.files]);
  };
  const drop = (e: DragEvent) => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    void add([...e.dataTransfer.files]);
  };

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape, and files dropped anywhere in it
    <aside
      ref={root}
      id="ask"
      aria-label="Ask"
      role={phone ? "dialog" : undefined}
      className="ask"
      data-phone={phone || undefined}
      data-floats={floats || undefined}
      data-closing={closing || undefined}
      data-resizing={resizing || undefined}
      style={style}
      onPointerDownCapture={reach}
      onKeyDown={keys}
      onPaste={paste}
      onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
      onDrop={drop}
    >
      {!phone && <Edge width={width} grip={grip} />}
      <header className="ask-head" {...(phone ? grip : {})}>
        {phone && <span className="ask-grip" aria-hidden />}
        <h2>Ask</h2>
        {some && <IconButton label="Start fresh" icon={SquarePen} onClick={() => (engine.fresh(), !phone && box.current?.focus())} />}
        <More engine={engine} some={some && !!id} onChats={(to) => (navigate(to), close())} />
        <IconButton label="Close" icon={X} shortcut={phone ? undefined : "Ctrl+J"} onClick={close} />
      </header>

      <ChatStoreContext.Provider value={askChat}>
        {some || answering ? (
          <AnswerActs.Provider value={putIn}>
            <ChatWindow onRetry={engine.again} hideRemember={!!page?.closed} />
          </AnswerActs.Provider>
        ) : engine.ready ? (
          <Empty ideas={ideasFor(page)} onPick={(idea) => (toFinish(idea) ? write(idea.replace(/(…|\.\.\.)$/, " ")) : send(idea))} />
        ) : (
          <div className="flex-1 px-4 pt-3">
            <SkeletonRows count={3} label="Loading" />
          </div>
        )}
      </ChatStoreContext.Provider>
      {id && some && <WorkspaceProposalsPanel conversationId={id} workspaceId={null} waitingOnly />}

      <footer className="ask-foot">
        {engine.next && (
          <div className="ask-next">
            <span>Next: {engine.next.text}</span>
            <button type="button" className="ui-reach" aria-label="Don't ask that" onClick={engine.dropNext}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        {page?.closed ? (
          <p className="ask-closed">
            <EyeOff aria-hidden /> {closedLine(page.app)}
          </p>
        ) : (
          page && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Seeing name={nameOf(page, apps)} taken={taken} onToggle={() => takeOff(taken ? null : key)} />
              {selected && !taken && (
                <button type="button" className="ask-see ui-reach" onClick={() => write(`${quoted(selected.text)}\n\n`)}>
                  <TextQuote aria-hidden /> <span>Add {selected.label}</span>
                </button>
              )}
            </div>
          )
        )}
        <Composer
          ref={box}
          label="Ask"
          placeholder={page?.closed ? "Ask something else" : page?.open && !taken ? "Ask about this" : "Ask anything"}
          value={draft}
          onChange={setDraft}
          onSend={submit}
          ready={files.length > 0 && !coming}
          busy={answering && !draft.trim()}
          onStop={() => void engine.stop()}
          top={
            files.length || coming ? (
              <div className="flex flex-wrap gap-1.5">
                {files.map((f) => (
                  <span key={f.id} className="ask-file">
                    <FileText aria-hidden /> <span>{f.filename}</span>
                    <button type="button" className="ui-reach" aria-label={`Leave out ${f.filename}`} onClick={() => setFiles((all) => all.filter((x) => x.id !== f.id))}>
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </span>
                ))}
                {coming > 0 && (
                  <span className="ask-file" role="status">
                    <span className="ui-spin" /> <span>Adding…</span>
                  </span>
                )}
              </div>
            ) : undefined
          }
          before={
            <span ref={plusAt} className="flex">
              <IconButton label="Add a photo or file" icon={Plus} active={plus} aria-haspopup="menu" aria-expanded={plus} onClick={() => setPlus((o) => !o)} />
            </span>
          }
        />
        <Menu
          open={plus}
          onClose={() => setPlus(false)}
          anchor={plusAt.current}
          placement="top-start"
          label="Add"
          items={[
            { label: "Photo or file", icon: Paperclip, onSelect: () => fromDevice.current?.click() },
            { label: "From Files", icon: FolderOpen, onSelect: () => setPicking(true) },
          ]}
        />
        <input
          ref={fromDevice}
          type="file"
          multiple
          hidden
          aria-hidden
          tabIndex={-1}
          onChange={(e) => {
            void add([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        {picking && <AttachmentPickerModal open onClose={() => setPicking(false)} alreadyAttached={files} onAttach={(more) => (setFiles(more.slice(0, MOST_FILES)), setPicking(false))} />}
      </footer>
    </aside>
  );
}

/** An event's little window closes the moment you reach for the panel. What
 *  was in it is what you want to ask about, so it stays, until something else
 *  opens or you go to another page. */
function useStays(shown: AskPage | null, path: string): { page: AskPage | null; reach: () => void } {
  const [kept, setKept] = useState<{ page: AskPage; path: string } | null>(null);
  const last = useRef(shown);
  const reached = useRef(0);
  const key = keyOf(shown);
  useLayoutEffect(() => {
    const before = last.current;
    last.current = shown;
    if (keyOf(before) === key) return;
    const gone = before?.open && !shown?.open && before.app === shown?.app;
    setKept(gone && performance.now() - reached.current < 600 ? { page: before, path } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it is another one
  }, [key]);
  const reach = useCallback(() => {
    reached.current = performance.now();
  }, []);
  return { page: kept && kept.path === path && !shown?.open ? kept.page : shown, reach };
}

/** What is selected in the editor beside it, looked at while it's open. */
function useSelected(editor: EditorAiHooks | null, open: boolean): { label: string; text: string } | null {
  const [selected, setSelected] = useState<{ label: string; text: string } | null>(null);
  useEffect(() => {
    if (!editor || !open) return setSelected(null);
    const look = () => {
      const now = editor.getSelection?.() ?? null;
      setSelected((was) => (was?.text === now?.text && was?.label === now?.label ? was : now));
    };
    look();
    const t = window.setInterval(look, 700);
    return () => window.clearInterval(t);
  }, [editor, open]);
  return selected;
}

/** In the box, where the person sees what they send. */
const quoted = (text: string) => text.trim().slice(0, 6000).split("\n").map((l) => `> ${l}`).join("\n");

/** One small line: what goes along with the question. */
function Seeing({ name, taken, onToggle }: { name: string; taken: boolean; onToggle: () => void }) {
  return taken ? (
    <button type="button" className="ask-see ui-reach" data-off onClick={onToggle}>
      <EyeOff aria-hidden /> <span>Not looking at {name}</span> <b>Look</b>
    </button>
  ) : (
    <button type="button" className="ask-see ui-reach" aria-label={`Looking at ${name}. Take it off`} title="Take it off" onClick={onToggle}>
      <Eye aria-hidden /> <span>Looking at: {name}</span> <X className="h-3.5 w-3.5" aria-hidden />
    </button>
  );
}

function Empty({ ideas, onPick }: { ideas: string[]; onPick: (idea: string) => void }) {
  const models = useAvailableModels();
  const admin = useAuthStore((s) => s.user?.role === "admin");
  const navigate = useNavigate();
  if (models.data && models.data.length === 0)
    return (
      <div className="ask-ideas">
        <p className="ask-none">{admin ? "Ask needs an AI model before it can answer." : "Ask can't answer yet: there is no AI model. Whoever runs your Promptly can add one."}</p>
        {admin && (
          <Button size="sm" onClick={() => navigate("/settings/server/models")}>
            Add a model
          </Button>
        )}
      </div>
    );
  return (
    <div className="ask-ideas">
      {ideas.map((idea, i) => (
        <button key={idea} type="button" className="ask-idea" style={{ animationDelay: `${60 + i * 40}ms` }} onClick={() => onPick(idea)}>
          {idea}
        </button>
      ))}
    </div>
  );
}

/** Open in Chats, and the ones before this one. */
function More({ engine, some, onChats }: { engine: ReturnType<typeof useAskEngine>; some: boolean; onChats: (to: string) => void }) {
  const [open, setOpen] = useState(false);
  const at = useRef<HTMLSpanElement>(null);
  const { data: earlier } = useQuery({ queryKey: ["ask", "earlier"], queryFn: askApi.earlier, enabled: open, staleTime: 0 });
  const chats = async () => {
    const to = await engine.toChats();
    if (to) onChats(to);
  };
  return (
    <span ref={at} className="flex">
      <IconButton label="More" icon={MoreHorizontal} active={open} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} />
      <Menu
        open={open}
        onClose={() => setOpen(false)}
        anchor={at.current}
        placement="bottom-end"
        label="More"
        className="max-w-[300px]"
        items={[
          { label: "Open in Chats", icon: MessagesSquare, disabled: !some, onSelect: () => void chats() },
          { type: "divider" },
          { type: "label", label: "Earlier" },
          ...(earlier ?? []).slice(0, 8).map((e) => ({ id: e.id, label: e.title || "Untitled", icon: History, onSelect: () => engine.carryOn(e.id) })),
          earlier?.length === 0 && { label: "Nothing earlier yet", disabled: true },
          !earlier && { label: "Looking…", disabled: true },
        ]}
      />
    </span>
  );
}

/** The side that is dragged on a computer; arrows do it too. */
function Edge({ width, grip }: { width: number; grip: Grip }) {
  const setWidth = useAsk((s) => s.setWidth);
  const by = (n: number) => setWidth(fitWidth(width + n, window.innerWidth));
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- a separator that can be moved is a control
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="How wide Ask is"
      aria-valuenow={width}
      aria-valuemin={NARROWEST}
      aria-valuemax={WIDEST}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      className="ask-edge"
      onDoubleClick={() => setWidth(USUAL)}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        by(e.key === "ArrowLeft" ? 20 : -20);
      }}
      {...grip}
    />
  );
}

interface Grip {
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void;
}

/** Dragging: the width on a computer, and on a phone up to the full screen,
 *  back to half of it, and down to close. */
function useSize({ phone, close, width }: { phone: boolean; close: () => void; width: number }): { style: CSSProperties; grip: Grip; resizing: boolean } {
  const tall = useAsk((s) => s.tall);
  const setTall = useAsk((s) => s.setTall);
  const setWidth = useAsk((s) => s.setWidth);
  const covered = useKeyboardInset();
  const from = useRef<{ x: number; y: number; w: number; t: number } | null>(null);
  const [pull, setPull] = useState(0);
  const [resizing, setResizing] = useState(false);
  // Half a screen with a keyboard on it is no room at all.
  useLayoutEffect(() => {
    if (phone && covered) setTall(true);
  }, [phone, covered, setTall]);

  const end = (e: ReactPointerEvent<HTMLElement>, keepIt: boolean) => {
    const start = from.current;
    from.current = null;
    setResizing(false);
    setPull(0);
    if (!start || !keepIt) return;
    if (!phone) {
      setWidth(fitWidth(start.w + start.x - e.clientX, window.innerWidth));
      return;
    }
    const dy = e.clientY - start.y;
    const speed = dy / Math.max(1, performance.now() - start.t);
    if (dy < -50 || speed < -0.5) setTall(true);
    else if (tall && dy > 60) {
      if (dy > window.innerHeight * 0.5) close();
      else setTall(false);
    } else if (!tall && (dy > 110 || speed > 0.6)) close();
  };
  const grip: Grip = {
    onPointerDown: (e) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
      from.current = { x: e.clientX, y: e.clientY, w: width, t: performance.now() };
      e.currentTarget.setPointerCapture(e.pointerId);
      setResizing(true);
    },
    onPointerMove: (e) => {
      const start = from.current;
      if (!start) return;
      if (phone) setPull(e.clientY - start.y);
      else setWidth(fitWidth(start.w + start.x - e.clientX, window.innerWidth), false);
    },
    onPointerUp: (e) => end(e, true),
    onPointerCancel: (e) => end(e, false),
  };
  const style: CSSProperties = phone
    ? { height: `calc(${tall ? `100dvh - ${covered}px - max(10px, env(safe-area-inset-top, 0px))` : "62dvh"} - ${Math.round(pull)}px)`, bottom: covered || undefined }
    : { width: fitWidth(width, window.innerWidth) };
  return { style, grip, resizing };
}
