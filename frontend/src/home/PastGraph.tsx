import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { homeApi, type HomeEntity, type Span } from "@/api/home";
import { Segmented } from "@/components/shared/Segmented";
import { Skeleton } from "@/components/shared/Skeleton";
import { spanWords } from "@/components/shared/overTime";
import { TimeChart, TimeList } from "@/components/shared/TimeChart";
import { cn } from "@/utils/cn";

import { useDo } from "./act";
import { average, leastSpan, numberWords, onWords, pastKind, shortWords, SPAN_WORDS, spansFor, withNow } from "./past";

/** What a device said before now, drawn: on its card, and larger when it is opened. */

const FRESH: Record<Span, number> = { day: 60_000, week: 300_000, month: 1_800_000 };

/** True from when it first comes near the screen: a page of sensors doesn't ask for all of them at once. */
function useSeen() {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (seen || !ref.current) return;
    const watch = new IntersectionObserver((all) => all.some((x) => x.isIntersecting) && setSeen(true), { rootMargin: "160px" });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [seen]);
  return [ref, seen] as const;
}

function usePast(e: HomeEntity, range: Span, seen = true) {
  const { homeId } = useDo();
  return useQuery({
    queryKey: ["home", "past", homeId, e.box_id, e.id, range],
    queryFn: () => homeApi.past(homeId, e.box_id, e.id, range),
    enabled: seen && e.online && pastKind(e) !== null,
    staleTime: FRESH[range],
    refetchInterval: FRESH[range],
    retry: 1,
    // Another span of the same device: the one that was there stays until it's here.
    placeholderData: (was, q) => (q?.queryKey[4] === e.id ? was : undefined),
  });
}

const status = (err: unknown) => (err as { response?: { status?: number } } | null)?.response?.status;

/** Fills the box it is in. */
export function PastGraph({ e, range = "day", size = "card", onOpen, className }: { e: HomeEntity; range?: Span; size?: "mini" | "card" | "full"; onOpen?: () => void; className?: string }) {
  const [ref, seen] = useSeen();
  const { data, error, isPlaceholderData, refetch } = usePast(e, range, seen);
  const past = useMemo(() => data && withNow(e, data), [data, e]);
  const mini = size === "mini";
  let inside;
  if (past && past.from !== null && past.points.length > 0) {
    inside = <TimeChart data={past} label={`${e.name}, ${isPlaceholderData ? "" : SPAN_WORDS[range]}`} says={(v) => numberWords(e, v)} states={onWords(e)} size={size} least={leastSpan(e)} onPress={onOpen} busy={isPlaceholderData} />;
  } else if (mini) inside = null;
  else if (past) inside = <p className="hm-nograph">Nothing is kept from this time yet.</p>;
  else if (!e.online || status(error) === 409) inside = <p className="hm-nograph">No graph while your home can't be reached.</p>;
  else if (error) inside = <p className="hm-nograph">The graph couldn't load. <button type="button" className="hm-up underline underline-offset-2" onClick={() => void refetch()}>Try again</button></p>;
  else inside = <Skeleton className="h-full w-full !rounded-[14px] opacity-60" />;
  return <div ref={ref} className={cn("hm-past", onOpen && !mini && "hm-up", className)}>{inside}</div>;
}

/** In an opened device: the last day, week or month, what it comes to, and the same as a list. */
export function PastSection({ e, large }: { e: HomeEntity; /** It is what was opened, not something under the controls. */ large?: boolean }) {
  const spans = spansFor(e);
  const [range, setRange] = useState<Span>("day");
  const [listed, setListed] = useState(false);
  const { data, isPlaceholderData } = usePast(e, range);
  const kind = pastKind(e);
  if (kind === null) return null;
  const past = data && !isPlaceholderData && data.from !== null ? withNow(e, data) : null;
  const says = (v: number) => numberWords(e, v);
  const mean = past && kind === "line" ? average(past) : null;
  const facts: [string, string][] = !past
    ? []
    : kind === "line"
      ? [["Lowest", past.low ? says(past.low[1]) : ""], ["Average", mean === null ? "" : says(mean)], ["Highest", past.high ? says(past.high[1]) : ""]]
      : kind === "bars"
        ? [["In all", says(past.sum ?? 0)]]
        : [[onWords(e)[0], past.times ? (past.times === 1 ? "Once" : `${past.times} times`) : "Not once"], ["In all", past.for ? spanWords(past.for) : ""]];
  const short = past ? shortWords(past) : "";
  return (
    <section aria-label="Before now" className="hm-before">
      {!large && kind === "line" && <h3>Temperature inside</h3>}
      <Segmented label="How far back" size={large ? "md" : "sm"} value={range} onChange={setRange} options={spans.map((s) => ({ value: s, label: SPAN_WORDS[s] }))} className={cn(!large && "w-full")} />
      <PastGraph e={e} range={range} size={large && kind !== "steps" ? "full" : "card"} className={cn("!flex-none", kind === "steps" ? (range === "week" ? "h-[214px]" : "h-[92px]") : large ? "h-[clamp(200px,38vh,320px)]" : "h-[170px]")} />
      <div className="flex min-h-[42px] flex-wrap items-end gap-x-7 gap-y-2">
        {facts.filter(([, v]) => v).map(([k, v]) => (
          <p key={k} className="hm-fact">
            <span>{k}</span> <b>{v}</b>
          </p>
        ))}
        {past && (
          <button type="button" className="ui-reach ml-auto text-[13px] text-[var(--text-muted)] underline-offset-2 hover:text-[var(--text)] hover:underline" aria-expanded={listed} onClick={() => setListed(!listed)}>
            {listed ? "Hide the list" : "As a list"}
          </button>
        )}
      </div>
      {short && <p className="hm-muted text-[13px]">{short}</p>}
      {listed && past && <TimeList data={past} says={says} states={onWords(e)} />}
    </section>
  );
}

/** How much a meter counted in the last day. Its own number only ever goes up, which says little. */
export function PastSum({ e }: { e: HomeEntity }) {
  const { data } = usePast(e, "day");
  return data?.from != null && data.sum !== undefined ? <>{numberWords(e, data.sum)}</> : <>…</>;
}
