import { ChevronRight, ListChecks } from "lucide-react";
import { Link } from "react-router-dom";

import type { PersonSection } from "@/api/peopleHub";
import "@/notes/notes.css";

/** One app's section: a grid of pictures (a line of words when there's no
 *  picture) or a list, a note, and "See all". */
export function AppSection({ s }: { s: PersonSection }) {
  return (
    <section>
      <div className="mb-2 flex items-center gap-3">
        <h4 className="flex-1 font-semibold">{s.title}</h4>
        {s.more_url && (
          <Link to={s.more_url} className="ct-small flex min-h-[44px] items-center">
            {s.more_label || "See all"}
          </Link>
        )}
      </div>
      {s.items.length > 0 &&
        (s.kind === "grid" ? (
          <ul className="grid grid-cols-3 gap-1.5">
            {s.items.map((it) => (
              <li key={it.id}>
                {it.color !== undefined ? (
                  // A note card in the note's own colour (Notes, N2.5).
                  <Link
                    to={it.href || s.more_url || "#"}
                    data-color={it.color || "default"}
                    className="note-c flex aspect-square flex-col gap-1 overflow-hidden rounded-lg border p-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                  >
                    <span className="flex items-start gap-1">
                      {it.kind === "list" && <ListChecks className="mt-0.5 h-3.5 w-3.5 shrink-0 note-muted" aria-hidden />}
                      <span className="line-clamp-3 min-w-0 flex-1 text-xs font-medium leading-snug">{it.title}</span>
                    </span>
                    {it.subtitle && <span className="mt-auto truncate text-[11px] note-muted">{it.subtitle}</span>}
                  </Link>
                ) : (
                <Link
                  to={it.href || s.more_url || "#"}
                  className="relative block aspect-square overflow-hidden rounded-lg bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                  aria-label={it.title}
                >
                  {it.image ? (
                    <img src={it.image} alt="" loading="lazy" className="h-full w-full object-cover" />
                  ) : (
                    <span className="flex h-full w-full items-center p-2 text-xs font-medium leading-snug text-[var(--text)]">
                      <span className="line-clamp-4">{it.title}</span>
                    </span>
                  )}
                </Link>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <ul className="flex flex-col">
            {s.items.map((it) => (
              <li key={it.id}>
                <Link to={it.href || s.more_url || "#"} className="flex min-h-12 items-center gap-3 rounded-lg px-1 py-1.5 hover:bg-[var(--hover)]">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-[var(--text)]">{it.title}</span>
                    {it.subtitle && <span className="block truncate text-xs text-[var(--text-muted)]">{it.subtitle}</span>}
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                </Link>
              </li>
            ))}
          </ul>
        ))}
      {s.note && <p className={s.items.length ? "mt-2 px-1 text-xs text-[var(--text-muted)]" : "px-1 text-sm text-[var(--text-muted)]"}>{s.note}</p>}
    </section>
  );
}
