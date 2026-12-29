import type { ComponentProps } from "react";

import { Chip } from "@/components/shared/Chip";
import { PageHeader } from "@/components/shared/PageHeader";
import { useIsMobile } from "@/hooks/useIsMobile";

import { DriveSubNav } from "./DriveSubNav";
import { FilesTopNavSearch } from "./FilesTopNavSearch";

/** The top of every Files page: its name, the search, and where there is no room for the rail, the parts of Files. */
export function FilesHead<V extends string = string>({
  hideNew,
  end,
  ...head
}: ComponentProps<typeof PageHeader<V>> & {
  /** The page shows its own New, which knows the folder. */
  hideNew?: boolean;
}) {
  // On a phone the switch is for the parts of Files; a page's own parts are
  // small words under it, not a second switch.
  const words = useIsMobile() ? head.sections : undefined;
  return (
    <>
      <PageHeader<V>
        {...head}
        sections={words ? undefined : head.sections}
        end={
          <>
            {end}
            <FilesTopNavSearch />
          </>
        }
      />
      <DriveSubNav hideNew={hideNew} />
      {words && (
        <div role="group" aria-label={typeof head.title === "string" ? head.title : undefined} className="flex gap-2 px-4 pb-2">
          {words.map((s) => (
            <Chip key={s.value} active={s.value === head.section} onClick={() => head.onSection?.(s.value)}>
              {s.label}
            </Chip>
          ))}
        </div>
      )}
    </>
  );
}
