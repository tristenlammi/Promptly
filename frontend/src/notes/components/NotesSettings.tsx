import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { notesApi } from "../api";
import { Sheet } from "./Sheet";

/**
 * Notes settings, in its menu: "Find notes by meaning" (N2.1). Shown only
 * when the server's AI search for notes is on, since otherwise there's
 * nothing to choose. With a cloud indexer it names the service your notes
 * would go to, so each person decides for their own notes.
 */
export function useHasNotesSettings(): boolean {
  const { data } = useQuery({ queryKey: ["notes-my-search"], queryFn: notesApi.mySearch, staleTime: 5 * 60_000, retry: false });
  return !!data?.available;
}

export function NotesSettingsSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["notes-my-search"], queryFn: notesApi.mySearch });
  const change = useMutation({
    mutationFn: notesApi.setMySearch,
    onSuccess: (next) => qc.setQueryData(["notes-my-search"], next),
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't change that.")),
  });
  return (
    <Sheet title="Notes settings" onClose={onClose}>
      {data && (
        <label className="flex items-start gap-3 text-sm text-[var(--text)]">
          <input
            type="checkbox"
            data-autofocus=""
            checked={data.on}
            disabled={change.isPending}
            onChange={(e) => change.mutate(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
          />
          <span>
            Find notes by meaning
            <span className="mt-1 block text-xs text-[var(--text-muted)]">
              Search also shows related notes that don't use the words you typed, so “wifi” finds the note with the router password.
              {data.local
                ? " This happens on your own Promptly server; your notes don't leave it."
                : ` Your notes are sent to ${data.provider || "a cloud service"} to make this work.`}{" "}
              Notes you share follow your choice. Turning it off works straight away.
            </span>
          </span>
        </label>
      )}
    </Sheet>
  );
}
