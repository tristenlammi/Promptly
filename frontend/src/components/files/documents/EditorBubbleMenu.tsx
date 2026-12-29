import { useState } from "react";
import type { Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { NodeSelection } from "@tiptap/pm/state";
import {
  Bold,
  Code,
  Highlighter,
  Italic,
  Link as LinkIcon,
  MessageSquarePlus,
  Strikethrough,
  Underline as UnderlineIcon,
} from "lucide-react";

import { cn } from "@/utils/cn";
import {
  CALLOUT_VARIANTS,
  type CalloutVariant,
} from "./CalloutExtension";
import { LinkEditorPopover } from "./LinkEditorPopover";
import { useEditorFormatState } from "./useEditorFormatState";

/**
 * Selection bubble toolbar — the quick inline formatter that floats over a
 * text selection (the toolbar's marks, minus the block/insert controls that
 * don't make sense mid-selection). When the selection sits inside a callout
 * it also grows a variant colour switcher. Every button reuses the same
 * ``editor.chain()`` commands as the top toolbar, so the two can't drift.
 */
const VARIANT_DOT: Record<CalloutVariant, string> = {
  info: "bg-sky-500",
  warning: "bg-amber-500",
  success: "bg-emerald-500",
  danger: "bg-rose-500",
};

function MarkButton({
  active,
  onClick,
  title,
  children,
}: {
  active: boolean;
  /** Receives the button's rect so link-style buttons can anchor a popover. */
  onClick: (rect: DOMRect) => void;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => onClick(e.currentTarget.getBoundingClientRect())}
      className={cn(
        "inline-flex h-7 w-7 items-center justify-center rounded-md transition",
        active
          ? "bg-[color-mix(in_srgb,var(--text)_9%,transparent)] text-[var(--accent-text)]"
          : "text-[var(--text)] hover:bg-[var(--hover)]"
      )}
    >
      {children}
    </button>
  );
}

const BUBBLE_OPTIONS = { placement: "top" as const, offset: 8 };

/** Text selections only — a selected image or block has its own controls
 *  in the context bar (WP-4.5). */
function showForTextSelection({
  editor: ed,
  state,
  view,
}: {
  editor: Editor;
  state: Editor["state"];
  view: Editor["view"];
}): boolean {
  return (
    ed.isEditable &&
    view.hasFocus() &&
    !state.selection.empty &&
    !(state.selection instanceof NodeSelection) &&
    !ed.isActive("codeBlock")
  );
}

/** A read-only document's selection — for someone who can comment but
 *  not edit (WP-6.6). No focus check: a read-only editor never has focus. */
function showForReadOnlySelection({ editor: ed, state }: { editor: Editor; state: Editor["state"] }): boolean {
  return !ed.isEditable && !state.selection.empty && !(state.selection instanceof NodeSelection);
}

/** "Comment" on a selection, for commenters (WP-6.6). */
export function CommentBubbleMenu({ editor, onComment }: { editor: Editor; onComment: () => void }) {
  return (
    <BubbleMenu
      editor={editor}
      options={BUBBLE_OPTIONS}
      shouldShow={showForReadOnlySelection}
      className="flex items-center gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1 shadow-lg"
      role="toolbar"
      aria-label="Comment on the selection"
    >
      <MarkButton active={false} onClick={() => onComment()} title="Comment">
        <MessageSquarePlus className="h-4 w-4" />
      </MarkButton>
    </BubbleMenu>
  );
}

export function EditorBubbleMenu({ editor, onComment }: { editor: Editor; onComment?: () => void }) {
  useEditorFormatState(editor);
  const [linkAnchor, setLinkAnchor] = useState<DOMRect | null>(null);
  const inCallout = editor.isActive("callout");

  return (
    <BubbleMenu
      editor={editor}
      // Both props must keep their identity across renders: BubbleMenu
      // re-registers (dispatching a transaction) whenever they change, and
      // this editor re-renders on every transaction — inline values loop.
      options={BUBBLE_OPTIONS}
      shouldShow={showForTextSelection}
      className="flex items-center gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1 shadow-lg"
      role="toolbar"
      aria-label="Selection formatting"
    >
      <MarkButton
        active={editor.isActive("bold")}
        onClick={() => editor.chain().focus().toggleBold().run()}
        title="Bold"
      >
        <Bold className="h-4 w-4" />
      </MarkButton>
      <MarkButton
        active={editor.isActive("italic")}
        onClick={() => editor.chain().focus().toggleItalic().run()}
        title="Italic"
      >
        <Italic className="h-4 w-4" />
      </MarkButton>
      <MarkButton
        active={editor.isActive("underline")}
        onClick={() => editor.chain().focus().toggleUnderline().run()}
        title="Underline"
      >
        <UnderlineIcon className="h-4 w-4" />
      </MarkButton>
      <MarkButton
        active={editor.isActive("strike")}
        onClick={() => editor.chain().focus().toggleStrike().run()}
        title="Strikethrough"
      >
        <Strikethrough className="h-4 w-4" />
      </MarkButton>
      <MarkButton
        active={editor.isActive("code")}
        onClick={() => editor.chain().focus().toggleCode().run()}
        title="Inline code"
      >
        <Code className="h-4 w-4" />
      </MarkButton>
      <MarkButton
        active={editor.isActive("highlight")}
        onClick={() => editor.chain().focus().toggleHighlight().run()}
        title="Highlight"
      >
        <Highlighter className="h-4 w-4" />
      </MarkButton>
      <MarkButton
        active={editor.isActive("link")}
        onClick={(rect) => setLinkAnchor(rect)}
        title="Link"
      >
        <LinkIcon className="h-4 w-4" />
      </MarkButton>

      {onComment && (
        <>
          <span className="mx-0.5 h-5 w-px bg-[var(--border)]" aria-hidden />
          <MarkButton active={false} onClick={() => onComment()} title="Comment">
            <MessageSquarePlus className="h-4 w-4" />
          </MarkButton>
        </>
      )}

      {linkAnchor && (
        <LinkEditorPopover
          editor={editor}
          anchor={linkAnchor}
          onClose={() => setLinkAnchor(null)}
        />
      )}

      {inCallout && (
        <>
          <span className="mx-0.5 h-5 w-px bg-[var(--border)]" aria-hidden />
          {CALLOUT_VARIANTS.map((v) => (
            <button
              key={v}
              type="button"
              title={`Callout: ${v}`}
              aria-label={`Callout ${v}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().setCalloutVariant(v).run()}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md transition hover:bg-[var(--hover)]"
            >
              <span
                className={cn(
                  "h-3 w-3 rounded-full ring-1 ring-inset ring-black/10",
                  VARIANT_DOT[v],
                  editor.isActive("callout", { variant: v }) &&
                    "ring-2 ring-[var(--text)]"
                )}
              />
            </button>
          ))}
        </>
      )}
    </BubbleMenu>
  );
}
