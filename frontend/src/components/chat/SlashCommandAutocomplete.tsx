import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type RefObject,
} from "react";
import { useNavigate } from "react-router-dom";
import { Command as CommandIcon, FileText, Zap } from "lucide-react";

import { isSideEffecting, type Command } from "@/api/commands";
import { useCommands } from "@/hooks/useCommands";
import { cn } from "@/utils/cn";

export interface SlashPickState {
  /** Text after the leading ``/`` up to the caret. */
  query: string;
  /** Always 0 — the ``/`` only triggers at the very start of input. */
  startIndex: number;
  /** Caret position (end of the ``/query`` run). */
  endIndex: number;
}

/** Detect a ``/`` slash-command trigger: the ``/`` must be the very
 *  first character of the composer and the caret must still be on that
 *  first line. Returns ``null`` otherwise. Keeping it strictly
 *  start-of-input avoids hijacking literal slashes mid-sentence. */
export function detectSlashTrigger(
  text: string,
  caret: number
): SlashPickState | null {
  if (caret < 1) return null;
  const before = text.slice(0, caret);
  if (before[0] !== "/") return null;
  if (before.includes("\n")) return null;
  return { query: before.slice(1), startIndex: 0, endIndex: caret };
}

interface SlashCommandAutocompleteProps {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  caret: number;
  /** A ``prompt`` command: replace the ``/query`` run with its text. */
  onApply: (body: string, pick: SlashPickState) => void;
  /** A side-effecting command: confirm, run it, report back. The menu
   *  doesn't run anything itself — the composer owns that, because it
   *  owns the confirmation and the toast. */
  onRun: (command: Command, pick: SlashPickState) => void;
  onKeyRegister: (handler: (e: { key: string }) => boolean) => void;
}

/**
 * The ``/`` menu — one list for the whole command library.
 *
 * Prompts and commands live together here on purpose. A voice-only
 * library is invisible: you have to remember what you configured and
 * phrase it exactly right. This menu is the browsable version of the
 * same thing, which is what makes the library discoverable at all — and
 * it's why the typed half ships before any microphone exists.
 *
 * The one distinction that must never blur: a prompt **inserts text you
 * then edit**, a command **does something**. Picking the wrong one by
 * accident is the difference between a paragraph appearing and a garage
 * door opening, so action rows carry a bolt, say what they'll do, and
 * confirm before running.
 */
