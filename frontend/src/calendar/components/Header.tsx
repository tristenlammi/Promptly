import { CalendarDays, ChevronLeft, ChevronRight, Keyboard, PenLine, Rss, Search, SlidersHorizontal } from "lucide-react";

import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";
import { PageHeader } from "@/components/shared/PageHeader";

import type { View } from "../model";

/**
 * The top of Calendar: its four views in one switch, the days on show
 * between two arrows, and New event. On a phone the month is the title
 * (a swipe steps through it) and the views lie under it.
 */
export function Header({
  title,
  view,
  onView,
  onPrev,
  onNext,
  onToday,
  onNew,
  onMenu,
  narrow,
  isPhone,
  onSearch,
  searchOpen,
  onQuickAdd,
  onSubscribe,
  onKeys,
  weekLabel = "Week",
}: {
  title: string;
  view: View;
  onView: (v: View) => void;
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  onNew: () => void;
  onMenu: () => void;
  /** No room for the calendars at the side: they're in the menu. */
  narrow: boolean;
  isPhone: boolean;
  onSearch: () => void;
  searchOpen: boolean;
  /** "Lunch with Sam tomorrow 1pm", in one line. */
  onQuickAdd: () => void;
  onSubscribe: () => void;
  onKeys: () => void;
  /** What "week" is called here (a phone shows three days). */
  weekLabel?: string;
}) {
  const days = (
    <div className="flex min-w-0 items-center">
      <IconButton label="Previous" shortcut="P" icon={ChevronLeft} onClick={onPrev} />
      <h2 className="min-w-0 truncate px-1 text-[15px] font-semibold tabular-nums">{title}</h2>
      <IconButton label="Next" shortcut="N" icon={ChevronRight} onClick={onNext} />
      <Button size="sm" onClick={onToday} className="ml-1.5">
        Today
      </Button>
    </div>
  );
  return (
    <>
      <PageHeader
        title={isPhone ? title : "Calendar"}
        sections={[
          { value: "day", label: "Day" },
          { value: "week", label: weekLabel },
          { value: "month", label: "Month" },
          { value: "agenda", label: "Schedule" },
        ]}
        section={view}
        onSection={onView}
        middle={narrow ? undefined : days}
        end={
          <>
            {isPhone && (
              <Button size="sm" onClick={onToday} className="mr-1">
                Today
              </Button>
            )}
            {!isPhone && <IconButton label="Quick add" shortcut="Q" icon={PenLine} onClick={onQuickAdd} />}
            <IconButton label="Search" shortcut="/" icon={Search} active={searchOpen} aria-expanded={searchOpen} data-cal-search-toggle onClick={onSearch} />
          </>
        }
        more={[
          narrow && { label: "Calendars", icon: SlidersHorizontal, onSelect: onMenu },
          isPhone && { label: "Earlier", icon: ChevronLeft, onSelect: onPrev, keepOpen: true },
          isPhone && { label: "Later", icon: ChevronRight, onSelect: onNext, keepOpen: true },
          { label: "Show in your phone's calendar", icon: Rss, onSelect: onSubscribe },
          !isPhone && { label: "Keyboard shortcuts", icon: Keyboard, hint: "?", onSelect: onKeys },
        ]}
        action={{ label: "New event", icon: isPhone ? undefined : CalendarDays, onClick: isPhone ? onQuickAdd : onNew }}
      />
      {narrow && !isPhone && <div className="flex flex-none px-3 pb-2">{days}</div>}
    </>
  );
}
