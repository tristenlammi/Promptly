import type { ComponentProps } from "react";

import { PageHeader } from "@/components/shared/PageHeader";
import { useIsMobile } from "@/hooks/useIsMobile";
import { VoicePill } from "@/rtc/ui/VoicePill";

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
  const phone = useIsMobile();
  return (
    <>
      {phone && <VoicePill />}
      <PageHeader<V>
        {...head}
        end={
          <>
            {end}
            <FilesTopNavSearch />
          </>
        }
      />
      <DriveSubNav hideNew={hideNew} />
    </>
  );
}