export function SlashCommandAutocomplete({
  textareaRef,
  value,
  caret,
  onApply,
  onRun,
  onKeyRegister,
}: SlashCommandAutocompleteProps) {
  const navigate = useNavigate();
  const pick = useMemo(() => detectSlashTrigger(value, caret), [value, caret]);
  const { data: commands } = useCommands();
  const [highlighted, setHighlighted] = useState(0);

  // Client-side filter (the library is small and user-owned, so no
  // server round-trip per keystroke). Matches the name *or* any phrase,
  // so typing what you'd say finds it as readily as typing its label.
  const filtered = useMemo<Command[]>(() => {
    if (!pick) return [];
    const q = pick.query.trim().toLowerCase();
    const all = (commands ?? []).filter((c) => c.enabled);
    if (!q) return all.slice(0, 8);
    return all
      .filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          (c.phrases ?? []).some((p) => p.toLowerCase().includes(q))
      )
      .slice(0, 8);
  }, [pick, commands]);

  useEffect(() => {
    setHighlighted(0);
  }, [pick?.query]);

  const choose = useCallback(
    (c: Command) => {
      if (!pick) return;
      if (c.action_type === "prompt") {
        onApply(c.body ?? "", pick);
        return;
      }
      onRun(c, pick);
    },
    [pick, onApply, onRun]
  );

  useEffect(() => {
    onKeyRegister((e: { key: string }) => {
      if (!pick) return false;
      if (filtered.length === 0 && e.key !== "Escape") return false;
      switch (e.key) {
        case "ArrowDown":
          setHighlighted((h) => (h + 1) % Math.max(filtered.length, 1));
          return true;
        case "ArrowUp":
          setHighlighted(
            (h) =>
              (h - 1 + Math.max(filtered.length, 1)) %
              Math.max(filtered.length, 1)
          );
          return true;
        case "Enter":
        case "Tab": {
          const c = filtered[highlighted];
          if (c) {
            choose(c);
            return true;
          }
          return false;
        }
        case "Escape":
          return true;
        default:
          return false;
      }
    });
  }, [pick, filtered, highlighted, onKeyRegister, choose]);

  if (!pick) return null;

  const keepFocus = (e: React.MouseEvent) => {
    e.preventDefault();
    textareaRef.current?.focus();
  };

  return (
    <div className="absolute bottom-full left-0 right-0 mx-auto mb-2 max-w-3xl px-4">
      <div
        role="listbox"
        aria-label="Insert a prompt or run a command"
        className={cn(
          "max-h-72 overflow-y-auto rounded-card border shadow-lg",
          "border-[var(--border)] bg-[var(--surface)]"
        )}
      >
        <div className="flex items-center gap-2 border-b border-[var(--border)] px-3 py-2 text-[11px] text-[var(--text-muted)]">
          <CommandIcon className="h-3 w-3" />
          <span>
            Prompts &amp; commands —{" "}
            <span className="font-mono text-[var(--text)]">
              {pick.query ? `/${pick.query}` : "type to filter"}
            </span>
          </span>
        </div>

        {filtered.length === 0 ? (
          <div className="px-3 py-4 text-xs text-[var(--text-muted)]">
            {(commands?.length ?? 0) === 0 ? (
              <>
                Nothing saved yet. Create prompts and commands in{" "}
                <button
                  type="button"
                  onMouseDown={keepFocus}
                  onClick={() => navigate("/tasks")}
                  className="font-medium text-[var(--accent-text)] underline-offset-2 hover:underline"
                >
                  AI tasks
                </button>
                .
              </>
            ) : (
              `Nothing matching "${pick.query}".`
            )}
          </div>
        ) : (
          <div className="py-1">
            {filtered.map((c, i) => {
              const active = i === highlighted;
              const doesSomething = isSideEffecting(c.action_type);
              const Icon = doesSomething ? Zap : FileText;
              return (
                <button
                  key={c.id}
                  role="option"
                  aria-selected={active}
                  onMouseDown={keepFocus}
                  onClick={() => choose(c)}
                  onMouseEnter={() => setHighlighted(i)}
                  className={cn(
                    "flex w-full items-start gap-2 px-3 py-2 text-left text-xs transition",
                    active
                      ? "bg-[color-mix(in_srgb,var(--text)_7%,transparent)] text-[var(--text)]"
                      : "text-[var(--text-muted)] hover:bg-[color-mix(in_srgb,var(--text)_4%,transparent)] hover:text-[var(--text)]"
                  )}
                >
                  <Icon
                    className={cn(
                      "mt-0.5 h-3.5 w-3.5 shrink-0",
                      doesSomething
                        ? "text-[var(--accent-text)]"
                        : active
                          ? "text-[var(--accent-text)]"
                          : "text-[var(--text-muted)]"
                    )}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-[var(--text)]">
                        {c.name}
                      </span>
                      {doesSomething && (
                        // Says what picking this will DO, before it's
                        // picked. The whole risk of one menu holding both
                        // is someone expecting text and getting an action.
                        <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--text)_9%,transparent)] px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide text-[var(--accent-text)]">
                          Runs
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 block truncate text-[10px] text-[var(--text-muted)]">
                      {c.action_type === "prompt"
                        ? c.body
                        : c.action_type === "automation"
                          ? "Runs an automation"
                          : "Calls a connected tool"}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
        <div className="border-t border-[var(--border)] px-3 py-1.5 text-[10px] text-[var(--text-muted)]">
          ↑↓ navigate · Enter or Tab to use · Esc to close
        </div>
      </div>
    </div>
  );
}
