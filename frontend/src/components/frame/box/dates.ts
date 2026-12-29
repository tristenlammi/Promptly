/** From when to when: the chats of a day, a week, a time of your own. */

export interface DateRange {
  /** Inclusive lower bound as a UTC ISO instant, or null for open-ended. */
  start: string | null;
  /** Exclusive upper bound as a UTC ISO instant, or null for open-ended. */
  end: string | null;
  /** Human label for the active-filter chip, e.g. "Last 7 days". */
  label: string;
}

// --- local-day boundary helpers -------------------------------------
// Presets resolve to the user's *local* calendar day, then hand the
// equivalent UTC instants to the backend. So "Today" means the user's
// today regardless of where the server lives.

function startOfLocalDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

function addDays(d: Date, n: number): Date {
  const copy = new Date(d);
  copy.setDate(copy.getDate() + n);
  return copy;
}

function iso(d: Date): string {
  return d.toISOString();
}

// yyyy-mm-dd (local) → Date at local start-of-day. The native date input
// always yields a local calendar date in this format.
function parseLocalDateInput(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
}

const SHORT_DATE = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

interface Preset {
  key: string;
  label: string;
  build: () => DateRange;
}

export const PRESETS: Preset[] = [
  {
    key: "today",
    label: "Today",
    build: () => {
      const s = startOfLocalDay(new Date());
      return { start: iso(s), end: iso(addDays(s, 1)), label: "Today" };
    },
  },
  {
    key: "yesterday",
    label: "Yesterday",
    build: () => {
      const s = addDays(startOfLocalDay(new Date()), -1);
      return { start: iso(s), end: iso(addDays(s, 1)), label: "Yesterday" };
    },
  },
  {
    key: "7d",
    label: "Last 7 days",
    build: () => {
      const today = startOfLocalDay(new Date());
      return {
        start: iso(addDays(today, -6)),
        end: iso(addDays(today, 1)),
        label: "Last 7 days",
      };
    },
  },
  {
    key: "30d",
    label: "Last 30 days",
    build: () => {
      const today = startOfLocalDay(new Date());
      return {
        start: iso(addDays(today, -29)),
        end: iso(addDays(today, 1)),
        label: "Last 30 days",
      };
    },
  },
  {
    key: "month",
    label: "This month",
    build: () => {
      const now = new Date();
      const s = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
      const today = startOfLocalDay(now);
      return { start: iso(s), end: iso(addDays(today, 1)), label: "This month" };
    },
  },
];

// Build a custom range + chip label from two optional local dates. ``to``
// is inclusive of the chosen day, so the exclusive upper bound is the
// start of the next day.
export function customRange(
  fromValue: string,
  toValue: string
): DateRange | null {
  const from = fromValue ? parseLocalDateInput(fromValue) : null;
  const to = toValue ? parseLocalDateInput(toValue) : null;
  if (!from && !to) return null;
  const start = from ? iso(from) : null;
  const end = to ? iso(addDays(to, 1)) : null;
  let label: string;
  if (from && to) {
    label = `${SHORT_DATE.format(from)} – ${SHORT_DATE.format(to)}`;
  } else if (from) {
    label = `Since ${SHORT_DATE.format(from)}`;
  } else {
    label = `Before ${SHORT_DATE.format(to as Date)}`;
  }
  return { start, end, label };
}
