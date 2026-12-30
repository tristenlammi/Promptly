/**
 * Pictures and files on their way into a message. They start going up the
 * moment they're chosen, and a message can be sent before they're there: it
 * goes when they are. Without reception a file is tried again with it.
 */
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import { roomsApi, tooBigForRooms, type Attachment, type RoomUploadPolicy } from "@/api/rooms";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { canGoLater } from "./actions";
import { keepLocal } from "./localPics";
import type { LocalFile } from "./store";

/** Until the server has said what it allows. */
const MAX_FILE = 50 * 1024 * 1024;

export interface Upload extends LocalFile {
  key: string;
  file: File;
  progress: number;
  att: Attachment | null;
  /** The server said no to this one. */
  error: string | null;
  abort: AbortController;
  /** The file on the server: waits for it, or tries once more. */
  get: () => Promise<Attachment>;
}

let tidied = false;

export function useUploads(roomId: string) {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const { data: policy } = useQuery({ queryKey: ["rooms", "upload-policy"], queryFn: roomsApi.uploadPolicy, staleTime: 10 * 60_000 });
  const live = useRef(uploads);
  live.current = uploads;

  // Big files left half-sent by a closed page: clear them out, once.
  useEffect(() => {
    if (tidied) return;
    tidied = true;
    void import("@/lib/tusUpload").then((m) => m.discardStaleRoomUploads()).catch(() => undefined);
  }, []);

  const change = useCallback((key: string, part: Partial<Upload>) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, ...part } : x))), []);

  const add = useCallback(
    (files: File[]) => {
      const most = policy?.max_bytes ?? MAX_FILE;
      for (const file of files) {
        if (file.size > most) {
          toast.error(tooBigForRooms(file.name, most));
          continue;
        }
        const up = start(roomId, file, policy, change);
        setUploads((u) => [...u, up]);
      }
    },
    [roomId, policy, change],
  );

  // They go up for one room: another one chosen (the same person at another
  // app) means again from the start.
  const upFor = useRef(roomId);
  useEffect(() => {
    if (upFor.current === roomId) return;
    upFor.current = roomId;
    const was = live.current;
    if (!was.length) return;
    for (const u of was) {
      u.abort.abort();
      if (u.url) URL.revokeObjectURL(u.url);
    }
    setUploads([]);
    add(was.filter((u) => !u.error).map((u) => u.file));
  }, [roomId, add]);

  const remove = useCallback((key: string) => {
    setUploads((u) => {
      const x = u.find((y) => y.key === key);
      x?.abort.abort();
      if (x?.url) URL.revokeObjectURL(x.url);
      return u.filter((y) => y.key !== key);
    });
  }, []);

  /** They belong to a message now: it takes care of them. */
  const handOver = useCallback((): Upload[] => {
    const all = live.current.filter((u) => !u.error);
    live.current = [];
    setUploads([]);
    return all;
  }, []);

  // Leaving the chat drops what was never sent.
  useEffect(
    () => () => {
      for (const u of live.current) {
        u.abort.abort();
        if (u.url) URL.revokeObjectURL(u.url);
      }
    },
    [],
  );

  return { uploads, add, remove, handOver };
}

function start(roomId: string, file: File, policy: RoomUploadPolicy | undefined, change: (key: string, part: Partial<Upload>) => void): Upload {
  const key = `${Date.now()}-${Math.random()}`;
  const abort = new AbortController();
  const picture = file.type.startsWith("image/");
  const url = picture || file.type.startsWith("video/") ? URL.createObjectURL(file) : null;
  let going: Promise<Attachment> | null = null;
  const get = () => {
    going ??= roomsApi.upload(roomId, file, (progress) => change(key, { progress }), abort.signal, policy).then(
      (att) => {
        // Shown from here for as long as the page is open.
        if (url && picture) keepLocal(att.id, url);
        change(key, { att, progress: 1 });
        return att;
      },
      (err) => {
        going = null;
        if (!abort.signal.aborted && !canGoLater(err)) change(key, { error: apiErrorMessage(err, "This one couldn't be sent.") });
        throw err;
      },
    );
    return going;
  };
  get().catch(() => undefined);
  if (url && picture) {
    const img = new Image();
    img.onload = () => img.naturalHeight && change(key, { ratio: img.naturalWidth / img.naturalHeight });
    img.src = url;
  }
  return { key, file, name: file.name, mime: file.type, size: file.size, url, progress: 0, att: null, error: null, abort, get };
}
