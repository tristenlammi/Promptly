import { Apple, CalendarCheck2, CopyPlus, ListPlus, Settings2, Sparkles, Target } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { useAskPage } from "@/components/ask/context";
import { useOwnBar } from "@/components/frame/dockState";
import { IconButton } from "@/components/shared/IconButton";
import type { MenuItem } from "@/components/shared/Menu";
import { PageHeader } from "@/components/shared/PageHeader";
import { useBottomBarInset } from "@/components/shared/ToastViewport";
import type { ItemViewProps } from "@/items/types";
import { addDays, useWidth } from "@/items/ui";
import { useAskedSettings } from "@/settings/asked";

import { AddFood } from "./AddFood";
import { askMacros } from "./ask";
import { useToday } from "./clock";
import { EntrySheet } from "./EntrySheet";
import { Foods } from "./Foods";
import { dayOf, guessSlot, meals } from "./lib";
import { MealSheet, type MealStart } from "./MealSheet";
import { MealsView } from "./MealsView";
import "./page.css";
import { PhotoSheet } from "./PhotoSheet";
import { Progress } from "./Progress";
import { onDay } from "./rows";
import { CopySheet, DaySheet, NumbersSheet } from "./Sheets";
import { SettingsSheet } from "./SettingsSheet";
import { TargetsSheet } from "./TargetsSheet";
import { TodayView } from "./TodayView";
import { Trends } from "./Trends";
import type { MealsData } from "./types";
import { useMacros } from "./useMacros";

type Part = "today" | "meals" | "progress";
type SheetName = "numbers" | "targets" | "copy" | "day" | "settings" | "photo";
type Adding = { tab: "search" | "scan" | "quick"; code?: string } | null;

const PARTS = [
  { value: "today" as const, label: "Today" },
  { value: "meals" as const, label: "Meals" },
  { value: "progress" as const, label: "Progress" },
];
const partOf = (tab: string | null): Part => (tab === "meals" || tab === "progress" ? tab : tab === "trends" || tab === "targets" ? "progress" : "today");

