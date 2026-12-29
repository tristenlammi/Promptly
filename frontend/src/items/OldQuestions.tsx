import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { Dialog } from "@/components/shared/Dialog";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { itemsApi } from "./api";

const key = (fileId: string) => ["item-thread", fileId];

/** What was asked inside this app before there was one Ask for everything.
 *  ``enabled`` once somebody could want it (the ⋯ menu is open). */
export function useOldQuestions(fileId: string, enabled: boolean) {
  const { data } = useQuery({ queryKey: key(fileId), queryFn: () => itemsApi.thread(fileId), enabled, staleTime: 60_000 });
  return data?.turns ?? [];
}

/** To read, or to throw away. New questions go to Ask. */
export function OldQuestions({ fileId, name, open, onClose }: { fileId: string; name: string; open: boolean; onClose: () => void }) {
  const turns = useOldQuestions(fileId, open);
  const qc = useQueryClient();
  const clear = async () => {
    if (!(await confirm({ title: "Delete these questions?", message: "They can't be brought back. Nothing in the app changes.", confirmLabel: "Delete", danger: true }))) return;
    try {
      await itemsApi.clearThread(fileId);
      qc.setQueryData(key(fileId), { turns: [] });
      onClose();
    } catch (e) {
      toast.error(apiErrorMessage(e, "They couldn't be deleted just now."));
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Earlier questions"
      description={`Asked in ${name} before Ask was the same everywhere.`}
      footer={
        <>
          <Button variant="ghost" onClick={() => void clear()}>
            Delete
          </Button>
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {turns.map((t, i) =>
          t.role === "user" ? (
            <p key={i} className="ml-8 self-end whitespace-pre-wrap rounded-2xl bg-[var(--active)] px-3 py-2 text-sm">
              {t.content}
            </p>
          ) : (
            <div key={i} className="text-sm">
              {t.actions
                ?.filter((a) => a.ok)
                .map((a, j) => (
                  <p key={j} className="mb-1 flex items-start gap-2 text-xs text-[var(--text-muted)]">
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> {a.summary}
                  </p>
                ))}
              <div className="prose prose-sm max-w-none text-[var(--text)] [overflow-wrap:anywhere] dark:prose-invert">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{t.content}</ReactMarkdown>
              </div>
            </div>
          ),
        )}
      </div>
    </Dialog>
  );
}
