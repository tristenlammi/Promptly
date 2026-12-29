import { useEffect, useMemo, useRef, useState } from "react";
import { Scissors } from "lucide-react";

import { Popover } from "@/components/shared/Popover";
import { Tooltip } from "@/components/shared/Tooltip";
import { useSelectedModel } from "@/store/modelStore";
import { useChatStore } from "@/store/chatStore";
import {
  AUTO_COMPACT_REARM,
  AUTO_COMPACT_THRESHOLD,
  useAutoCompactStore,
} from "@/store/autoCompactStore";
import {
  computeContextBudget,
  formatTokens,
} from "@/utils/tokenEstimate";
import { cn } from "@/utils/cn";

/**
 * Model-aware context-window indicator for the chat TopNav.
 *
 * Reads the active model's ``context_window`` (hidden gracefully
 * when the provider doesn't expose one — better than showing a
 * number we'd have to make up), estimates the current conversation's
 * token usage client-side via ``utils/tokenEstimate`` (heuristic,
 * not byte-perfect — plenty accurate for a soft warning), and
 * renders a compact pill with a mini progress bar.
 *
 * Thresholds:
 *   green  &nbsp; &lt;60%
 *   amber  &nbsp; 60–85%
 *   red    &nbsp; ≥85%
 *
 * Click-to-expand a details popover showing the breakdown (history
 * vs reserved reply headroom) plus a **Compact conversation**
 * action that calls the backend to summarise the middle while
 * keeping the start and end intact.
 */

interface Props {
  conversationId: string | null;
  /** Fires the "Compact conversation" flow when the user chooses
   *  to compress history. Undefined disables the action (e.g. in
   *  compare mode or on brand-new unsaved chats). */
  onCompact?: () => void;
  /** No-confirm compaction used by the opt-in auto-compact trigger.
   *  Undefined disables auto-compaction (e.g. unsaved chats). */
  onAutoCompact?: () => void;
}

