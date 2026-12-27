import { useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, FileUp, LayoutGrid, Loader2, Upload } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";

import { chatApi, type ImportConversationsResponse } from "@/api/chat";
import { Button } from "@/components/shared/Button";
import { Modal } from "@/components/shared/Modal";
import { useWorkspaces } from "@/hooks/useWorkspaces";
import { cn } from "@/utils/cn";
import { apiErrorMessage } from "@/utils/apiError";

interface ImportConversationsModalProps {
  open: boolean;
  onClose: () => void;
  /** Prefill the workspace target (e.g. when launched from a workspace's
   * detail page). Users can still clear it from the dropdown. */
  defaultWorkspaceId?: string | null;
}

/** Bulk import modal. Accepts a single file (JSON, ZIP, or Markdown)
 * and unpacks 1..N conversations from it. Shows a summary card on
 * success with "N imported, M skipped, K messages" plus per-chat
 * one-line entries so the user can open anything that looks
 * interesting straight away.
 */
export function ImportConversationsModal({
  open,
  onClose,
  defaultWorkspaceId = null,
}: ImportConversationsModalProps) {
  const qc = useQueryClient();
  const { data: workspaces } = useWorkspaces({ archived: false });
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [workspaceId, setWorkspaceId] = useState<string | null>(defaultWorkspaceId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportConversationsResponse | null>(
    null
  );
  const [dragActive, setDragActive] = useState(false);

  const reset = () => {
    setFile(null);
    setBusy(false);
    setError(null);
    setResult(null);
    setDragActive(false);
    setWorkspaceId(defaultWorkspaceId);
  };

  const handleClose = () => {
    if (busy) return;
    reset();
    onClose();
  };

  const handleSubmit = async () => {
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await chatApi.importConversations(file, workspaceId);
      setResult(res);
      // Imported chats need to show up in the sidebar + (if
      // assigned to a workspace) the workspace detail page. Invalidate
      // both query trees — the individual queries handle their own refetch.
      qc.invalidateQueries({ queryKey: ["conversations"] });
      qc.invalidateQueries({ queryKey: ["workspaces"] });
    } catch (e) {
      setError(apiErrorMessage(e, "Import failed."));
    } finally {
      setBusy(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const f = e.dataTransfer.files?.[0];
    if (f) setFile(f);
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Import conversations"
      description="Bring chats in from Promptly, ChatGPT, Claude, or a plain Markdown transcript."
      widthClass="max-w-lg"
      footer={
        result ? (
          <Button variant="primary" onClick={handleClose}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={handleClose} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={handleSubmit}
              disabled={!file || busy}
              leftIcon={
                busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Upload className="h-4 w-4" />
                )
              }
            >
              {busy ? "Importing… (a big history can take a few minutes)" : "Import"}
            </Button>
          </>
        )
      }
    >
      {result ? (
        <ImportSummary result={result} />
      ) : (
        <div className="space-y-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={cn(
              "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed px-4 py-8 text-center transition",
              dragActive
                ? "border-[var(--highlight)] bg-[var(--highlight-soft)]"
                : "border-[var(--border)] hover:border-[var(--highlight)]"
            )}
          >
            <FileUp className="h-6 w-6 text-[var(--text-muted)]" />
            {file ? (
              <>
                <div className="text-sm font-medium text-[var(--text)]">
                  {file.name}
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {(file.size / 1024).toFixed(1)} KB · click to change
                </div>
              </>
            ) : (
              <>
                <div className="text-sm font-medium text-[var(--text)]">
                  Drop a file here, or click to browse
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  JSON, ZIP, or Markdown · up to 100 MB
                </div>
              </>
            )}
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              accept=".json,.zip,.md,.markdown,application/json,application/zip,text/markdown,text/plain"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) setFile(f);
              }}
            />
          </div>

          <div>
            <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)]">
              <LayoutGrid className="h-3.5 w-3.5" />
              Put imported chats into a workspace{" "}
              <span className="text-[var(--text-muted)]/70">(optional)</span>
            </label>
            <select
              value={workspaceId ?? ""}
              onChange={(e) => setWorkspaceId(e.target.value || null)}
              className="w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--highlight)]"
            >
              <option value="">None (top-level chats)</option>
              {workspaces?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs text-red-600 dark:text-red-400">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function ImportSummary({ result }: { result: ImportConversationsResponse }) {
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-400">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
        <div>
          <div className="font-medium">
            {result.imported} conversation
            {result.imported === 1 ? "" : "s"} imported
          </div>
          <div className="text-[11px] opacity-80">
            {result.total_messages} message
            {result.total_messages === 1 ? "" : "s"}
            {result.skipped > 0 ? ` · ${result.skipped} skipped (empty)` : ""}
            {result.duplicates
              ? ` · ${result.duplicates} already imported`
              : ""}
          </div>
        </div>
      </div>

      {(result.failed?.length ?? 0) + (result.truncated?.length ?? 0) > 0 && (
        <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div className="min-w-0 space-y-0.5">
            {(result.failed?.length ?? 0) > 0 && (
              <div>
                Couldn't import {result.failed!.length}:{" "}
                {result.failed!.slice(0, 5).join(", ")}
                {result.failed!.length > 5 ? "…" : ""}
              </div>
            )}
            {(result.truncated?.length ?? 0) > 0 && (
              <div>
                Cut at 5,000 messages: {result.truncated!.slice(0, 5).join(", ")}
                {result.truncated!.length > 5 ? "…" : ""}
              </div>
            )}
          </div>
        </div>
      )}

      {result.conversations.length > 0 && (
        <div className="max-h-64 overflow-y-auto rounded-md border border-[var(--border)]">
          <ul className="divide-y divide-[var(--border)]">
            {result.conversations.map((c) => (
              <li
                key={c.id}
                className="flex items-center justify-between px-3 py-2 text-xs"
              >
                <a
                  href={`/chat/${c.id}`}
                  className="truncate font-medium text-[var(--accent-text)] hover:underline"
                >
                  {c.title}
                </a>
                <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                  {c.source} · {c.message_count} msg
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
