import { useQueryClient } from "@tanstack/react-query";
import { Camera, Images, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { filesApi } from "@/api/files";
import { studyError } from "@/api/study";
import { sheetsApi } from "@/api/studySheets";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { TextArea } from "@/components/shared/Field";
import { apiErrorMessage } from "@/utils/apiError";

const MOST = 4;

interface Shot {
  file: File;
  url: string;
}

/** Homework: a photo of the sheet, or its questions typed in. ``onPhotos``
 *  takes the uploaded pictures instead of starting a new sheet. */
export function PhotoDialog({ open, onClose, onPhotos }: { open: boolean; onClose: () => void; onPhotos?: (ids: string[]) => Promise<void> }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const camera = useRef<HTMLInputElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  const [shots, setShots] = useState<Shot[]>([]);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const touch = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;

  useEffect(() => {
    if (open) {
      setShots([]);
      setTyping(false);
      setText("");
      setError(null);
    }
  }, [open]);
  const all = useRef<Shot[]>([]);
  all.current = shots;
  useEffect(() => () => all.current.forEach((s) => URL.revokeObjectURL(s.url)), []);

  const add = (list: FileList | null) => {
    setError(null);
    const more = Array.from(list ?? []).filter((f) => f.type.startsWith("image/") || /\.(heic|heif)$/i.test(f.name));
    if (list?.length && !more.length) return setError("That isn't a picture. Take a photo of the page, or pick one.");
    setShots((was) => [...was, ...more.map((file) => ({ file, url: URL.createObjectURL(file) }))].slice(0, MOST));
  };
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const ids: string[] = [];
      if (!typing)
        for (const s of shots) {
          try {
            ids.push((await filesApi.upload("mine", s.file, null, "chat")).id);
          } catch (e) {
            setError(apiErrorMessage(e, "The photo couldn't be sent. Try again."));
            return;
          }
        }
      if (onPhotos && !typing) await onPhotos(ids);
      else {
        const sheet = await sheetsApi.create(typing ? { text: text.trim() } : { file_ids: ids });
        navigate(`/study/sheet/${sheet.id}`);
      }
      void qc.invalidateQueries({ queryKey: ["study"] });
      onClose();
    } catch (e) {
      setError(studyError(e).message);
    } finally {
      setBusy(false);
    }
  };
  const inputs = (["camera", "pick"] as const).map((k) => (
    <input
      key={k}
      ref={k === "camera" ? camera : pick}
      type="file"
      accept="image/*"
      hidden
      multiple={k === "pick"}
      capture={k === "camera" ? "environment" : undefined}
      data-testid={`study-photo-${k}`}
      onChange={(e) => {
        add(e.target.files);
        e.target.value = "";
      }}
    />
  ));
  const ready = typing ? text.trim().length > 2 : shots.length > 0;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={typing ? "Type your homework" : "A photo of your homework"}
      description={typing ? "One question on each line." : "The whole page, flat and in good light. It's fine if some is already filled in."}
      footer={
        <Button variant="primary" size="lg" block disabled={!ready} loading={busy} onClick={() => void go()} data-testid="study-photo-go">
          {busy ? "Sending" : typing ? "Go" : "Find the questions"}
        </Button>
      }
    >
      {inputs}
      <div className="grid gap-4">
        {typing ? (
          <TextArea value={text} rows={7} onChange={(e) => setText(e.target.value.slice(0, 8000))} aria-label="Your homework questions" placeholder={"1/2 + 1/4 =\n1/3 + 1/6 ="} />
        ) : (
          <>
            {shots.length > 0 && (
              <ul className="grid grid-cols-2 gap-3">
                {shots.map((s, i) => (
                  <li key={s.url} className="study-in relative overflow-hidden rounded-2xl bg-[var(--surface-1)]">
                    <img src={s.url} alt={`Page ${i + 1}`} className="aspect-[3/4] w-full object-cover" />
                    <button type="button" aria-label={`Leave out page ${i + 1}`} onClick={() => setShots(shots.filter((x) => x !== s))} className="ui-ib absolute right-2 top-2 !bg-[var(--surface)] shadow-[var(--shadow-sm)]">
                      <X className="h-[18px] w-[18px]" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {shots.length < MOST && (
              <div className="grid gap-2">
                {touch && (
                  <button type="button" className="sg !grid-cols-[28px_1fr] items-center !gap-3" onClick={() => camera.current?.click()}>
                    <Camera className="h-6 w-6 text-[var(--text-muted)]" aria-hidden />
                    <b>{shots.length ? "Take another page" : "Take a photo"}</b>
                  </button>
                )}
                <button type="button" className="sg !grid-cols-[28px_1fr] items-center !gap-3" onClick={() => pick.current?.click()}>
                  <Images className="h-6 w-6 text-[var(--text-muted)]" aria-hidden />
                  <b>{shots.length ? "Add another picture" : "Pick a picture"}</b>
                </button>
              </div>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="text-[15px]">
            {error}
          </p>
        )}
        {!onPhotos && (
          <Button variant="ghost" className="justify-self-start !px-2" onClick={() => setTyping(!typing)}>
            {typing ? "Take a photo instead" : "Type the questions instead"}
          </Button>
        )}
      </div>
    </Dialog>
  );
}
