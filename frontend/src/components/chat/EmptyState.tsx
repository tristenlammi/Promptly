import { NoModel } from "@/components/shared/NoModel";
import { useWorkspace } from "@/hooks/useWorkspaces";
import { cn } from "@/utils/cn";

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
  /** Somebody is writing on a phone: the suggestions step aside, but keep
   *  their place so the greeting doesn't jump. */
  writing?: boolean;
}

export function EmptyState({
  onSuggestion,
  modelStatus,
  workspaceId,
  writing = false,
}: EmptyStateProps) {
  const hasModel = modelStatus === "ready";
  const { data: workspace } = useWorkspace(workspaceId ?? undefined);
  const inWorkspace = Boolean(workspaceId);
  const suggestions = inWorkspace ? WORKSPACE_SUGGESTIONS : GENERAL_SUGGESTIONS;

  return (
    <div className="m-auto flex w-full shrink-0 flex-col items-center px-6 pb-10 pt-2 text-center">
      <h2 className="text-2xl font-semibold tracking-tight">
        {modelStatus === "none"
          ? "Ask Promptly"
          : inWorkspace && workspace
          ? `New chat in ${workspace.title || "this workspace"}`
          : "What can I help you with?"}
      </h2>
      {/* A fresh install lands here: say who can do something about it. */}
      {modelStatus === "none" ? <NoModel className="mt-2 max-w-md" /> : <p className="mt-2 max-w-md text-sm text-[var(--text-muted)]">
        {modelStatus === "loading"
          ? "Loading models…"
          : modelStatus === "error"
            ? "Couldn't reach the server to load models. Check your connection. This comes back by itself."
            : inWorkspace
            ? "It knows the files and instructions of this workspace."
            : "Ask anything, or add a file."}
      </p>}

      {hasModel && (
        <div
          className={cn(
            "mt-6 grid w-full max-w-xl grid-cols-1 gap-2 transition-[opacity,visibility] duration-200 sm:grid-cols-2",
            writing && "invisible opacity-0"
          )}
        >
          {suggestions.map((s) => (
            <button
              key={s}
              onClick={() => onSuggestion?.(s)}
              className="rounded-[14px] bg-[var(--well)] px-4 py-3 text-left text-sm transition hover:bg-[var(--active)]"
            >
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
