import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArrowUp, Check, FileText, Gift, Link2, NotebookPen, Pencil, Plus, ScrollText, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { studyApi, studyError, type Concept, type Level, type Source, type SubjectFull } from "@/api/study";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { Dialog } from "@/components/shared/Dialog";
import { IconButton } from "@/components/shared/IconButton";
import { PageHeader } from "@/components/shared/PageHeader";
import { promptText } from "@/components/shared/PromptDialog";
import { Segmented } from "@/components/shared/Segmented";
import { Skeleton } from "@/components/shared/Skeleton";
import { safeHref } from "@/items/ui";
import { toast } from "@/store/toastStore";
import { cn } from "@/utils/cn";

import { useStudyAsk } from "../ask";
import { ProgressLine, Thinking, Trouble } from "../ui/bits";
import { Give } from "./Give";
import { asMaterial, MaterialDialog, type Thing } from "./material";
import { fresh, gone, rowState, rowWords, type RowState } from "./plan";
import "../study.css";

/* A course: where it's going, the plan with the next thing marked, and beside
   it a box to say what you want more or less of. */

const rest = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

export function CoursePage() {
  const { subjectId = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const key = ["study", "subject", subjectId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => studyApi.subject(subjectId),
    retry: 1,
    // While the plan is made, and until the first lesson is written.
    refetchInterval: (x) => {
      const d = x.state.data;
      if (!d) return false;
      if (d.status === "building") return 1800;
      return !d.last_studied_at && d.next_concept && !d.next_concept.ready && Date.now() - new Date(d.created_at).getTime() < 6 * 60_000 ? 4000 : false;
    },
  });
  const s = q.data;
  const [open, setOpen] = useState<string | null>(null);
  const [glow, setGlow] = useState<string[]>([]);
  const [leaving, setLeaving] = useState<string[]>([]);
  const [wish, setWish] = useState("");
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [adding, setAdding] = useState(false);
  const [giving, setGiving] = useState(false);
  const [level, setLevel] = useState(false);
  useStudyAsk(s ? { id: s.id, name: s.title } : null);
  useEffect(() => {
    if (s?.kind === "sheet") navigate(`/study/sheet/${s.id}`, { replace: true });
  }, [s?.kind, s?.id, navigate]);

  const put = async (v: SubjectFull) => {
    const before = qc.getQueryData<SubjectFull>(key);
    if (before) {
      const out = gone(before, v);
      if (out.length) {
        setLeaving(out);
        await rest(380);
        setLeaving([]);
      }
      setGlow(fresh(before, v));
    }
    qc.setQueryData(key, v);
    void qc.invalidateQueries({ queryKey: ["study", "subjects"] });
  };
  const act = async (what: string, f: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(what);
    try {
      await f();
    } catch (e) {
      toast.error(studyError(e).message);
      void q.refetch();
    } finally {
      setBusy("");
    }
  };
  const start = (concept?: string, testOut = false) =>
    act(`${concept ?? "go"}${testOut}`, async () => {
      const se = await studyApi.startSession(subjectId, concept ? { concept_id: concept, test_out: testOut } : {});
      navigate(`/study/${subjectId}/learn/${se.id}`);
    });
  const change = async () => {
    const w = wish.trim();
    if (w.length < 2 || changing) return;
    setChanging(true);
    setNote(null);
    try {
      const out = await studyApi.changePlan(subjectId, w);
      setWish("");
      await put(out.subject);
      setNote(out.say);
    } catch (e) {
      setNote(studyError(e).message);
    } finally {
      setChanging(false);
    }
  };
  const undo = () =>
    act("undo", async () => {
      await put(await studyApi.undoPlan(subjectId));
      setNote(null);
    });
  const away = (archived: boolean) =>
    act("away", async () => {
      await studyApi.patch(subjectId, { archived });
      void qc.invalidateQueries({ queryKey: ["study"] });
      if (!archived) return;
      navigate("/study");
      toast.success("Put away. You'll find it under the dots.", {
        action: { label: "Undo", onClick: () => void studyApi.patch(subjectId, { archived: false }).then(() => qc.invalidateQueries({ queryKey: ["study"] })) },
      });
    });
  const remove = () =>
    act("delete", async () => {
      if (!(await confirm({ title: "Delete this course?", message: "It goes to the Trash, where it stays for 30 days.", confirmLabel: "Delete", danger: true }))) return;
      await studyApi.remove(subjectId);
      void qc.invalidateQueries({ queryKey: ["study"] });
      navigate("/study", { replace: true });
    });

  const ready = s && s.status !== "building" && s.status !== "failed";
  return (
    <div className="study flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={s?.title ?? "Course"}
        onBack={() => navigate("/study")}
        backLabel="Back to Study"
        more={
          s
            ? [
                ready && { label: "What I've learned", icon: ScrollText, onSelect: () => navigate(`/study/${s.id}/report`) },
                ready && { label: "Give a copy", icon: Gift, onSelect: () => setGiving(true) },
                { type: "divider" },
                {
                  label: "Rename",
                  icon: Pencil,
                  onSelect: () =>
                    void promptText({ title: "Rename", label: "Name", initialValue: s.title, confirmLabel: "Save" }).then((t) => {
                      if (t?.trim() && t.trim() !== s.title) void act("rename", async () => qc.setQueryData(key, await studyApi.patch(s.id, { title: t.trim().slice(0, 200) })));
                    }),
                },
                ready && { label: "Who is learning", onSelect: () => setLevel(true) },
                ready && { label: s.archived ? "Bring back" : "Put away", icon: Archive, onSelect: () => void away(!s.archived) },
                { type: "divider" },
                { label: "Delete", icon: Trash2, danger: true, onSelect: () => void remove() },
              ]
            : undefined
        }
      />
      <div className="s-wide min-h-0 flex-1 overflow-y-auto">
        {q.isLoading ? (
          <div className="sv">
            <Skeleton className="h-[460px] w-full rounded-2xl" />
          </div>
        ) : q.isError || !s ? (
          <Trouble text={q.error ? studyError(q.error).message : "This course isn't here any more."} onRetry={() => void q.refetch()} />
        ) : s.status === "building" ? (
          <Making s={s} />
        ) : s.status === "failed" ? (
          <Trouble
            text={s.build.error || "The plan couldn't be made just now."}
            action={
              <Button variant="primary" loading={busy === "retry"} onClick={() => void act("retry", async () => { await studyApi.retry(s.id); await q.refetch(); })}>
                Try again
              </Button>
            }
          />
        ) : (
          <div className="sv" data-testid="study-course">
            <div className="min-w-0">
              <Lead s={s} busy={busy === "gofalse"} onStart={() => void start()} />
              {s.units.map((u, i) => (
                <section key={u.id} className="sv-ch study-in" style={{ animationDelay: `${Math.min(i, 6) * 70}ms` }}>
                  <h2>{u.title}</h2>
                  {u.planned ? (
                    <ul>
                      {u.concepts.map((c, j) => (
                        <Row
                          key={c.id}
                          c={c}
                          state={rowState(s, c)}
                          open={open === c.id}
                          onOpen={() => setOpen(open === c.id ? null : c.id)}
                          onStart={() => void start(c.id)}
                          onKnow={() => void start(c.id, true)}
                          busy={busy.startsWith(c.id)}
                          fresh={glow.includes(c.id)}
                          leaving={leaving.includes(c.id)}
                          come={!s.last_studied_at ? i * 5 + j : -1}
                        />
                      ))}
                    </ul>
                  ) : (
                    <p className="py-2 text-[15px] text-[var(--text-muted)]">{u.summary || "Planned when you get there, from how it's going."}</p>
                  )}
                </section>
              ))}
            </div>
            <aside className="sv-aside">
              <div className="grid gap-3">
                <form
                  className="sh-ask"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void change();
                  }}
                >
                  <input aria-label="Change the plan" placeholder="More of this, less of that" value={wish} maxLength={600} enterKeyHint="send" autoComplete="off" onChange={(e) => setWish(e.target.value)} data-testid="study-wish" />
                  <button type="submit" aria-label="Change the plan" disabled={wish.trim().length < 2 || changing} className={cn("ui-ib !h-11 !w-11 transition-opacity", wish.trim() ? "!bg-[var(--accent)] !text-[var(--on-accent)]" : "opacity-0")}>
                    <ArrowUp className="h-5 w-5" aria-hidden />
                  </button>
                </form>
                {changing ? (
                  <div className="sv-note">
                    <Thinking label="Looking at your plan" />
                  </div>
                ) : note || s.can_undo ? (
                  <div className="sv-note study-in" role="status" data-testid="study-plan-note">
                    <p>{note ?? s.can_undo?.say}</p>
                    {s.can_undo && (
                      <Button variant="ghost" className="justify-self-start !px-0" loading={busy === "undo"} onClick={() => void undo()}>
                        Undo
                      </Button>
                    )}
                  </div>
                ) : s.likes.length ? (
                  <p className="px-5 text-[15px] text-[var(--text-muted)]">Remembered: {s.likes.join(", ")}</p>
                ) : null}
              </div>
              <div>
                <h2 className="text-[15px] font-semibold">Taught from</h2>
                <ul>
                  {s.sources.map((x) => (
                    <From key={x.n} x={x} busy={busy === `src${x.n}`} onRemove={x.kind === "web" ? undefined : () => void act(`src${x.n}`, async () => put(await studyApi.removeMaterial(s.id, x.n)))} />
                  ))}
                </ul>
                {!s.sources.length && <p className="py-1 text-[15px] text-[var(--text-muted)]">What your teacher knows. Add your own book or worksheet and it goes by that.</p>}
                <Button variant="ghost" className="!-ml-2 !px-2" leftIcon={<Plus className="h-[18px] w-[18px]" />} onClick={() => setAdding(true)} data-testid="study-add-material">
                  Add a file, a page or a link
                </Button>
              </div>
            </aside>
          </div>
        )}
      </div>
      {s && (
        <>
          <MaterialDialog
            open={adding}
            onClose={() => setAdding(false)}
            busy={busy === "add"}
            onAdd={(t: Thing[]) =>
              void act("add", async () => {
                const out = await studyApi.addMaterial(s.id, asMaterial(t));
                await put(out.subject);
                setAdding(false);
                const bad = out.added.filter((x) => !x.read);
                if (bad.length) toast.error(`${bad[0].title} couldn't be read. ${bad[0].note}`);
                else toast.success("Read. Your next lessons use it.");
              })
            }
          />
          <Give open={giving} onClose={() => setGiving(false)} s={s} />
          <Dialog
            open={level}
            onClose={() => setLevel(false)}
            title="Who is learning?"
            description="For this course. The next lesson is written for them."
            footer={
              <Button variant="primary" onClick={() => setLevel(false)}>
                Done
              </Button>
            }
          >
            <Segmented<Level>
              className="w-full"
              label="Who is learning?"
              value={s.level}
              onChange={(v) => void act("level", async () => qc.setQueryData(key, await studyApi.patch(s.id, { level: v })))}
              options={[
                { value: "child", label: "A child" },
                { value: "teen", label: "A teenager" },
                { value: "adult", label: "An adult" },
              ]}
            />
          </Dialog>
        </>
      )}
    </div>
  );
}

