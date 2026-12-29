import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Printer } from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { studyApi, studyError, type Capstone, type Report } from "@/api/study";
import { Button } from "@/components/shared/Button";
import { PageHeader } from "@/components/shared/PageHeader";
import { Skeleton } from "@/components/shared/Skeleton";
import { safeHref } from "@/items/ui";
import { toast } from "@/store/toastStore";

import { useStudyAsk } from "../ask";
import { Trouble } from "../ui/bits";
import "../study.css";

/*
 * What I've learned (``/study/:subjectId/report``): what you now know, what is
 * worth another look, the tasks, and what could come next. Worked out from
 * how it went each time it is opened. It prints cleanly.
 */

const capWords = (c: Capstone | null): string => {
  if (!c) return "Still to come";
  const met = `${c.met} of ${c.points} points`;
  return c.status === "passed" ? `Done, ${met}` : c.status === "closed" ? met : `Another go to come, ${met} so far`;
};

export function ReportPage() {
  const { subjectId = "" } = useParams();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ["study", "report", subjectId], queryFn: () => studyApi.report(subjectId), staleTime: 5_000 });
  const r = q.data;
  useStudyAsk(r ? { id: r.subject.id, name: r.subject.title } : null);
  return (
    <div className="study study-report flex h-full min-h-0 flex-1 flex-col">
      <div className="print:hidden">
        <PageHeader title="What I've learned" onBack={() => navigate(`/study/${subjectId}`)} backLabel="Back to the course" more={r ? [{ label: "Print", icon: Printer, onSelect: () => window.print() }] : undefined} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto print:overflow-visible">
        {q.isLoading ? (
          <div className="mx-auto max-w-[640px] px-5 py-4">
            <Skeleton className="h-80 w-full rounded-2xl" />
          </div>
        ) : q.isError || !r ? (
          <Trouble text={studyError(q.error).message} onRetry={() => void q.refetch()} />
        ) : (
          <Body r={r} />
        )}
      </div>
    </div>
  );
}

function Part({ title, children, testid }: { title: string; children: React.ReactNode; testid?: string }) {
  return (
    <section className="print:break-inside-avoid" data-testid={testid}>
      <h2 className="mb-2 text-[19px] font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Body({ r }: { r: Report }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  const s = r.subject;
  const solid = r.units.filter((u) => u.solid.length);
  const tasks = [...r.units.map((u) => ({ id: u.id, title: u.title, cap: u.capstone })), { id: "final", title: "Everything together", cap: r.capstone }].filter((x) => x.cap);
  const suggest = async () => {
    setAsking(true);
    try {
      await studyApi.suggestNext(s.id);
      await qc.invalidateQueries({ queryKey: ["study", "report", s.id] });
    } catch (e) {
      toast.error(studyError(e).message);
    } finally {
      setAsking(false);
    }
  };
  return (
    <div className="mx-auto grid max-w-[640px] gap-9 px-5 pb-16 pt-2" data-testid="study-report" data-finished={r.finished}>
      <header>
        <h1 className="text-[30px] font-semibold leading-tight tracking-[-0.015em]">{s.title}</h1>
        <p className="mt-1.5 text-[var(--text-muted)]">
          {r.finished ? "Finished. " : ""}
          {s.progress.done} of {r.totals.concepts} learned, in {r.totals.lessons} {r.totals.lessons === 1 ? "lesson" : "lessons"}.
        </p>
      </header>
      <Part title="What you know">
        {!solid.length ? (
          <p className="text-[var(--text-muted)]">It fills in as you go.</p>
        ) : (
          <div className="grid gap-5">
            {solid.map((u) => (
              <div key={u.id}>
                <h3 className="text-[15px] text-[var(--text-muted)]">{u.title}</h3>
                <ul>
                  {u.solid.map((c) => (
                    <li key={c.id} className="flex gap-3 py-1.5">
                      <Check className="mt-0.5 h-5 w-5 shrink-0 text-[var(--success)]" aria-hidden />
                      <span>
                        {c.title}
                        {c.state === "known" && <span className="text-[var(--text-muted)]">, you knew this already</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </Part>
      {r.shaky.length > 0 && (
        <Part title="Worth another look" testid="study-report-shaky">
          <ul>
            {r.shaky.map((c) => (
              <li key={c.id} className="py-1.5">
                {c.title}
                <span className="block text-[15px] text-[var(--text-muted)]">{c.why}</span>
              </li>
            ))}
          </ul>
        </Part>
      )}
      {r.added.length > 0 && (
        <Part title="Small steps put in for you">
          <ul>
            {r.added.map((c) => (
              <li key={c.id} className="py-1.5">
                {c.title}
                {(c.reason || c.for) && <span className="block text-[15px] text-[var(--text-muted)]">{c.reason || `Before ${c.for}`}</span>}
              </li>
            ))}
          </ul>
        </Part>
      )}
      {tasks.length > 0 && (
        <Part title="Bigger tasks">
          <ul>
            {tasks.map((t) => (
              <li key={t.id} className="flex flex-wrap justify-between gap-x-4 py-1.5">
                <span>{t.title}</span>
                <span className="text-[15px] text-[var(--text-muted)]">{capWords(t.cap)}</span>
              </li>
            ))}
          </ul>
        </Part>
      )}
      {(r.finished || r.next.length > 0) && (
        <Part title="What could come next" testid="study-report-next">
          {r.next.length ? (
            <ul>
              {r.next.map((n) => (
                <li key={n.title} className="flex items-center gap-4 border-t border-[var(--border)] py-3">
                  <span className="min-w-0 flex-1">
                    <span className="font-semibold">{n.title}</span>
                    <span className="block text-[15px] text-[var(--text-muted)]">{n.why}</span>
                  </span>
                  <Button className="print:hidden" onClick={() => navigate(`/study/new?title=${encodeURIComponent(n.title)}`)}>
                    Start
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <Button className="print:hidden" onClick={() => void suggest()} loading={asking}>
              Ask your teacher
            </Button>
          )}
        </Part>
      )}
      {r.sources.length > 0 && (
        <Part title="Taught from">
          <ol className="grid gap-1.5 text-[15px]">
            {r.sources.map((x) => (
              <li key={x.n}>
                {x.url ? (
                  <a href={safeHref(x.url)} target="_blank" rel="noreferrer noopener" className="break-words underline decoration-[var(--highlight)] underline-offset-2">
                    {x.title || x.url}
                  </a>
                ) : (
                  x.title
                )}
              </li>
            ))}
          </ol>
        </Part>
      )}
    </div>
  );
}
