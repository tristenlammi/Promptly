import { useIsMobile } from "@/hooks/useIsMobile";
import { useFilesShellStore } from "@/store/filesShellStore";
import { cn } from "@/utils/cn";

import { FilesMenuButton, FilesPhoneTabs } from "./FilesShell";
import { NewMenu } from "./NewMenu";
import { StorageUsageIndicator } from "./StorageUsageIndicator";

/**
 * Under a Files page's name where there is no room for the rail beside it
 * (below 1024 px): the Files menu, New and how full it is; on a phone the
 * parts of Files.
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
