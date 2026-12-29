import { Settings2, Sparkles } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { useAskPage } from "@/components/ask/context";
import { IconButton } from "@/components/shared/IconButton";
import type { MenuItem } from "@/components/shared/Menu";
import { PageHeader } from "@/components/shared/PageHeader";
import type { ItemViewProps } from "@/items/types";
import { useWidth } from "@/items/ui";
import { toast } from "@/store/toastStore";

import { Activity, type Kind } from "./Activity";
import { askWorkout } from "./ask";
import { useWorkoutCtx } from "./ctx";
import { begin } from "./days";
import { Finish } from "./Finish";
import { Gym } from "./Gym";
import { HowTo } from "./HowTo";
import { LiftSheet } from "./LiftSheet";
import { anythingDone, endOf, finish, reopen, workoutOf } from "./live";
import "./page.css";
import { PlacesSheet } from "./Places";
import { PlansSheet } from "./PlansSheet";
import { PlanView } from "./PlanView";
import { ProgressView } from "./ProgressView";
import { MAX_WORKOUTS } from "./science";
import { SessionSheet, type Target } from "./SessionSheet";
import { SettingsSheet } from "./Settings";
import { TodayView } from "./TodayView";
import type { PlannedSession, Routine, Workout, WorkoutData } from "./types";
import { nowISO, stopRest, useKept } from "./useGym";
import { WorkoutSheet } from "./WorkoutSheet";

type Section = "today" | "plan" | "progress";
type Sheet = "settings" | "places" | "plans" | null;

/**
 * Workout. Three places: today, the plan, and how it's going; and the gym,
 * which takes the whole page while you train (``?gym=1``, so going back puts
 * the workout aside). Old links keep working: ``?tab=history`` is part of
 * Progress, ``?tab=settings`` opens the settings.
 */
