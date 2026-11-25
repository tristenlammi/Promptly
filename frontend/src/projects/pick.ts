import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { projectsApi, type Folder, type KnownFolder } from "@/api/projects";
import { apiErrorMessage } from "@/utils/apiError";

/**
 * Choosing a folder on a computer, from a page.
 *
 * The folder window opens on the computer, and whoever is there may take a
 * long time over it. So nothing here waits on one long request: the pick is
 * started, and then the server is asked every two seconds what has become
 * of it. The server takes a folder the computer names later as the answer
 * (for fifteen minutes), so a slow choice still lands here.
 *
 * Also gives the folders already chosen on that computer, so one picked
 * earlier can be used without opening the window again.
 */
export interface FolderPick {
  /** The window is open on the computer and this page is watching for the choice. */
  waiting: boolean;
  /** The request to open it is on its way. */
  starting: boolean;
  /** How long it has been open, in whole minutes. */
  minutes: number;
  error: string | null;
  known: KnownFolder[];
  start: () => void;
  cancel: () => void;
}

export function useFolderPick(computerId: string, online: boolean, onPicked: (folder: Folder) => void): FolderPick {
  const qc = useQueryClient();
  const key = ["projects", "pick", computerId];
  const foldersKey = ["projects", "folders", computerId];
  // Whether this page is the one watching a pick (one that ended before the page opened is nobody's news).
  const [watching, setWatching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picked = useRef(onPicked);
  picked.current = onPicked;

  const state = useQuery({
    queryKey: key,
    queryFn: () => projectsApi.pickState(computerId),
    enabled: !!computerId,
    refetchInterval: (q) => (q.state.data?.state === "waiting" ? 2000 : false),
    retry: false,
  });
  const known = useQuery({ queryKey: foldersKey, queryFn: () => projectsApi.folders(computerId), enabled: !!computerId && online, refetchInterval: 5000, retry: false });

  // Another computer was chosen: its pick is its own.
  useEffect(() => {
    setWatching(false);
    setError(null);
  }, [computerId]);

  const now = state.data;
  useEffect(() => {
    if (!now) return;
    // A window left open earlier (the page was reloaded) is watched again.
    if (now.state === "waiting") {
      if (!watching) setWatching(true);
      return;
    }
    if (!watching) return;
    setWatching(false);
    void qc.invalidateQueries({ queryKey: ["projects", "folders", computerId] });
    if (now.state === "picked" && now.folder) picked.current(now.folder);
    else if (now.state !== "cancelled" && now.state !== "none") setError(now.error ?? "No folder was chosen. Try again.");
  }, [now, watching, computerId, qc]);

  const start = useMutation({
    mutationFn: () => projectsApi.pickFolder(computerId),
    onMutate: () => setError(null),
    onSuccess: (got) => {
      if (got.picked) {
        picked.current(got.folder);
        void qc.invalidateQueries({ queryKey: foldersKey });
        return;
      }
      if (!got.waiting) return; // the window was closed there without a choice
      setWatching(true);
      qc.setQueryData(key, { state: "waiting", seconds: 0 });
      void qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => setError(apiErrorMessage(e, "The folder window couldn't be opened on that computer. Try again.")),
  });
  const cancel = useMutation({
    mutationFn: () => projectsApi.cancelPick(computerId),
    onSettled: () => {
      setWatching(false);
      // Said here first, so the "still waiting" box doesn't come back for the moment the server takes to say it.
      qc.setQueryData(key, { state: "cancelled" });
      void qc.invalidateQueries({ queryKey: key });
    },
  });

  return {
    waiting: watching && now?.state === "waiting",
    starting: start.isPending,
    minutes: Math.floor((now?.seconds ?? 0) / 60),
    error,
    known: known.data ?? [],
    start: () => start.mutate(),
    cancel: () => cancel.mutate(),
  };
}
