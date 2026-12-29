import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Play, Settings2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { studyApi, studyError, type Minutes, type Subject } from "@/api/study";
import { familyApi } from "@/api/studySheets";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { IconButton } from "@/components/shared/IconButton";
import { PageHeader } from "@/components/shared/PageHeader";
import { Segmented } from "@/components/shared/Segmented";
import { Skeleton } from "@/components/shared/Skeleton";
import { useIsMobile } from "@/hooks/useIsMobile";
import { toast } from "@/store/toastStore";

import { useStudyAsk } from "../ask";
import { PhotoDialog } from "../homework/PhotoDialog";
import { ProgressLine, Thinking, Trouble } from "../ui/bits";
import { Art } from "./Art";
import { LearnBox } from "./LearnBox";
import { NewSubject } from "./NewSubject";
import { StudySettings } from "./Settings";
import { inFront, nextOf, questions, under, weekWords } from "./words";
import "../study.css";

/*
 * Study opens on today's lesson: pick 5, 10 or 20 minutes and press Start.
 * Everything else is quiet beside it.
 */

const FRONT = "promptly.study.front";
const readFront = () => {
  try {
    return window.localStorage.getItem(FRONT);
  } catch {
    return null;
  }
};

export const pathOf = (s: Pick<Subject, "id" | "kind">) => (s.kind === "sheet" ? `/study/sheet/${s.id}` : `/study/${s.id}`);