export function WorkoutPage({ item, isPhone, ask, doc, shell }: ItemViewProps<WorkoutData>) {
  const { data, canEdit, update } = item;
  const ctx = useWorkoutCtx(item);
  useKept(item);
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { state } = useLocation() as { state: { gym?: boolean } | null };
  const [ref, width] = useWidth();
  const tab = params.get("tab");
  const section: Section = tab === "plan" ? "plan" : tab === "progress" || tab === "history" ? "progress" : "today";
  const gym = params.has("gym") && canEdit;
  const ended = params.get("done");

  const [sheet, setSheet] = useState<Sheet>(tab === "settings" ? "settings" : params.has("choose") ? "plans" : null);
  const [kind, setKind] = useState<Kind | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [workout, setWorkout] = useState<string | null>(null);
  const [lift, setLift] = useState<string | null>(null);
  const [how, setHow] = useState<string | null>(null);
  const [was, setWas] = useState<Workout | null>(null);

  const go = useCallback(
    (fn: (p: URLSearchParams) => void, opts: { replace?: boolean; state?: unknown } = {}) =>
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          fn(next);
          return next;
        },
        { replace: opts.replace ?? true, state: opts.state },
      ),
    [setParams],
  );
  const show = (s: Section) =>
    go((p) => {
      if (s === "today") p.delete("tab");
      else p.set("tab", s);
    });
  // The settings were a part of their own once; and the first questions lead
  // straight to the plans.
  const choose = params.has("choose");
  useEffect(() => {
    if (tab !== "settings" && !choose) return;
    setSheet(choose ? "plans" : "settings");
    go((p) => p.delete(choose ? "choose" : "tab"));
  }, [choose, go, tab]);

  const enter = () => go((p) => p.set("gym", "1"), { replace: false, state: { gym: true } });
  // Back where they came from, so the phone's own Back doesn't lead in again.
  const leave = () => {
    if (state?.gym) navigate(-1);
    else
      go((p) => {
        p.delete("gym");
        p.delete("done");
      });
  };
  const start = (what: { session?: PlannedSession; routine?: Routine }) => {
    setTarget(null);
    setWorkout(null);
    begin(item, ctx, what);
    enter();
  };
  const end = () => {
    const w = data.active;
    if (!w) return leave();
    if (!anythingDone(w)) {
      toast.info("Nothing is done yet. It waits here for you.", { action: { label: "Throw it away", onClick: () => drop(w) } });
      return;
    }
    if (data.workouts.length >= MAX_WORKOUTS) return void toast.error("This file is full. Move older workouts to a file of their own first: it's in the menu at the top.");
    const snapshot = structuredClone(w);
    const at = endOf(w, nowISO());
    stopRest(w.id);
    setWas(snapshot);
    update((d) => {
      if (workoutOf(d, snapshot.id)) finish(d, snapshot.id, at);
    });
    go(
      (p) => {
        p.delete("gym");
        p.set("done", snapshot.id);
      },
      { state },
    );
  };
  const drop = (w: Workout | null = data.active) => {
    if (w) {
      const kept = structuredClone(w);
      stopRest(w.id);
      update((d) => void (d.active?.id === kept.id && (d.active = null)));
      toast.success("Not today, then. The plan stays as it was.", { action: { label: "Undo", onClick: () => update((d) => void (d.active ??= structuredClone(kept))) } });
    }
    leave();
  };
  const goOn = () => {
    const back = was ?? data.workouts.find((x) => x.id === ended);
    if (!back) return leave();
    update((d) => reopen(d, { ...back, rest_until: null, rest_total_s: null }));
    go(
      (p) => {
        p.delete("done");
        p.set("gym", "1");
      },
      { state },
    );
  };

  // Finished, or thrown away, on another device: no use standing here.
  const mine = useRef<string | null>(null);
  useEffect(() => {
    if (!gym) return void (mine.current = null);
    if (data.active) return void (mine.current = data.active.id);
    const id = mine.current;
    if (!id) return;
    mine.current = null;
    stopRest(id);
    const there = data.workouts.some((w) => w.id === id);
    go(
      (p) => {
        p.delete("gym");
        if (there) p.set("done", id);
      },
      { state },
    );
  }, [data.active, data.workouts, go, gym, state]);

  useAskPage(useMemo(() => askWorkout(item.fileId, data), [item.fileId, data]));

  // One box around whatever is shown, so its width is known from the start.
  const boxed = (what: ReactNode) => (
    <div ref={ref} className="h-full">
      {what}
    </div>
  );
  if (gym) return boxed(<Gym item={item} ctx={ctx} isPhone={isPhone || width < 760} onLeave={leave} onFinish={end} onDrop={() => drop()} onAsk={shell?.toggleAsk} asking={shell?.asking} />);
  if (ended && data.workouts.some((w) => w.id === ended)) return boxed(<Finish item={item} ctx={ctx} id={ended} onDone={leave} onReopen={goOn} />);

  const wide = !isPhone && width >= 860;
  const menu: MenuItem[] = [canEdit && { label: "Settings", icon: Settings2, onSelect: () => setSheet("settings") }, ...(shell?.menu.length ? [{ type: "divider" } as MenuItem, ...shell.menu] : [])];
  return boxed(
    <div className="flex h-full flex-col">
      <PageHeader
        title={doc.is_owner ? "Workout" : doc.title}
        sections={[
          { value: "today", label: "Today" },
          { value: "plan", label: "Plan" },
          { value: "progress", label: "Progress" },
        ]}
        section={section}
        onSection={show}
        end={shell && <IconButton label="Ask the coach" icon={Sparkles} active={shell.asking} onClick={shell.toggleAsk} />}
        more={menu}
      />
      <div className="wk-scroll" key={section}>
        <div className="wk-page" data-wide={wide || undefined}>
          {section === "today" && (
            <TodayView
              item={item}
              ctx={ctx}
              isPhone={isPhone}
              wide={wide}
              onStart={(session) => start({ session })}
              onFly={enter}
              onBack={enter}
              onActivity={setKind}
              onPlaces={() => setSheet("places")}
              onSession={(id) => setTarget({ kind: "session", id })}
              onWorkout={setWorkout}
              onExercise={setHow}
              onPlan={() => setSheet("plans")}
            />
          )}
          {section === "plan" && <PlanView item={item} ctx={ctx} wide={wide} onOpen={setTarget} onWorkout={setWorkout} onChoose={() => setSheet("plans")} onSettings={() => setSheet("settings")} onAsk={(t) => ask(t, { send: false })} />}
          {section === "progress" && <ProgressView item={item} ctx={ctx} wide={wide} onLift={setLift} onWorkout={setWorkout} onStart={() => (data.active ? enter() : show("today"))} />}
        </div>
      </div>

      <Activity kind={kind} onClose={() => setKind(null)} item={item} ctx={ctx} also="" />
      <SessionSheet target={target} onClose={() => setTarget(null)} item={item} ctx={ctx} onStart={start} onOpen={setTarget} />
      <LiftSheet id={workout ? null : lift} onClose={() => setLift(null)} data={data} ctx={ctx} onWorkout={setWorkout} onAsk={(t) => (setLift(null), ask(t))} />
      <WorkoutSheet id={workout} onClose={() => setWorkout(null)} item={item} ctx={ctx} onAgain={(routine) => start({ routine })} />
      <HowTo open={!!how} onClose={() => setHow(null)} ex={ctx.lib.get(how ?? "bench_press")} ctx={ctx} s={data.settings} />
      <PlansSheet open={sheet === "plans"} onClose={() => setSheet(null)} item={item} ctx={ctx} onAsk={() => ask("Make me a plan for the coming weeks: ", { send: false })} />
      <PlacesSheet open={sheet === "places"} onClose={() => setSheet(null)} item={item} ctx={ctx} />
      <SettingsSheet open={sheet === "settings"} onClose={() => setSheet(null)} item={item} ctx={ctx} onPlaces={() => setSheet("places")} />
    </div>,
  );
}
