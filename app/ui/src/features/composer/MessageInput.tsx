import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type Ref } from "react";
import { Textarea } from "@/components/ui";
import { runCommand } from "@/lib/commands";
import { chordFor, matchesChord } from "@/lib/keys";
import type { Helper, SlashCommand } from "@/protocol";
import { useThreadDetailStore } from "@/stores";
import { COMPOSER_ACTIONS } from "./actions";
import { addMention, getDraft, setDraft, setDraftText, setMentions, useDraftText } from "./draftStore";
import { findTrigger, liveMentions, partsToText, replaceTrigger, type Mention, type Trigger } from "./parts";
import { SuggestionMenu, type Suggestion } from "./SuggestionMenu";
import { useMentionSearch } from "./useMentionSearch";

/** The app's own `/` commands; each runs a command from the registry. */
export const APP_SLASH_COMMANDS: { name: string; description: string; command: string; whenRunning?: boolean }[] = [
  { name: "new", description: "Start a new thread", command: "thread.new" },
  { name: "side", description: "Ask something on the side, without interrupting", command: "thread.sideChat" },
  { name: "stop", description: "Stop the agent", command: "composer.stop", whenRunning: true },
  { name: "clear", description: "Clear this draft", command: "composer.clearDraft" },
];

export interface MessageInputProps {
  threadId: string;
  textareaRef: Ref<HTMLTextAreaElement>;
  placeholder: string;
  enterSends: boolean;
  running: boolean;
  providerName: string;
  slashCommands: SlashCommand[];
  /** The thread's team: "@name" at the start of a message hands it straight to that helper. */
  helpers?: Helper[];
  /** The `/` list was opened: a moment to ask the agent for its list again. */
  onSlashOpen?: () => void;
  /** App commands not to offer here (a side chat has no side chat of its own). */
  hideAppCommands?: string[];
  canCycleMode: boolean;
  onSend: () => void;
  onStop: () => void;
  /** Hands the message to the running turn (steer). */
  onSteer: () => void;
  onCycleMode: () => void;
  onPasteFiles: (files: File[]) => void;
}

interface HistoryEntry {
  text: string;
  mentions: Mention[];
}

/** What the person said in this thread, oldest first: the timeline's messages, then queued ones. */
function threadHistory(threadId: string): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  const d = useThreadDetailStore.getState().details[threadId]?.data;
  if (d) {
    for (const id of d.rootIds) {
      const it = d.items[id];
      if (it?.kind.type === "user_message") {
        const e = partsToText(it.kind.parts);
        if (e.text.trim()) out.push(e);
      }
    }
  }
  for (const q of d?.queued ?? []) {
    const e = partsToText(q.input);
    if (e.text.trim()) out.push(e);
  }
  return out.filter((e, i) => i === 0 || e.text !== out[i - 1]!.text).slice(-100);
}