export function HomePage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const phone = useIsMobile(899);
  const q = useQuery({
    queryKey: ["study", "subjects"],
    queryFn: studyApi.home,
    refetchInterval: (x) => (x.state.data?.subjects.some((s) => s.status === "building") ? 2500 : false),
  });
  const family = useQuery({ queryKey: ["study", "family"], queryFn: familyApi.get, staleTime: 5 * 60_000 });
  const [front, setFront] = useState(readFront);
  // ``/study/new?title=…&about=…``: from the report, a notification, another app.
  const asked = location.pathname.endsWith("/new");
  const [learn, setLearn] = useState<{ title: string; about?: string } | null>(asked ? { title: params.get("title")?.slice(0, 200) ?? "", about: params.get("about")?.slice(0, 4000) ?? undefined } : null);
  const [photo, setPhoto] = useState(params.get("photo") === "1");
  const [settings, setSettings] = useState(params.get("open") === "settings");
  const [away, setAway] = useState(false);

  const all = useMemo(() => q.data?.subjects ?? [], [q.data]);
  const live = all.filter((s) => !s.archived);
  const put = all.filter((s) => s.archived);
  const hero = inFront(all, front);
  // Finished homework steps back by itself; it can still be opened from here for a while.
  const rows = live.filter((s) => s !== hero && !(s.kind === "sheet" && !s.sheet?.left && s.status !== "building" && !s.due_count && old(s)));
  useStudyAsk(hero ? { id: hero.id, name: hero.title } : null);

  const bring = (id: string) => {
    setFront(id);
    try {
      window.localStorage.setItem(FRONT, id);
    } catch {
      // Only for now, then.
    }
    document.querySelector(".sh-page")?.scrollTo?.({ top: 0, behavior: "smooth" });
  };
  const closeNew = () => {
    setLearn(null);
    if (asked) navigate("/study", { replace: true });
  };
  const box = <LearnBox onLearn={(title) => setLearn({ title })} onPhoto={() => setPhoto(true)} autoFocus={!phone && !!q.data && !live.length} placeholder={q.data && !live.length ? "Type anything" : undefined} />;
  const stats = q.data?.stats;
  return (
    <div className="study flex h-full min-h-0 flex-1 flex-col">
      <PageHeader title="Study" more={[{ label: "How you study", icon: Settings2, onSelect: () => setSettings(true) }, put.length > 0 && { label: `Put away (${put.length})`, onSelect: () => setAway(true) }]} />
      <div className="s-wide sh-page min-h-0 flex-1 overflow-y-auto">
        {q.isLoading ? (
          <div className="sh">
            <Skeleton className="h-[520px] w-full !rounded-[28px]" />
            <div className="sh-side">
              <Skeleton className="h-14 w-full !rounded-[28px]" />
              <Skeleton className="h-36 w-full rounded-2xl" />
            </div>
          </div>
        ) : q.isError ? (
          <Trouble text={studyError(q.error).message} onRetry={() => void q.refetch()} />
        ) : !live.length ? (
          <First onLearn={(title) => setLearn({ title })} box={phone ? null : box} onPhoto={() => setPhoto(true)} />
        ) : (
          <div className="sh">
            {hero ? <Hero key={hero.id} s={hero} minutes={q.data!.prefs.minutes} /> : <Quiet list={live} />}
            <div className="sh-side">
              {!phone && box}
              {rows.length > 0 && (
                <ul>
                  {rows.map((s) => (
                    <li key={s.id} className="sh-row" data-testid="study-row">
                      <Link to={pathOf(s)}>
                        <b>{s.title}</b>
                        <small>{under(s)}</small>
                      </Link>
                      {nextOf(s) && <IconButton label={`Put ${s.title} in front`} icon={Play} onClick={() => bring(s.id)} />}
                    </li>
                  ))}
                </ul>
              )}
              {stats && stats.total > 0 && (
                <div className="sh-week" role="img" aria-label={weekWords(stats.days)}>
                  {stats.days.map((d, i) => (
                    <i key={i} data-y={d ? "" : undefined} />
                  ))}
                  <span>{weekWords(stats.days)}</span>
                </div>
              )}
              {family.data?.from.map((f) => (
                <div key={f.id} className="rounded-2xl border border-[var(--border)] px-5 py-4">
                  <p className="font-semibold">{f.name}, this week</p>
                  <p className="mt-0.5 text-[15px] text-[var(--text-muted)]">{f.line || "Nothing new yet."}</p>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      {phone && q.data && <div className="sh-low">{box}</div>}
      <NewSubject open={!!learn} onClose={closeNew} title={learn?.title ?? ""} about={learn?.about} prefs={q.data?.prefs} />
      <PhotoDialog open={photo} onClose={() => setPhoto(false)} />
      {q.data && <StudySettings open={settings} onClose={() => setSettings(false)} prefs={q.data.prefs} />}
      <PutAway open={away} onClose={() => setAway(false)} list={put} />
    </div>
  );
}

const old = (s: Subject) => Date.now() - new Date(s.updated_at).getTime() > 36 * 3600_000;

function Hero({ s, minutes: first }: { s: Subject; minutes: Minutes }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [minutes, setMinutes] = useState<Minutes>(first);
  const [busy, setBusy] = useState(false);
  useEffect(() => setMinutes(first), [first]);
  const next = nextOf(s);
  const start = async () => {
    setBusy(true);
    try {
      const se = next?.kind === "review" ? await studyApi.startReview(s.id) : await studyApi.startSession(s.id, { minutes });
      navigate(`/study/${s.id}/learn/${se.id}`);
    } catch (e) {
      toast.error(studyError(e).message);
      void qc.invalidateQueries({ queryKey: ["study"] });
      setBusy(false);
    }
  };
  const course = (
    <Link to={pathOf(s)} className="sh-crs">
      <span className="truncate">{s.title}</span>
      <ChevronRight className="h-[17px] w-[17px] shrink-0" aria-hidden />
    </Link>
  );
  const left = s.sheet?.left ?? 0;
  return (
    <section className="sh-hero" aria-label="Today" data-testid="study-hero">
      <div className="sh-art" aria-hidden>
        <Art kind={s.kind === "sheet" ? "sheet" : (s.next_concept?.art ?? "")} />
      </div>
      {s.status === "building" ? (
        <div className="sh-body">
          <h2>{s.title}</h2>
          <Thinking label={under(s)} />
          <ProgressLine value={s.build.progress / 100} label="Getting it ready" />
          <Button size="lg" block onClick={() => navigate(pathOf(s))}>
            Have a look
          </Button>
        </div>
      ) : next?.kind === "sheet" ? (
        <div className="sh-body">
          <span className="text-[var(--text-muted)]">Homework</span>
          <h2 className="!mt-[-10px]">{left === s.sheet?.total ? s.title : `${questions(left)} to go`}</h2>
          <Button variant="primary" size="lg" block onClick={() => navigate(pathOf(s))} data-testid="study-start">
            {left === s.sheet?.total ? "Start" : "Carry on"}
          </Button>
        </div>
      ) : next?.kind === "review" ? (
        <div className="sh-body">
          {course}
          <h2>{s.due_count === 1 ? "One quick question" : `${s.due_count} quick questions`}</h2>
          <p className="-mt-2 text-[var(--text-muted)]">To see if it stayed with you.</p>
          <Button variant="primary" size="lg" block loading={busy} onClick={() => void start()} data-testid="study-start">
            Start
          </Button>
        </div>
      ) : (
        <div className="sh-body">
          {course}
          <h2>{next?.title}</h2>
          <Segmented<string>
            className="w-full"
            label="How long?"
            value={String(minutes)}
            onChange={(v) => setMinutes(Number(v) as Minutes)}
            options={[5, 10, 20].map((n) => ({ value: String(n), label: `${n} min`, name: `${n} minutes` }))}
          />
          <Button variant="primary" size="lg" block loading={busy} onClick={() => void start()} data-testid="study-start">
            {s.next_concept?.started ? "Carry on" : "Start"}
          </Button>
        </div>
      )}
    </section>
  );
}

/** Everything is learned, or needs looking at: nothing to start today. */
function Quiet({ list }: { list: Subject[] }) {
  const stuck = list.find((s) => s.status === "failed");
  return (
    <section className="sh-hero" aria-label="Today">
      <div className="sh-art" aria-hidden>
        <Art kind="" />
      </div>
      <div className="sh-body">
        <h2>{stuck ? `${stuck.title} needs another go` : "Nothing waiting today"}</h2>
        <p className="-mt-1 text-[var(--text-muted)]">{stuck ? "It couldn't be made ready. Open it and try again." : "What you've learned comes back by itself, one question at a time. Fancy something new?"}</p>
        {stuck && (
          <Link to={pathOf(stuck)} className="ui-btn" data-variant="primary" data-size="lg" data-block="">
            Open it
          </Link>
        )}
      </div>
    </section>
  );
}

const IDEAS = ["How tides work", "Spanish for a trip", "Fractions", "Chords on the guitar", "How the internet works"];

function First({ onLearn, onPhoto, box }: { onLearn: (title: string) => void; onPhoto: () => void; box: React.ReactNode }) {
  return (
    <div className="mx-auto grid max-w-[560px] justify-items-center gap-6 px-5 pb-36 pt-[7vh] text-center" data-testid="study-first">
      <div className="h-[170px] w-full max-w-[360px]" aria-hidden>
        <Art kind="" />
      </div>
      <div className="grid gap-2">
        <h2 className="text-[30px] font-semibold leading-tight tracking-[-0.02em]">What do you want to learn?</h2>
        <p className="text-[17px] text-[var(--text-muted)]">Anything at all, a few minutes at a time. Or take a photo of your homework, and we'll do it together.</p>
      </div>
      {box && <div className="w-full text-left">{box}</div>}
      <div className="flex flex-wrap justify-center gap-2">
        {IDEAS.map((x) => (
          <Button key={x} onClick={() => onLearn(x)}>
            {x}
          </Button>
        ))}
        <Button onClick={onPhoto}>Help with homework</Button>
      </div>
    </div>
  );
}

function PutAway({ open, onClose, list }: { open: boolean; onClose: () => void; list: Subject[] }) {
  const qc = useQueryClient();
  const back = async (s: Subject) => {
    try {
      await studyApi.patch(s.id, { archived: false });
      void qc.invalidateQueries({ queryKey: ["study"] });
      if (list.length === 1) onClose();
    } catch (e) {
      toast.error(studyError(e).message);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Put away" description="Out of sight, with everything you learned still in it.">
      <ul>
        {list.map((s) => (
          <li key={s.id} className="sh-row">
            <Link to={pathOf(s)}>
              <b>{s.title}</b>
              <small>{under(s)}</small>
            </Link>
            <Button onClick={() => void back(s)}>Bring back</Button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