function Lead({ s, onStart, busy }: { s: SubjectFull; onStart: () => void; busy: boolean }) {
  const first = !s.last_studied_at;
  const next = s.next_capstone?.title ?? s.next_concept?.title;
  return (
    <div className="grid justify-items-start gap-5 pb-2">
      {s.summary && <p className="sv-lead">{s.summary}</p>}
      {next && s.status === "active" ? (
        <Button variant="primary" size="lg" loading={busy} onClick={onStart} className="max-w-full" data-testid="study-go">
          {first ? "Start the first lesson" : s.active_session ? "Carry on" : "Start the next lesson"}
        </Button>
      ) : (
        s.status === "complete" && <p className="font-semibold">You've learned all of it.</p>
      )}
    </div>
  );
}

function Row({ c, state, open, onOpen, onStart, onKnow, busy, fresh, leaving, come }: { c: Concept; state: RowState; open: boolean; onOpen: () => void; onStart: () => void; onKnow: () => void; busy: boolean; fresh: boolean; leaving: boolean; come: number }) {
  const id = `c${c.id}`;
  return (
    <li className="sv-it" data-s={state} data-new={fresh ? "" : undefined} data-bye={leaving ? "" : undefined} data-open={open ? "" : undefined} style={come >= 0 ? { animation: `study-in 0.45s var(--st-glide) ${Math.min(come, 16) * 60}ms both` } : undefined} data-testid="study-idea">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={onOpen}>
        <span className="mark" aria-hidden>
          {state === "done" ? <Check className="h-5 w-5" strokeWidth={2.4} /> : <u />}
        </span>
        <b>{c.title}</b>
        <span className="sr-only">{state === "done" ? "Learned" : state === "later" ? "Later" : ""}</span>
        {state === "now" && <small>Up next</small>}
      </button>
      <div className="more" id={id} {...(!open ? { inert: "" as unknown as boolean } : {})}>
        <div>
          <p>{rowWords(c, state)}</p>
          <div className="flex flex-wrap gap-2 pb-3">
            <Button loading={busy} onClick={onStart}>
              {state === "done" ? "Go over it" : c.steps_done > 0 ? "Carry on" : "Start"}
            </Button>
            {state !== "done" && (
              <Button variant="ghost" disabled={busy} onClick={onKnow}>
                I know this
              </Button>
            )}
          </div>
        </div>
      </div>
    </li>
  );
}