function useMaxRows(): number {
  const calc = () => Math.max(4, Math.floor((window.innerHeight * 0.4) / 20));
  const [rows, setRows] = useState(calc);
  useEffect(() => {
    const on = () => setRows(calc());
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return rows;
}

/**
 * The text field: Enter to send (or the other way round, by setting), IME-safe, history on
 * ↑ in an empty field, and the `@` and `/` lists. The text lives in the draft store, so it
 * survives switching threads and reloads.
 */
export function MessageInput({
  threadId,
  textareaRef,
  placeholder,
  enterSends,
  running,
  providerName,
  slashCommands,
  helpers,
  onSlashOpen,
  hideAppCommands,
  canCycleMode,
  onSend,
  onStop,
  onSteer,
  onCycleMode,
  onPasteFiles,
}: MessageInputProps) {
  const text = useDraftText(threadId);
  const maxRows = useMaxRows();
  const [caret, setCaret] = useState(text.length);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const composing = useRef(false);
  const history = useRef<{ entries: HistoryEntry[]; index: number } | null>(null);
  const pendingCaret = useRef<number | null>(null);
  const el = useRef<HTMLTextAreaElement | null>(null);

  const trigger: Trigger | null = useMemo(() => findTrigger(text, caret), [text, caret]);
  const triggerKey = trigger ? `${trigger.kind}:${trigger.start}` : null;
  const open = trigger && triggerKey !== dismissed ? trigger : null;

  const search = useMentionSearch(threadId, open?.kind === "mention" ? open.query : null);

  const slashItems = useMemo(() => {
    if (open?.kind !== "slash") return [];
    const q = open.query.toLowerCase();
    const match = (name: string) => !q || name.toLowerCase().startsWith(q) || name.toLowerCase().includes(q);
    const items: (Suggestion & { run: () => void })[] = [];
    // Skills first: they are what a person or a team wrote for this work. A name that starts
    // with what was typed comes before one that only contains it.
    const rank = (name: string) => (q && name.toLowerCase().startsWith(q) ? 0 : 1);
    const offered = slashCommands.filter((c) => match(c.name));
    const skills = offered.filter((c) => c.kind === "skill").sort((a, b) => rank(a.name) - rank(b.name));
    const own = offered.filter((c) => c.kind !== "skill").sort((a, b) => rank(a.name) - rank(b.name));
    for (const c of [...skills, ...own]) {
      const skill = c.kind === "skill";
      items.push({
        id: `p:${c.name}`,
        label: `/${c.name}`,
        hint: c.argument_hint ?? undefined,
        detail: c.description ?? undefined,
        meta: skill ? (c.source ?? undefined) : undefined,
        group: skill ? "Skills" : `${providerName} commands`,
        kind: skill ? "skill" : "command",
        run: () => insert(open, `/${c.name} `),
      });
    }
    for (const c of APP_SLASH_COMMANDS) {
      if (hideAppCommands?.includes(c.name)) continue;
      if (!match(c.name) || (c.whenRunning && !running)) continue;
      items.push({
        id: `app:${c.name}`,
        label: `/${c.name}`,
        detail: c.description,
        group: "App",
        kind: "command",
        run: () => {
          insert(open, "");
          runCommand(c.command);
        },
      });
    }
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open?.kind, open?.query, open?.start, slashCommands, providerName, running, hideAppCommands]);

  const slashOpen = open?.kind === "slash";
  useEffect(() => {
    if (slashOpen) onSlashOpen?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slashOpen]);

  // A helper is offered only where it works: as the first thing in the message.
  const helperItems: Suggestion[] = useMemo(() => {
    if (open?.kind !== "mention" || !helpers?.length || text.slice(0, open.start).trim() !== "") return [];
    const q = open.query.toLowerCase();
    return helpers
      .filter((h) => h.name.startsWith(q))
      .map((h) => ({ id: `helper:${h.name}`, label: h.name, detail: h.description, meta: "helper", group: "Hand it to a helper", kind: "helper" as const }));
  }, [open, helpers, text]);

  const mentionItems: Suggestion[] = useMemo(
    () =>
      open?.kind === "mention"
        ? [
            ...helperItems,
            ...search.entries.map((e) => ({
              id: e.path,
              label: e.is_dir ? `${e.path}/` : e.path,
              kind: e.is_dir ? ("folder" as const) : ("file" as const),
              ...(helperItems.length ? { group: "Files and folders" } : {}),
            })),
          ]
        : [],
    [open?.kind, search.entries, helperItems],
  );

  const items: Suggestion[] = open?.kind === "slash" ? slashItems : mentionItems;
  const listOpen = !!open && (open.kind === "mention" || items.length > 0);

  useEffect(() => setActive(0), [triggerKey, items.length]);
  useEffect(() => {
    if (!trigger) setDismissed(null);
  }, [trigger]);

  useLayoutEffect(() => {
    const p = pendingCaret.current;
    if (p === null || !el.current) return;
    pendingCaret.current = null;
    el.current.setSelectionRange(p, p);
    setCaret(p);
  }, [text]);

  function insert(t: Trigger, value: string) {
    const r = replaceTrigger(getDraft(threadId).text, t, value);
    const next = value === "" ? r.text.slice(0, t.start) + r.text.slice(t.start).replace(/^ /, "") : r.text;
    setDraftText(threadId, next);
    pendingCaret.current = value === "" ? t.start : r.caret;
  }

  const pick = (i: number) => {
    if (!open) return;
    if (open.kind === "slash") {
      slashItems[i]?.run();
      return;
    }
    const helper = helperItems[i];
    if (helper) {
      insert(open, `@${helper.label} `);
      return;
    }
    const entry = search.entries[i - helperItems.length];
    if (!entry) return;
    addMention(threadId, { path: entry.path, isDir: entry.is_dir });
    insert(open, `@${entry.path} `);
  };

  const syncCaret = () => {
    const t = el.current;
    if (t && t.selectionStart === t.selectionEnd) setCaret(t.selectionStart);
  };

  /**
   * ↑ in an empty box (or ↑/↓ while showing a recalled message, unchanged, from its first or
   * last line) walks through what was said in this thread.
   */
  const recall = (dir: -1 | 1): boolean => {
    const t = el.current;
    if (!t) return false;
    const h = history.current;
    const browsing = !!h && text === h.entries[h.index]?.text;
    if (!browsing && (dir === 1 || text !== "")) return false;
    if (browsing) {
      const onEdge = dir === -1 ? !text.slice(0, t.selectionStart).includes("\n") : !text.slice(t.selectionEnd).includes("\n");
      if (!onEdge) return false;
    }
    const entries = browsing ? h!.entries : threadHistory(threadId);
    const index = (browsing ? h!.index : entries.length) + dir;
    if (index < 0) return true;
    const e = entries[index];
    history.current = e ? { entries, index } : null;
    setDraft(threadId, { ...getDraft(threadId), text: e?.text ?? "", mentions: e?.mentions ?? [] });
    pendingCaret.current = e?.text.length ?? 0;
    return true;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;

    if (listOpen && open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (items.length) setActive((a) => (a + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
        return;
      }
      if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && items.length) {
        e.preventDefault();
        pick(active);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDismissed(triggerKey);
        return;
      }
    }

    const cycle = chordFor(COMPOSER_ACTIONS.cycleMode);
    if (cycle && canCycleMode && matchesChord(e.nativeEvent, cycle)) {
      e.preventDefault();
      e.stopPropagation();
      onCycleMode();
      return;
    }

    const steer = chordFor(COMPOSER_ACTIONS.steer);
    if (running && steer && matchesChord(e.nativeEvent, steer)) {
      e.preventDefault();
      history.current = null;
      onSteer();
      return;
    }

    if (e.key === "Enter") {
      const mod = e.ctrlKey || e.metaKey;
      const sends = mod || (enterSends ? !e.shiftKey : e.shiftKey);
      if (sends && !e.altKey) {
        e.preventDefault();
        history.current = null;
        onSend();
      }
      return;
    }

    if (e.key === "Escape" && running && !text.trim()) {
      e.preventDefault();
      e.stopPropagation();
      onStop();
      return;
    }

    if (e.key === "ArrowUp" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      if (recall(-1)) e.preventDefault();
      return;
    }
    if (e.key === "ArrowDown" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      if (recall(1)) e.preventDefault();
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...e.clipboardData.files];
    if (!files.length) return;
    const hasText = !!e.clipboardData.getData("text/plain");
    if (!hasText) e.preventDefault();
    onPasteFiles(files);
  };

  const listId = `composer-list-${threadId}`;
  return (
    <>
      {listOpen && open ? (
        <SuggestionMenu
          id={listId}
          label={open.kind === "mention" ? "Files and folders" : "Skills and commands"}
          items={items}
          active={active}
          loading={open.kind === "mention" && search.loading}
          empty={
            open.kind === "mention"
              ? (search.error ?? (open.query ? `Nothing matches "${open.query}".` : "No files here yet."))
              : "No commands match."
          }
          onPick={pick}
          onHover={setActive}
        />
      ) : null}
      <Textarea
        bare
        ref={(node) => {
          el.current = node;
          if (typeof textareaRef === "function") textareaRef(node);
          else if (textareaRef) (textareaRef as { current: HTMLTextAreaElement | null }).current = node;
        }}
        aria-label="Message"
        aria-controls={listOpen ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={listOpen && items.length ? `${listId}-${active}` : undefined}
        placeholder={placeholder}
        minRows={1}
        maxRows={maxRows}
        value={text}
        spellCheck
        onChange={(e) => {
          history.current = null;
          setDraftText(threadId, e.target.value);
          setCaret(e.target.selectionStart);
          const d = getDraft(threadId);
          if (d.mentions.length) {
            const live = liveMentions(e.target.value, d.mentions);
            if (live.length !== d.mentions.length) setMentions(threadId, live);
          }
        }}
        onSelect={syncCaret}
        onClick={syncCaret}
        onKeyDown={onKeyDown}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onPaste={onPaste}
        onBlur={() => setDismissed(triggerKey)}
        onFocus={() => setDismissed(null)}
        className="px-1 py-1"
      />
    </>
  );
}
