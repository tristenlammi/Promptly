import { Link } from "react-router-dom";

import { useAuthStore } from "@/store/authStore";
import { cn } from "@/utils/cn";

/** Where an admin adds one. */
const MODELS_PAGE = "/settings/server/models";

/** Nothing here can answer yet: who to ask, or for an admin the way to
 *  where it's set up. The same words wherever that turns up. */
export function NoModel({ className, size, onGo }: { className?: string; size?: "sm"; onGo?: () => void }) {
  const admin = useAuthStore((s) => s.user?.role === "admin");
  return (
    <div className={cn("flex flex-col items-center gap-4", className)} data-testid="no-model">
      <p className={size === "sm" ? "ui-small" : "text-sm text-[var(--text-muted)]"}>
        {admin ? "Promptly's AI isn't set up yet. Connect an AI service, and everyone here can ask away." : "Promptly's AI isn't set up yet. Ask whoever looks after this Promptly."}
      </p>
      {admin && (
        <Link to={MODELS_PAGE} onClick={onGo} data-variant="primary" data-size={size} className="ui-btn">
          Set up the AI
        </Link>
      )}
    </div>
  );
}
