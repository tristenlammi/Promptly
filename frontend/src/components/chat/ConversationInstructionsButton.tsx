import { useEffect, useState } from "react";
import { ScrollText } from "lucide-react";

import { chatApi } from "@/api/chat";
import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";
import { Modal } from "@/components/shared/Modal";
import { apiErrorMessage } from "@/utils/apiError";

const MAX_LEN = 8000;

interface Props {
  conversationId: string;
  /** Current per-conversation instructions (system prompt). */
  value: string | null | undefined;
  /** Called with the saved value so the parent can update its cache
   *  without a hard refetch. */
  onSaved: (next: string | null) => void;
}

/**
 * Per-conversation custom instructions (Phase 1). A small header
 * affordance that opens a modal with a free-text steer ("answer
 * concisely", "you're a Rust expert") persisted on the conversation.
 * The backend merges it into the outbound system prompt. The button is grey
 * while there are some so the user
 * isn't surprised by steered replies.
 */
export function ConversationInstructionsButton({
  conversationId,
  value,
  onSaved,
}: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Re-seed the draft whenever we (re)open or the persisted value
  // changes underneath us (e.g. switching conversations).
  useEffect(() => {
    if (open) setDraft(value ?? "");
  }, [open, value]);

  const hasInstructions = !!(value && value.trim().length > 0);

  const save = async () => {
    setSaving(true);
    setError(null);
    const next = draft.trim();
    try {
      await chatApi.update(conversationId, { system_prompt: next });
      onSaved(next || null);
      setOpen(false);
    } catch (err) {
      setError(apiErrorMessage(err, "Couldn't save instructions. Try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <IconButton label={hasInstructions ? "Instructions for this chat, set" : "Instructions for this chat"} icon={ScrollText} active={hasInstructions} onClick={() => setOpen(true)} />

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Instructions for this chat"
        description="Promptly keeps to this in every answer here. Leave it empty to take it away."
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void save()} loading={saving} disabled={draft === (value ?? "")}>
              Save
            </Button>
          </>
        }
      >
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value.slice(0, MAX_LEN))}
          rows={8}
          autoFocus
          placeholder="Keep answers short. Use Australian spelling."
          aria-label="Instructions for this chat"
          className="ui-field w-full resize-y"
        />
        <div className="mt-1.5 flex items-center justify-between text-xs text-[var(--text-muted)]">
          <span>For this chat only</span>
          <span>
            {draft.length} / {MAX_LEN}
          </span>
        </div>
        {error && (
          <p className="mt-2 text-xs text-red-500">{error}</p>
        )}
      </Modal>
    </>
  );
}