function From({ x, onRemove, busy }: { x: Source; onRemove?: () => void; busy: boolean }) {
  const Icon = x.kind === "file" ? FileText : x.kind === "note" ? NotebookPen : Link2;
  const to = x.kind === "note" && x.note_id ? `/notes/n/${x.note_id}` : x.kind === "file" && x.file_id ? `/files/f/${x.file_id}` : null;
  const sub = !x.read ? x.note || "This couldn't be read" : x.pages ? `${x.pages} pages, all read` : x.note;
  const body = (
    <>
      <Icon className="h-[18px] w-[18px] shrink-0 text-[var(--text-muted)]" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{x.title || x.url}</span>
        {sub && <span className="block text-sm text-[var(--text-muted)]">{sub}</span>}
      </span>
    </>
  );
  const cls = "flex min-h-[52px] min-w-0 flex-1 items-center gap-2.5 rounded-lg";
  return (
    <li className="flex items-center" data-testid="study-source">
      {to ? (
        <Link to={to} className={cls}>
          {body}
        </Link>
      ) : x.url ? (
        <a href={safeHref(x.url)} target="_blank" rel="noreferrer noopener" className={cls}>
          {body}
        </a>
      ) : (
        <span className={cls}>{body}</span>
      )}
      {onRemove && <IconButton label={`Stop teaching from ${x.title}`} icon={X} disabled={busy} onClick={onRemove} />}
    </li>
  );
}

