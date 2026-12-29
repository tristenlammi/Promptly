import { useEffect, useRef, useState } from "react";

import { chatApi } from "@/api/chat";
import { filesApi, type FileSearchHit } from "@/api/files";
import { todayApi, type EverydaySearch } from "@/api/today";
import { togetherApi, type FoundPage } from "@/api/together";
import type { ConversationSearchHit } from "@/api/types";
import { workspacesApi, type WorkspaceSearchHit } from "@/api/workspaces";
import { apiErrorMessage } from "@/utils/apiError";

import type { DateRange } from "./dates";

/**
 * Everything of yours that matches: chats, files, workspaces, calendar,
 * people, tasks, notes, mail, tags, and Porch posts you can see. Each comes
 * when it is there; what was found for the letters before stays until then.
 *
 * Not Rooms messages (they stay in their room) and never the Passwords vault
 * (nothing here can read it).
 */
export interface Found {
  chats: ConversationSearchHit[];
  files: FileSearchHit[];
  spaces: { workspace_id: string; workspace_title: string; hits: WorkspaceSearchHit[] }[];
  day: EverydaySearch | null;
  pages: FoundPage[];
}

const NOTHING: Found = { chats: [], files: [], spaces: [], day: null, pages: [] };
const WAIT_MS = 180;

export function useFound(query: string, dates: DateRange | null) {
  const [found, setFound] = useState<Found>(NOTHING);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const turn = useRef(0);
  const q = query.trim();

  useEffect(() => {
    const mine = ++turn.current;
    setError(null);
    if (!q && !dates) {
      setFound(NOTHING);
      setBusy(false);
      return;
    }
    setBusy(true);
    const stop = new AbortController();
    const wide = q.length >= 2 && !dates;
    if (!wide) setFound((f) => ({ ...NOTHING, chats: f.chats }));
    const timer = window.setTimeout(() => {
      const put = (part: Partial<Found>) => {
        if (mine === turn.current) setFound((f) => ({ ...f, ...part }));
      };
      // One that fails leaves its place empty; the others still show.
      const ask = <K extends keyof Found>(key: K, load: Promise<Found[K]>) => load.then((r) => put({ [key]: r } as Partial<Found>)).catch(() => put({ [key]: NOTHING[key] } as Partial<Found>));
      const all: Promise<unknown>[] = [
        chatApi
          .search(q, 30, { start: dates?.start ?? undefined, end: dates?.end ?? undefined })
          .then((chats) => put({ chats }))
          .catch((e) => {
            put({ chats: [] });
            if (mine === turn.current) setError(apiErrorMessage(e, "Couldn't look through your chats."));
          }),
      ];
      if (wide) {
        all.push(
          ask("day", todayApi.search(q, stop.signal)),
          ask("pages", togetherApi.find(q, stop.signal)),
          ask("spaces", workspacesApi.searchAll(q, stop.signal).then((r) => r.groups)),
          ask("files", filesApi.search(q, "mine", 8, true).then((r) => r.hits)),
        );
      }
      void Promise.all(all).then(() => {
        if (mine === turn.current) setBusy(false);
      });
    }, WAIT_MS);
    return () => {
      window.clearTimeout(timer);
      stop.abort();
    };
  }, [q, dates]);

  return { found, busy, error };
}
