import { LayoutGrid, List as ListIcon } from "lucide-react";

/** List / grid switch for Drive views (My files, a workspace's drive). */
export function ViewToggle({
  mode,
  onChange,
}: {
  mode: "list" | "grid";
  onChange: (m: "list" | "grid") => void;
}) {
  return (
    <div className="ui-seg shrink-0" data-size="sm">
      <button type="button" aria-label="List view" aria-pressed={mode === "list"} title="List view" data-on={mode === "list" || undefined} onClick={() => onChange("list")}>
        <ListIcon className="h-4 w-4" />
      </button>
      <button type="button" aria-label="Grid view" aria-pressed={mode === "grid"} title="Grid view" data-on={mode === "grid" || undefined} onClick={() => onChange("grid")}>
        <LayoutGrid className="h-4 w-4" />
      </button>
    </div>
  );
}
