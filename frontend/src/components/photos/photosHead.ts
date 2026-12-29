import { useEffect, type ComponentProps } from "react";
import { create } from "zustand";

import type { PageHeader } from "@/components/shared/PageHeader";

type Head = Pick<ComponentProps<typeof PageHeader>, "action" | "more">;

/** What the open part adds to Photos' own top. ``action: null``: no button now (while picking photos). */
export type PhotosHead = { action?: Head["action"] | null; more?: Head["more"] };

export const usePhotosHeadStore = create<{ head: PhotosHead }>(() => ({ head: {} }));

/** The open part's main button and menu rows, in the top that ``PhotosShell`` draws. */
export function usePhotosHead(head: PhotosHead, deps: unknown[]) {
  useEffect(() => {
    usePhotosHeadStore.setState({ head });
    return () => usePhotosHeadStore.setState({ head: {} });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
