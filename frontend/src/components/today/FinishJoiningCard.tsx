import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, X } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import { JOIN_SETUP_KEY, joinApi } from "@/api/invites";
import { whatIsLeft } from "@/join/plan";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";

/**
 * Today's one line for someone who joined with an invite and put some of the
 * setup off: what's left, one tap away. Gone when it's done, or for good
 * on ×. Everyone else gets ``otherwise``.
 */
export function FinishJoiningCard({ otherwise }: { otherwise?: ReactNode }) {
  const joining = useAuthStore((s) => s.user?.settings?.joining);
  const patchSettings = useAuthStore((s) => s.patchSettings);
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: JOIN_SETUP_KEY, queryFn: joinApi.setup, enabled: !!joining, staleTime: 60_000 });
  if (!joining) return <>{otherwise}</>;
  if (!data?.card) return null;

  const dismiss = async () => {
    try {
      qc.setQueryData(JOIN_SETUP_KEY, await joinApi.dismiss());
      patchSettings({ joining: undefined });
    } catch {
      toast.error("Couldn't save that. Try again in a moment.");
    }
  };

  return (
    <section
      className="mb-4 flex items-center gap-1 rounded-card border border-[var(--border)] bg-[var(--surface)] pr-2"
      data-testid="today-joining-card"
      aria-label="Finish setting up"
    >
      <Link to="/welcome" className="group flex min-w-0 flex-1 items-center gap-3 rounded-card px-4 py-3">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-[var(--text)]">Finish setting up</span>
          <span className="mt-0.5 block text-xs text-[var(--text-muted)]">Still to do: {whatIsLeft(data.steps)}.</span>
        </span>
        <ChevronRight
          className="h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform group-hover:translate-x-0.5"
          aria-hidden
        />
      </Link>
      <button
        type="button"
        onClick={() => void dismiss()}
        aria-label="Don't show this again"
        title="Don't show this again"
        className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--hover)]"
      >
        <X className="h-4 w-4" />
      </button>
    </section>
  );
}
