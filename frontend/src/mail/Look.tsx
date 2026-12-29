import { Search, Sparkles, X } from "lucide-react";
import { forwardRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";

import MarkdownIt from "markdown-it";

import { Chip } from "@/components/shared/Chip";
import { IconButton } from "@/components/shared/IconButton";
import { MenuButton } from "@/components/shared/Menu";

import type { MailAnswer, ThreadRow } from "./api";

export interface Narrow {
  people: boolean;
  files: boolean;
  unread: boolean;
  since: "" | "week" | "month" | "year";
}
export const NOT_NARROWED: Narrow = { people: false, files: false, unread: false, since: "" };
export const SINCE_DAYS = { week: 7, month: 31, year: 365 };
const SINCE_WORDS = { "": "Any time", week: "This past week", month: "This past month", year: "This past year" } as const;

/** One box to search or ask. */
export const FindBox = forwardRef<HTMLInputElement, { value: string; canAsk: boolean; onChange: (v: string) => void; onFocus: () => void; onBlur?: () => void; onEnter: () => void; onClose: () => void; showClose: boolean }>(function FindBox({ value, canAsk, onChange, onFocus, onBlur, onEnter, onClose, showClose }, ref) {
  const words = canAsk ? "Search or ask" : "Search your mail";
  return (
    <label className="em-find">
      <Search size={18} aria-hidden />
      <input
        ref={ref}
        id="mail-search"
        data-own-find
        type="search"
        enterKeyHint="search"
        autoComplete="off"
        value={value}
        placeholder={words}
        aria-label={words}
        onChange={(e) => onChange(e.target.value)}
        onFocus={onFocus}
        onBlur={onBlur}
        onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") { e.preventDefault(); onEnter(); }
          else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
        }}
      />
      {showClose && <IconButton label="Close search" icon={X} onMouseDown={(e) => e.preventDefault()} onClick={(e) => { e.preventDefault(); onClose(); }} />}
    </label>
  );
});

const IDEAS = ["Who is waiting for my answer?", "Which bills do I still have to pay?", "What did I plan for this week?"];

/** Before you've typed: what could be asked. */
export function Ideas({ onAsk }: { onAsk: (q: string) => void }) {
  return (
    <>
      <h2 className="em-sect">Ask your mail</h2>
      <div className="em-ideas">{IDEAS.map((q) => <Idea key={q} onClick={() => onAsk(q)}>{q}</Idea>)}</div>
    </>
  );
}

export function Idea({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  // Pressed before the box loses the keyboard, or the list under the finger would be gone.
  return <button type="button" className="em-idea" onMouseDown={(e) => e.preventDefault()} onClick={onClick}><Sparkles size={18} aria-hidden /><span>{children}</span></button>;
}

export function NarrowBar({ value, onChange }: { value: Narrow; onChange: (v: Narrow) => void }) {
  const flip = (key: "people" | "files" | "unread") => () => onChange({ ...value, [key]: !value[key] });
  return (
    <div role="group" aria-label="Narrow it down" className="em-chips">
      <Chip active={value.people} onClick={flip("people")}>People I know</Chip>
      <Chip active={value.files} onClick={flip("files")}>Has a file</Chip>
      <Chip active={value.unread} onClick={flip("unread")}>Unread</Chip>
      <MenuButton label="When" placement="bottom-end" className={`ui-chip ui-reach${value.since ? " em-chipon" : ""}`} items={(Object.keys(SINCE_WORDS) as Narrow["since"][]).map((since) => ({ label: SINCE_WORDS[since], checked: value.since === since, onSelect: () => onChange({ ...value, since }) }))}>
        {SINCE_WORDS[value.since]}
      </MenuButton>
    </div>
  );
}

// No html, no pictures and no links: what an email says never becomes something to press.
const md = new MarkdownIt({ html: false, linkify: false, breaks: true }).disable(["image", "link", "autolink", "reference"]);

export interface Asked {
  question: string;
  got: MailAnswer | null;
  error: string | null;
}

/** The answer, and under it always the emails it came from. */
export function Answer({ asked }: { asked: Asked }) {
  if (asked.error) return <div className="em-ans" role="alert">{asked.error}</div>;
  if (!asked.got) return <div className="em-ans" data-wait role="status"><span>Looking through your mail…</span></div>;
  return (
    <div className="em-ans" aria-live="polite">
      <div dangerouslySetInnerHTML={{ __html: md.render(asked.got.answer) }} />
      <small>{asked.got.sources.length ? "From these emails. Tap one to check." : "No email was found for this, so check it before you rely on it."}</small>
      {asked.got.hint && <small>{asked.got.hint}</small>}
    </div>
  );
}

/** The emails an answer came from, as rows like any other. The ones it names come first. */
export function sourceRows(got: MailAnswer): ThreadRow[] {
  const cited = got.sources.filter((s) => s.cited);
  return (cited.length ? cited : got.sources).map((s) => ({
    account_id: s.account_id, key: s.key, subject: s.subject, from: s.from, at: s.at, snippet: "", count: 1, unread: 0, starred: false, attachments: false, labels: [], summary: "", needs_reply: false, kind: null, waiting: false, owed: false,
  }));
}
