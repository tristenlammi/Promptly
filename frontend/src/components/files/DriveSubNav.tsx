import { NavLink } from "react-router-dom";

import { useIsMobile } from "@/hooks/useIsMobile";
import { useFilesShellStore } from "@/store/filesShellStore";
import { cn } from "@/utils/cn";

import { FilesMenuButton, FilesPhoneTabs } from "./FilesShell";
import { NewMenu } from "./NewMenu";
import { StorageUsageIndicator } from "./StorageUsageIndicator";

/**
 * Under a Files page's name where there is no room for the rail beside it
 * (below 1024 px): the Files menu, New and how full it is; on a phone the
 * parts of Files and Search.
 */
export function DriveSubNav({
  className,
  hideNew = false,
}: {
  className?: string;
  /** The page shows its own New (My files / a folder, which knows where
   *  it is) — don't add a second one to the slim bar. */
  hideNew?: boolean;
}) {
  const isPhone = useIsMobile();
  const bumpTree = useFilesShellStore((s) => s.bumpTree);
  return (
      <div
        className={cn(
          "flex items-center gap-2 border-b border-[var(--border)] px-3 py-1.5 md:px-6 lg:hidden",
          className
        )}
      >
        {isPhone ? <FilesPhoneTabs /> : <FilesMenuButton />}
        <NavLink
          to="/files/search"
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-sm text-[var(--text-muted)] hover:bg-[var(--hover)] md:hidden"
          aria-label="Search Files"
        >
          <DriveSearchIcon />
        </NavLink>
        <div className="ml-auto" />
        {!isPhone && <StorageUsageIndicator />}
        {/* 768–1023 px: the rail (and its New) is a drawer, so New sits
            here on every Files page — into My files. Phones use the "+". */}
        {!hideNew && (
          <div className="hidden md:block">
            <NewMenu folderId={null} onChanged={bumpTree} />
          </div>
        )}
      </div>
    );
}

/** Inline Search icon — import inlined to avoid adding a top-level
 *  dependency on lucide when the rest of the file would otherwise
 *  only use ``NavLink``. */
function DriveSearchIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="7" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}
