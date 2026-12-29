import { ArrowUp, Square } from "lucide-react";
import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "@/utils/cn";

/**
 * The box you write in to say, ask or add something: Ask, "Lunch 14.50",
 * "ring Tom tomorrow at 9". It grows with what is written, up to eight lines.
 *
 *   <Composer label="Ask" placeholder="Ask about this page" value={text} onChange={setText}
 *     onSend={send} busy={answering} onStop={stop}
 *     before={<IconButton label="Add a photo" icon={Plus} />} after={<IconButton label="Speak" icon={Mic} />} />
 *
 * Enter sends and Shift+Enter makes a new line. With ``lines`` on a phone,
 * Enter is a new line and the arrow sends, as in the chat.
 *
 * The send button is there once there is something to send, and is Stop while
 * an answer comes in (``busy`` with ``onStop``). ``top`` is for what is going
 * along: a photo, a quoted message. (The chat page has its own, larger one.)
 */
export const Composer = forwardRef<
  { focus: () => void },
  {
    value: string;
    onChange: (v: string) => void;
    onSend: () => void;
    label: string;
    placeholder?: string;
    busy?: boolean;
    onStop?: () => void;
    disabled?: boolean;
    /** Something can be sent although nothing is written (a photo is attached). */
    ready?: boolean;
    lines?: boolean;
    before?: ReactNode;
    after?: ReactNode;
    top?: ReactNode;
    sendLabel?: string;
    autoFocus?: boolean;
    className?: string;
  }
>(function Composer({ value, onChange, onSend, label, placeholder = label, busy, onStop, disabled, ready, lines, before, after, top, sendLabel = "Send", autoFocus, className }, ref) {
  const field = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => field.current?.focus() }), []);

  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "0px";
    // Eight lines or so (max-height in the style sheet), then it scrolls.
    el.style.height = `${Math.max(el.scrollHeight, 0)}px`;
    el.style.overflowY = el.scrollHeight > 200 ? "auto" : "hidden";
  }, [value]);

  const can = !disabled && !busy && (ready || value.trim().length > 0);
  const send = () => {
    if (can) onSend();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    // 229 and isComposing: Enter that picks a word from an input method.
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (lines && !e.ctrlKey && !e.metaKey && window.matchMedia?.("(pointer: coarse)").matches) return;
    e.preventDefault();
    send();
  };
  const stop = busy && onStop;

  return (
    <form
      className={cn("ui-composer", className)}
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {top && <div className="px-1.5 pb-1.5 pt-1">{top}</div>}
      <div className="ui-composer-line">
        {before}
        <textarea
          ref={field}
          rows={1}
          value={value}
          aria-label={label}
          placeholder={placeholder}
          disabled={disabled}
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus={autoFocus}
          enterKeyHint={lines ? "enter" : "send"}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {after}
        {(stop || busy || can) && (
          <button
            type={stop ? "button" : "submit"}
            onClick={stop ? onStop : undefined}
            disabled={!stop && !can}
            aria-label={stop ? "Stop" : sendLabel}
            className="ui-ib motion-pop-in !bg-[var(--accent)] !text-[var(--on-accent)] !opacity-100"
          >
            {stop ? <Square className="h-3.5 w-3.5 fill-current" /> : busy ? <span className="ui-spin" /> : <ArrowUp className="h-[18px] w-[18px]" />}
          </button>
        )}
      </div>
    </form>
  );
});