const DOING: Record<string, string> = { queued: "Getting started", sources: "Reading up on it", plan: "Making your plan" };

/** The plan is being made; it takes a few seconds, and says so if it takes more. */
function Making({ s }: { s: SubjectFull }) {
  const [slow, setSlow] = useState(false);
  const qc = useQueryClient();
  const at = useRef(s.build.progress);
  at.current = s.build.progress;
  useEffect(() => {
    setSlow(false);
    const t = window.setTimeout(() => setSlow(true), 90_000);
    return () => window.clearTimeout(t);
  }, [s.build.progress, s.build.stage]);
  return (
    <div className="mx-auto grid max-w-[440px] justify-items-center gap-6 px-6 pt-[14vh] text-center" data-testid="study-making">
      <Thinking label={DOING[s.build.stage ?? ""] ?? "Making your plan"} className="!text-[19px] !text-[var(--text)]" />
      <div className="w-full">
        <ProgressLine value={s.build.progress / 100} label="Making your plan" />
      </div>
      <p className="text-[15px] text-[var(--text-muted)]">The first lesson comes first. You can close this, it goes on.</p>
      {slow && (
        <Button
          onClick={() =>
            void studyApi
              .retry(s.id)
              .then(() => qc.invalidateQueries({ queryKey: ["study"] }))
              .catch((e) => toast.error(studyError(e).message))
          }
        >
          This takes too long. Start it again
        </Button>
      )}
    </div>
  );
}