export function ContextWindowPill({
  conversationId,
  onCompact,
  onAutoCompact,
}: Props) {
  const model = useSelectedModel();
  const messages = useChatStore((s) => s.messages);
  const streamingContent = useChatStore((s) => s.streamingContent);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const autoCompactEnabled = useAutoCompactStore((s) => s.enabled);
  const toggleAutoCompact = useAutoCompactStore((s) => s.toggle);

  const [open, setOpen] = useState(false);
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  // Guards the auto-compact trigger so a single high-usage episode fires
  // exactly once; re-armed when usage falls back below the rearm floor.
  const autoFiredRef = useRef(false);

  const budget = useMemo(() => {
    const msgs = messages.map((m) => ({
      role: m.role,
      content: m.content,
      promptTokens: m.prompt_tokens,
      completionTokens: m.completion_tokens,
      contextUsage: m.context_usage,
    }));
    if (isStreaming && streamingContent) {
      // Fold the in-flight assistant stream into the count so the
      // pill updates live as the model replies — otherwise the user
      // only sees the jump after the stream resolves. No token data
      // yet, so it's estimated until the turn lands.
      msgs.push({
        role: "assistant",
        content: streamingContent,
        promptTokens: null,
        completionTokens: null,
        contextUsage: null,
      });
    }
    return computeContextBudget({ messages: msgs });
  }, [messages, streamingContent, isStreaming]);

  // Opt-in auto-compaction: when enabled, fire the no-confirm compact the
  // moment usage crosses the threshold. Never mid-stream (compacting a
  // live turn would corrupt it), never below the message floor the
  // backend needs, and once per high-usage episode (re-armed when usage
  // drops back under the rearm floor after a successful compaction).
  useEffect(() => {
    const window = model?.context_window;
    if (!autoCompactEnabled || !onAutoCompact || isStreaming || !window) {
      return;
    }
    const ratio = budget.totalTokens / window;
    if (ratio < AUTO_COMPACT_REARM) {
      autoFiredRef.current = false;
      return;
    }
    if (
      ratio >= AUTO_COMPACT_THRESHOLD &&
      !autoFiredRef.current &&
      messages.length >= 8
    ) {
      autoFiredRef.current = true;
      onAutoCompact();
    }
  }, [
    autoCompactEnabled,
    onAutoCompact,
    isStreaming,
    model,
    budget,
    messages.length,
  ]);

  // Hide when we have no model selected or the model lacks a known
  // context-window size. Displaying a guess would be worse than
  // displaying nothing — users would trust the number and hit real
  // silent truncation later.
  if (!model || !model.context_window || model.context_window <= 0) {
    return null;
  }

  // Hide on a brand-new, empty chat. With no messages the only thing
  // the pill could show is the fixed system/response reserve, which
  // reads as "why am I already using tokens?" before you've typed
  // anything. Surface it once the conversation actually starts.
  if (messages.length === 0 && !isStreaming) {
    return null;
  }

  const ctx = model.context_window;
  const ratio = Math.min(1, budget.totalTokens / ctx);
  const pct = Math.round(ratio * 100);
  const tone =
    ratio >= 0.85 ? "red" : ratio >= 0.6 ? "amber" : "green";

  return (
    <>
      <Tooltip label={`${pct}% full`}>
        <button
          ref={setButton}
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label={`How full this chat is: ${pct}%, ${formatTokens(budget.totalTokens)} / ${formatTokens(ctx)}`}
          data-on={open || undefined}
          className="ui-ib ui-reach"
        >
          <span className="relative grid h-[18px] w-[18px] place-items-center">
            <svg viewBox="0 0 18 18" className="h-[18px] w-[18px] -rotate-90" aria-hidden>
              <circle cx="9" cy="9" r="7" fill="none" stroke="currentColor" strokeWidth="2.25" opacity="0.25" />
              <circle cx="9" cy="9" r="7" fill="none" stroke={tone === "red" ? "var(--danger)" : tone === "amber" ? "var(--warning-fill)" : "currentColor"} strokeWidth="2.25" strokeLinecap="round" strokeDasharray={`${Math.max(2, ratio * 44)} 44`} />
            </svg>
          </span>
        </button>
      </Tooltip>
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} placement="bottom-end" role="dialog" aria-label="How full this chat is" className="w-80 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-semibold">
                This chat is {pct}% full
              </div>
            </div>
            <div className="mt-1 flex items-center gap-2 text-xs text-[var(--text-muted)]">
              <span className="font-mono tabular-nums">
                {formatTokens(budget.totalTokens, false)}
              </span>
              <span>/</span>
              <span className="font-mono tabular-nums">
                {formatTokens(ctx, false)} tokens
              </span>
            </div>

            <div className="mt-3 space-y-1 text-xs">
              {budget.parts ? (
                <>
                  {/* What the last request was made of (WP-1.4). */}
                  <Row label="Conversation" value={budget.parts.history} />
                  <Row label="Instructions" value={budget.parts.instructions} />
                  {budget.parts.tools > 0 && (
                    <Row label="Tool definitions" value={budget.parts.tools} />
                  )}
                  {budget.parts.turn > 0 && (
                    <Row label="Date, memories & files" value={budget.parts.turn} />
                  )}
                </>
              ) : (
                <Row
                  label={budget.measured ? "Context used" : "Chat history"}
                  value={budget.historyTokens}
                />
              )}
              <Row
                label="Response headroom (reserved)"
                value={budget.responseReserveTokens}
              />
              <Row
                label="Remaining"
                value={Math.max(0, ctx - budget.totalTokens)}
                dim
              />
            </div>

            <div className="mt-3 border-t border-[var(--border)] pt-2 text-xs text-[var(--text-muted)]">
              {budget.measured
                ? "Based on the size of the last request the model received. The parts are roughly right."
                : "A guess: every model counts a little differently."}
            </div>

            {onCompact && (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onCompact();
                }}
                disabled={!conversationId || messages.length < 8}
                data-block=""
                className="ui-btn mt-3"
                title={
                  messages.length < 8
                    ? "Not enough written yet to shorten"
                    : "Keeps the start and the end, and sums up what is between"
                }
              >
                <Scissors className="h-3 w-3" />
                Make room: shorten the older part
              </button>
            )}

            {onAutoCompact && (
              <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-md px-1 py-1 text-xs text-[var(--text-muted)]">
                <input
                  type="checkbox"
                  checked={autoCompactEnabled}
                  onChange={toggleAutoCompact}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                />
                <span>
                  <span className="font-medium text-[var(--text)]">
                    Do that by itself at {Math.round(AUTO_COMPACT_THRESHOLD * 100)}%
                  </span>
                  <br />
                  So a long chat never runs out of room.
                </span>
              </label>
            )}
      </Popover>
    </>
  );
}

function Row({
  label,
  value,
  dim,
}: {
  label: string;
  value: number;
  dim?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-3",
        dim && "text-[var(--text-muted)]"
      )}
    >
      <span>{label}</span>
      <span className="font-mono tabular-nums">{formatTokens(value, false)}</span>
    </div>
  );
}
