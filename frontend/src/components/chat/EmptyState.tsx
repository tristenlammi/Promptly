import { Sparkles } from "lucide-react";
import { Link } from "react-router-dom";

import { useWorkspace } from "@/hooks/useWorkspaces";
import { useAuthStore } from "@/store/authStore";

const GENERAL_SUGGESTIONS = [
  "Plan meals for this week",
  "Help me write a birthday message",
  "Ideas for a rainy day with the kids",
  "Explain something simply",
];

const WORKSPACE_SUGGESTIONS = [
  "Summarise the files in this workspace",
  "What have we covered so far?",
  "Draft the next step",
  "Find an answer in the workspace docs",
];

/** "none" = the server answered and there's no model this user can use. */
export type ModelStatus = "loading" | "error" | "none" | "ready";

interface EmptyStateProps {
  onSuggestion?: (text: string) => void;
  modelStatus: ModelStatus;
  /** When this chat belongs to a workspace, the empty state greets with
   *  the workspace name and offers workspace-flavoured starters. */
  workspaceId?: string | null;
}

export function EmptyState({
  onSuggestion,
  modelStatus,
  workspaceId,
}: EmptyStateProps) {
  const hasModel = modelStatus === "ready";
  const { data: workspace } = useWorkspace(workspaceId ?? undefined);
  const inWorkspace = Boolean(workspaceId);
  const suggestions = inWorkspace ? WORKSPACE_SUGGESTIONS : GENERAL_SUGGESTIONS;
  // The no-provider state is the one a fresh install lands in, so it has to
  // say something the reader can act on. An admin gets a link to the right
  // tab; a non-admin can't fix it themselves and is told who can, rather
  // than being pointed at a page that just bounces them back here.
  const isAdmin = useAuthStore((s) => s.user?.role === "admin");

  return (
    <div className="flex h-full flex-col items-center justify-center px-6 pb-10 text-center">
      <div
        className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--text)_7%,transparent)]"
        aria-hidden
      >
        <Sparkles className="h-6 w-6 text-[var(--accent-text)]" />
      </div>
      <h2 className="text-2xl font-semibold tracking-tight">
        {inWorkspace && workspace
          ? `New chat in ${workspace.title || "this workspace"}`
          : "What can I help you with?"}
      </h2>
      <p className="mt-2 max-w-md text-sm text-[var(--text-muted)]">
        {modelStatus === "loading"
          ? "Loading models…"
          : modelStatus === "error"
            ? "Couldn't reach the server to load models. Check your connection — this will update when it's back."
            : modelStatus === "none"
              ? isAdmin
                ? "No models are available yet — connect a provider, or refresh an existing provider's models in Settings, This Promptly, Models."
                : "You don't have access to any models yet. Ask an administrator to add one or give you access."
              : inWorkspace
            ? "This chat uses the workspace's instructions and files. Ask anything, or attach more — answers stream in as they're written."
            : "Ask anything, attach a file, or turn on web search. Answers stream in as they're written."}
      </p>

      {modelStatus === "none" && isAdmin && (
        <Link
          to="/settings/server/models"
          className="mt-5 inline-flex items-center gap-1.5 rounded-input bg-[var(--accent-strong)] px-4 py-2 text-sm font-medium text-white transition hover:opacity-90"
        >
          Set up models
        </Link>
      )}

      {hasModel && (
        <div className="mt-6 grid w-full max-w-xl grid-cols-1 gap-2 sm:grid-cols-2">
          {suggestions.map((s) => (
            <button
              key={s}
              onClick={() => onSuggestion?.(s)}
              className="rounded-card border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-left text-sm text-[var(--text)] transition hover:border-[var(--highlight)] hover:bg-[var(--hover)]"
            >
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
