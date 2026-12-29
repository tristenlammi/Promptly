import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, ChevronRight, Image as ImageIcon, Pencil, Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { filesApi } from "@/api/files";
import { studyApi, studyError } from "@/api/study";
import { sheetsApi, type HomeworkSheet, type SheetQuestion } from "@/api/studySheets";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { TextArea } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { PageHeader } from "@/components/shared/PageHeader";
import { Skeleton } from "@/components/shared/Skeleton";
import { toast } from "@/store/toastStore";

import { useStudyAsk } from "../ask";
import { Thinking, Trouble } from "../ui/bits";
import { Md } from "../ui/Md";
import { PhotoDialog } from "./PhotoDialog";
import "../study.css";

/* A sheet of homework: what was found on it, how to go about it, and the
   sheet itself with a tick behind everything that's done. */

export const sheetKey = (id: string) => ["study", "sheet", id];
const count = (n: number) => (["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"][n] ?? String(n));

export function SheetPage() {
  const { sheetId = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: sheetKey(sheetId), queryFn: () => sheetsApi.get(sheetId), refetchInterval: (x) => (x.state.data?.reading ? 1800 : false), retry: 1 });
  const s = q.data;
  const [again, setAgain] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [photo, setPhoto] = useState(false);
  const [busy, setBusy] = useState<"" | "with_me" | "check" | "teach">("");
  useStudyAsk(s ? { id: s.id, name: s.title || "Homework" } : null);

  const put = (v: HomeworkSheet) => {
    qc.setQueryData(sheetKey(sheetId), v);
    void qc.invalidateQueries({ queryKey: ["study", "subjects"] });
  };
  const go = (id: string) => navigate(`/study/sheet/${sheetId}/${id}`);
  const next = s?.questions.find((x) => !x.done);
  const choose = async (mode: "with_me" | "check" | "teach") => {
    setBusy(mode);
    try {
      if (mode === "teach") return navigate(`/study/${(await sheetsApi.teach(sheetId)).subject_id}`);
      put(mode === "check" ? await sheetsApi.check(sheetId) : await sheetsApi.edit(sheetId, { mode }));
      if (mode === "with_me" && next) go(next.id);
    } catch (e) {
      toast.error(studyError(e).message);
    } finally {
      setBusy("");
    }
  };
  const remove = async () => {
    try {
      await studyApi.remove(sheetId);
      void qc.invalidateQueries({ queryKey: ["study"] });
      navigate("/study", { replace: true });
      toast.success("It's in the Trash for 30 days.");
    } catch (e) {
      toast.error(studyError(e).message);
    }
  };
  const written = s?.questions.some((x) => x.written && !x.done) ?? false;
  const fresh = !!s && !s.mode && !s.questions.some((x) => x.tries.length || (x.done && x.done !== "own"));
  const isNew = fresh && s.questions.length > 0;
  return (
    <div className="study flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title="Homework"
        onBack={() => navigate("/study")}
        backLabel="Back to Study"
        more={
          s && !s.reading
            ? [
                s.photos.length > 0 && { label: "See the photo", icon: ImageIcon, onSelect: () => setPhoto(true) },
                { label: "Take the picture again", icon: Camera, onSelect: () => setAgain(true) },
                { label: "Fix the questions", icon: Pencil, onSelect: () => setFixing(true) },
                { type: "divider" },
                { label: "Delete", icon: Trash2, danger: true, onSelect: () => void remove() },
              ]
            : undefined
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-[560px] gap-5 px-5 pb-16 pt-1">
          {q.isLoading ? (
            <Skeleton className="h-80 w-full rounded-lg" />
          ) : q.isError || !s ? (
            <Trouble text={q.error ? studyError(q.error).message : "That sheet isn't there any more."} onRetry={() => void q.refetch()} />
          ) : s.reading ? (
            <Reading photo={s.photos[0]} />
          ) : !s.questions.length ? (
            <Trouble
              text={s.error || "I couldn't find any questions on that picture."}
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button variant="primary" onClick={() => setAgain(true)}>
                    Take the picture again
                  </Button>
                  <Button onClick={() => setFixing(true)}>Type the questions</Button>
                </div>
              }
            />
          ) : (
            <>
              {isNew && (
                <div className="study-in grid gap-4">
                  <h2 className="text-[23px] font-semibold leading-tight">
                    {count(s.questions.length)} {s.questions.length === 1 ? "question" : "questions"}
                    {s.title ? ` on ${s.title.charAt(0).toLowerCase()}${s.title.slice(1)}` : ""}. What would help?
                  </h2>
                  <div className="grid gap-2.5">
                    <Big title="Work through it with me" words="Hints and small steps, never just the answer" busy={busy === "with_me"} onClick={() => void choose("with_me")} testid="study-with-me" />
                    {written && <Big title="Check what I've written" words="Shows which ones to look at again" busy={busy === "check"} onClick={() => void choose("check")} testid="study-check-written" />}
                    <Big title="Teach me this properly" words="A short course, using this sheet" busy={busy === "teach"} onClick={() => void choose("teach")} testid="study-teach" />
                  </div>
                </div>
              )}
              <Paper s={s} onOpen={go} />
              {!isNew && (
                <div className="grid justify-items-center gap-3 text-center">
                  {next ? (
                    <Button variant="primary" size="lg" className="min-w-[220px]" onClick={() => go(next.id)} data-testid="study-next-question">
                      {s.questions.some((x) => x.done) ? `On to number ${next.number}` : `Help me with number ${next.number}`}
                    </Button>
                  ) : (
                    <>
                      <p className="study-in text-[19px] font-semibold">That's the whole sheet.</p>
                      <Button variant="primary" size="lg" className="min-w-[180px]" onClick={() => navigate("/study")}>
                        Done
                      </Button>
                    </>
                  )}
                  {written && (
                    <Button variant="ghost" loading={busy === "check"} onClick={() => void choose("check")}>
                      Check what I've written
                    </Button>
                  )}
                  {s.course ? (
                    <Link to={`/study/${s.course}`} className="ui-btn" data-variant="ghost">
                      Open the course on this
                    </Link>
                  ) : (
                    !next && (
                      <Button variant="ghost" loading={busy === "teach"} onClick={() => void choose("teach")}>
                        Teach me this properly
                      </Button>
                    )
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {s && (
        <>
          <PhotoDialog
            open={again}
            onClose={() => setAgain(false)}
            onPhotos={async (ids) => put(await sheetsApi.photo(sheetId, ids))}
          />
          <Fix open={fixing} onClose={() => setFixing(false)} s={s} onSaved={put} />
          <Dialog open={photo} onClose={() => setPhoto(false)} label="Your photo" size="lg">
            <div className="grid gap-4">
              {s.photos.map((id, i) => (
                <img key={id} src={filesApi.thumbnailUrl(id)} alt={`Page ${i + 1} of your homework`} className="w-full rounded-xl" />
              ))}
            </div>
          </Dialog>
        </>
      )}
    </div>
  );
}

function Big({ title, words, onClick, busy, testid }: { title: string; words: string; onClick: () => void; busy: boolean; testid: string }) {
  return (
    <button type="button" className="sg" onClick={onClick} disabled={busy} aria-busy={busy || undefined} data-testid={testid}>
      <b>{title}</b>
      <small>{busy ? "One moment" : words}</small>
    </button>
  );
}

function Reading({ photo }: { photo?: string }) {
  return (
    <div className="grid justify-items-center gap-5 pt-8 text-center">
      {photo && (
        <div className="sp-reading">
          <img src={filesApi.thumbnailUrl(photo)} alt="" />
        </div>
      )}
      <Thinking label="Finding the questions" />
      <p className="text-[15px] text-[var(--text-muted)]">You can close this. It goes on, and waits for you here.</p>
    </div>
  );
}

function Paper({ s, onOpen }: { s: HomeworkSheet; onOpen: (id: string) => void }) {
  return (
    <div className="sp-paper" data-testid="study-paper">
      {s.title && <h3>{s.title}</h3>}
      <ol>
        {s.questions.map((q) => (
          <li key={q.id}>
            <button type="button" onClick={() => onOpen(q.id)} aria-label={`Number ${q.number}: ${q.text}${q.done ? ". Done" : q.checked ? `. ${q.checked.say}` : ""}`}>
              <span className="n">{q.number}</span>
              <span className="min-w-0 flex-1">
                <Md text={q.text} line />
                <Wrote q={q} />
                {q.checked && !q.done && <span className="say">{q.checked.say || "Have another look at this one."}</span>}
                {q.unclear && !q.done && <span className="say">Hard to read. Is this what it says?</span>}
              </span>
              {q.done ? (
                <svg viewBox="0 0 24 24" className="tick study-tick" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              ) : (
                <ChevronRight className="go" aria-hidden />
              )}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** What stands on the paper in their own hand. */
function Wrote({ q }: { q: SheetQuestion }) {
  const text = q.done === "alone" ? (q.tries.find((t) => t.outcome === "correct")?.text ?? q.written) : q.done === "shown" ? q.shown?.answer : q.written;
  return text ? <span className="wrote">{text.length > 90 ? `${text.slice(0, 90)}…` : text}</span> : null;
}

/** Putting right what was read: the words of each question, and leaving one out. */
function Fix({ open, onClose, s, onSaved }: { open: boolean; onClose: () => void; s: HomeworkSheet; onSaved: (s: HomeworkSheet) => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Is this what it says?" label="Fix the questions" size="lg">
      {open && <FixForm key={s.id} s={s} onClose={onClose} onSaved={onSaved} />}
    </Dialog>
  );
}

function FixForm({ s, onClose, onSaved }: { s: HomeworkSheet; onClose: () => void; onSaved: (s: HomeworkSheet) => void }) {
  const [rows, setRows] = useState(() => (s.questions.length ? s.questions.map((q) => ({ key: q.id, id: q.id as string | undefined, text: q.text })) : [{ key: "new0", id: undefined as string | undefined, text: "" }]));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      onSaved(await sheetsApi.edit(s.id, { questions: rows.filter((r) => r.text.trim()).map((r) => ({ ...(r.id ? { id: r.id } : {}), text: r.text.trim() })) }));
      onClose();
    } catch (e) {
      toast.error(studyError(e).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-3">
      {rows.map((r, i) => (
        <div key={r.key} className="flex items-start gap-1">
          <TextArea rows={2} className="min-w-0 flex-1" aria-label={`Question ${i + 1}`} value={r.text} onChange={(e) => setRows(rows.map((x) => (x === r ? { ...r, text: e.target.value.slice(0, 2000) } : x)))} />
          <IconButton label={`Leave out question ${i + 1}`} icon={X} onClick={() => setRows(rows.filter((x) => x !== r))} />
        </div>
      ))}
      <Button variant="ghost" className="justify-self-start !px-2" leftIcon={<Plus className="h-4 w-4" />} onClick={() => setRows([...rows, { key: `new${Date.now()}`, id: undefined, text: "" }])}>
        Add a question
      </Button>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" onClick={() => void save()} loading={busy} disabled={!rows.some((r) => r.text.trim())}>
          Save
        </Button>
      </div>
    </div>
  );
}
