import { Link } from "react-router-dom";

/** The Maps screen before any map has been chosen for this server. */
export function MapNotChosen({ isAdmin }: { isAdmin: boolean }) {
  return (
    <div data-testid="maps-not-chosen">
      <h1 className="text-lg font-semibold text-[var(--text)]">No map chosen yet</h1>
      <p className="mt-1 text-sm text-[var(--text-muted)]">
        {isAdmin
          ? "Choose which country's map this server keeps. Nothing is downloaded until you do."
          : "Your admin hasn't chosen a map for this server yet. Ask them to pick one."}
      </p>
      {isAdmin && (
        <Link
          to="/settings/server/maps"
          className="ui-btn mt-4" data-variant="primary"
        >
          Choose a map
        </Link>
      )}
    </div>
  );
}