export function MacrosPage(props: ItemViewProps<MealsData>) {
  const { item, isPhone, ask, goTo, doc, shell } = props;
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab");
  const [part, setPartState] = useState<Part>(() => partOf(tab));
  // Behind a page, with an arrow back: all the foods, all the numbers.
  const [behind, setBehind] = useState<"foods" | "trends" | null>(tab === "foods" || tab === "trends" ? tab : null);
  const [sheet, setSheet] = useState<SheetName | null>(tab === "targets" ? "targets" : null);
  const today = useToday();
  const [day, setDay] = useState(today);
  const [row, setRow] = useState<string | null>(null);
  const [adding, setAdding] = useState<Adding>(null);
  const [meal, setMeal] = useState<MealStart | null>(null);
  const [ref, width] = useWidth();
  const macros = useMacros(item, day, today, part === "today" && !behind);
  const askPage = useMemo(() => askMacros(item.fileId), [item.fileId]);
  useAskPage(askPage);
  useAskedSettings(() => setSheet("settings"));

  // Left open overnight, "today" stays today.
  const was = useRef(today);
  useEffect(() => {
    if (was.current !== today) setDay((d) => (d === was.current ? today : d));
    was.current = today;
  }, [today]);

  const setPart = (to: Part) => {
    setBehind(null);
    setPartState(to);
    goTo(to);
  };
  // A link to a part while it's open already (a widget, the Ask panel).
  const seen = useRef(tab);
  useEffect(() => {
    if (seen.current === tab || tab === "ask") return;
    seen.current = tab;
    setPartState(partOf(tab));
    setBehind(tab === "foods" || tab === "trends" ? tab : null);
    if (tab === "targets") setSheet("targets");
  }, [tab]);
  // The widget's "Log food": straight to the box, or to one day.
  useEffect(() => {
    const d = params.get("day");
    if (!d) return;
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) setDay(d > addDays(today, 1) ? today : d);
    setParams((p) => (p.delete("day"), p), { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const data = meals(item.data);
  const wide = !isPhone && width >= 900;
  const boxDown = isPhone && part === "today" && !behind && item.canEdit;
  useOwnBar(boxDown);
  useBottomBarInset(82, boxDown);

  const goDay = (d: string) => {
    setDay(d);
    setPart("today");
  };
  const openDay = dayOf(item.data, day);
  const menu: MenuItem[] = [
    item.canEdit && { label: "Add from the food list", icon: ListPlus, onSelect: () => setAdding({ tab: "search" }) },
    item.canEdit && { label: day === today ? "Same as yesterday" : "Same as another day", icon: CopyPlus, onSelect: () => setSheet("copy") },
    item.canEdit && { label: openDay.note || openDay.complete ? "About this day" : "A note, or the day is done", icon: CalendarCheck2, onSelect: () => setSheet("day") },
    { type: "divider" },
    { label: "Your foods", icon: Apple, onSelect: () => setBehind("foods") },
    { label: "Targets", icon: Target, onSelect: () => setSheet("targets") },
    { label: "Settings", icon: Settings2, onSelect: () => setSheet("settings") },
    ...(shell?.menu.length ? [{ type: "divider" } as MenuItem, ...shell.menu] : []),
  ];
  const mine = doc.is_owner;

  return (
    <div className="mc" ref={ref}>
      <PageHeader
        title={behind === "foods" ? "Your foods" : behind === "trends" ? "All the numbers" : mine ? "Macros" : doc.title}
        onBack={behind ? () => (setBehind(null), (tab === "foods" || tab === "trends") && goTo(part)) : undefined}
        sections={behind ? undefined : PARTS}
        section={part}
        onSection={setPart}
        end={shell && <IconButton label="Ask about your food" icon={Sparkles} active={shell.asking} onClick={shell.toggleAsk} />}
        more={menu}
      />
      {behind === "foods" ? (
        <div className="mc-scroll promptly-scroll">
          <Foods {...props} macros={macros} />
        </div>
      ) : behind === "trends" ? (
        <div className="mc-scroll promptly-scroll">
          <Trends {...props} />
        </div>
      ) : part === "today" ? (
        <TodayView
          item={item}
          macros={macros}
          day={day}
          setDay={setDay}
          today={today}
          wide={wide}
          phone={isPhone}
          ask={ask}
          mine={mine}
          onRow={setRow}
          onPhoto={() => setSheet("photo")}
          onNumbers={() => setSheet("numbers")}
          onMeals={() => setPart("meals")}
          onNote={() => setSheet("day")}
          onTargets={() => setSheet("targets")}
        />
      ) : part === "meals" ? (
        <MealsView item={item} macros={macros} today={today} onOpen={(id) => setMeal({ id })} onNew={() => setMeal({ items: [] })} />
      ) : (
        <Progress item={item} today={today} onDay={goDay} onMore={() => setBehind("trends")} onTargets={() => setSheet("targets")} />
      )}

      <EntrySheet item={item} macros={macros} day={day} today={today} rowKey={row} onClose={() => setRow(null)} onSave={(start) => (setRow(null), setMeal(start))} />
      <MealSheet item={item} macros={macros} today={today} start={meal} onClose={() => setMeal(null)} />
      <NumbersSheet item={item} day={day} today={today} open={sheet === "numbers"} onClose={() => setSheet(null)} onTargets={() => setSheet("targets")} />
      <TargetsSheet item={item} open={sheet === "targets"} onClose={() => setSheet(null)} />
      <CopySheet item={item} macros={macros} day={day} today={today} open={sheet === "copy"} onClose={() => setSheet(null)} />
      <DaySheet item={item} day={day} title={onDay(day, today)} open={sheet === "day"} onClose={() => setSheet(null)} />
      <SettingsSheet item={item} open={sheet === "settings"} onClose={() => setSheet(null)} />
      {sheet === "photo" && (
        <PhotoSheet
          item={item}
          macros={macros}
          day={day}
          today={today}
          onClose={() => setSheet(null)}
          onCode={(code) => {
            setSheet(null);
            setAdding({ tab: "scan", code });
          }}
        />
      )}
      <AddFood open={!!adding} onClose={() => setAdding(null)} item={item} day={day} slot={guessSlot(data.settings.meal_slots)} initialTab={adding?.tab ?? "search"} code={adding?.code} />
    </div>
  );
}
