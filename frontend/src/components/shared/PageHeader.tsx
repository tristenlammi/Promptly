import { ArrowLeft, Plus } from "lucide-react";
import { createContext, useContext, type ComponentType, type ReactNode } from "react";

import { BoardButton, useHasBoardButton } from "@/components/frame/BoardButton";
import { useIsMobile } from "@/hooks/useIsMobile";
import { cn } from "@/utils/cn";

import { Button } from "./Button";
import { IconButton } from "./IconButton";
import { MenuButton, type MenuItem } from "./Menu";
import { Segmented, type Segment } from "./Segmented";

/** Set by ``ListDetail`` on a phone: a header in the detail shows Back by itself. */
export const BackContext = createContext<(() => void) | null>(null);

/**
 * THE top of a page: its name, its parts in one grey switch, and one orange
 * button for the main thing. The same height and place in every app.
 *
 *   <PageHeader title="Calendar"
 *     sections={[{ value: "week", label: "Week" }, { value: "month", label: "Month" }]}
 *     section={view} onSection={setView}
 *     action={{ label: "New event", onClick: add }}
 *     more={[{ label: "Settings", onSelect: settings }]} />
 *
 * sections  two to four. On a phone they lie under the name, full width.
 * action    the one main thing. On a phone it floats at the bottom right,
 *           where a thumb is, so leave about 90 px free below the page.
 *           ``action.stays`` keeps it at the top there too.
 * middle    a search field, or the month between two arrows.
 * people    faces of who shares this. ``end`` is for other small buttons;
 *           put what isn't used every day in ``more``.
 * In Promptly's frame the way back to the board comes in front by itself.
 * onBack    shows an arrow in front. Inside a ``ListDetail`` it comes by itself.
 */
export function PageHeader<V extends string = string>({
  title,
  onBack,
  backLabel = "Back",
  backIcon = ArrowLeft,
  aside,
  sections,
  section,
  onSection,
  middle,
  people,
  end,
  more,
  action,
  className,
}: {
  title: ReactNode;
  onBack?: () => void;
  backLabel?: string;
  /** Another arrow than the usual one: down, where the page came up. */
  backIcon?: ComponentType<{ className?: string }>;
  /** Quiet words after the name, on a computer: "128 people". */
  aside?: ReactNode;
  sections?: Segment<V>[];
  section?: V;
  onSection?: (v: V) => void;
  middle?: ReactNode;
  people?: ReactNode;
  end?: ReactNode;
  more?: MenuItem[];
  action?: { label: string; onClick: () => void; icon?: ComponentType<{ className?: string }>; disabled?: boolean; busy?: boolean; stays?: boolean };
  className?: string;
}) {
  const phone = useIsMobile();
  const back = useContext(BackContext);
  const goBack = onBack ?? back;
  const parts = !!sections?.length && section !== undefined && onSection && (
    <Segmented tabs label={typeof title === "string" ? `${title}: parts` : "Parts"} value={section} onChange={onSection} options={sections} className={phone ? "w-full" : undefined} />
  );
  // The way back to the board, unless on a phone there is a nearer Back.
  const toBoard = useHasBoardButton() && !(phone && goBack);
  const Icon = action?.icon ?? Plus;
  const floats = phone && action && !action.stays;
  return (
    <header className={cn("ui-head", className)}>
      <div className="ui-head-line" data-back={goBack || toBoard ? "" : undefined}>
        {toBoard && <BoardButton />}
        {goBack && <IconButton label={backLabel} icon={backIcon} onClick={goBack} />}
        <h1 className="ui-head-title">{title}</h1>
        {aside && !phone && <span className="ui-small shrink-0">{aside}</span>}
        {!phone && parts}
        {middle && !phone && <div className="flex min-w-0 flex-1 items-center justify-center">{middle}</div>}
        <div className="ui-head-end">
          {people}
          {end}
          {!!more?.length && <MenuButton label="More" items={more} />}
          {action && !floats && (
            <Button variant="primary" leftIcon={<Icon className="h-4 w-4" />} onClick={action.onClick} disabled={action.disabled} loading={action.busy} className="ml-1.5">
              {action.label}
            </Button>
          )}
        </div>
      </div>
      {phone && (parts || middle) && (
        <div className="ui-head-under flex flex-col gap-2">
          {middle}
          {parts}
        </div>
      )}
      {floats && (
        <button type="button" aria-label={action.label} onClick={action.onClick} disabled={action.disabled || action.busy} aria-busy={action.busy || undefined} className="ui-float">
          {action.busy ? <span className="ui-spin" /> : <Icon className="h-6 w-6" />}
        </button>
      )}
    </header>
  );
}
