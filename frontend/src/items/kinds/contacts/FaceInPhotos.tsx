import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, UserRound, X } from "lucide-react";
import { useMemo, useState } from "react";

import { peopleApi, type Subject } from "@/api/people";
import { Sheet } from "@/items/ui";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import { fold } from "./model";
import { contactLinksKey, contactNameScore, useLinkedPerson } from "./photosLink";
import type { Handle } from "./shared";
import type { Contact } from "./types";

/* Their face in Photos: linked by hand, or asked about once when the names
 * are the same. The links are yours alone (they live on your Photos people),
 * so this works on a Contacts file you can only read too. */

/** Your named Photos people (the same list and cache as Photos' People page). */
function usePhotosPeople(on: boolean) {
  return useQuery({
    queryKey: ["people", "person", false],
    queryFn: () => peopleApi.list("person"),
    enabled: on,
    staleTime: 60_000,
    retry: false,
  });
}

/** A good-enough name match to offer without opening the picker. */
const SURE = 0.8;
/** Shown under "Suggested" in the picker. */
const LIKELY = 0.5;

/** Who this contact is in your Photos: the link, a sure guess to ask about
 *  once, and the picker (``ui``) to choose somebody yourself. */
export function usePhotosLink(item: Handle, c: Contact, name: string, off: boolean) {
  const link = useLinkedPerson(c.id);
  const people = usePhotosPeople(!off);
  const qc = useQueryClient();
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);

  const all = people.data ?? [];
  // One sure match nobody's linked yet: ask about it right here.
  const guess = useMemo(() => {
    if (link || off) return null;
    let best: { p: Subject; score: number } | null = null;
    for (const p of all) {
      if (!p.id || !p.name || p.me || p.contact || c.not_user_ids.includes(p.id)) continue;
      const score = contactNameScore(c, p.name);
      if (score >= SURE && (!best || score > best.score)) best = { p, score };
    }
    return best?.p ?? null;
  }, [all, c, link, off]);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: contactLinksKey(item.fileId) });
    void qc.invalidateQueries({ queryKey: ["people"] });
    void qc.invalidateQueries({ queryKey: ["people-hub"] });
  };

  const linkTo = async (p: Subject) => {
    if (!p.id) return;
    setBusy(true);
    try {
      // An unnamed face group takes the contact's name as it's linked.
      await peopleApi.update(p.id, { contact: { file_id: item.fileId, contact_id: c.id }, ...(p.name ? {} : { name }) });
      refresh();
      setPicking(false);
      toast.success(p.name ? `Linked to ${p.name} in Photos` : `Linked, and named ${name} in Photos.`);
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't link them."));
    } finally {
      setBusy(false);
    }
  };

  const unlink = async () => {
    if (!link) return;
    setBusy(true);
    try {
      await peopleApi.setContact(link.person_id, null);
      refresh();
      toast.success("Unlinked from Photos.");
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't unlink them."));
    } finally {
      setBusy(false);
    }
  };

  return {
    linked: !!link,
    guess,
    busy,
    linkTo,
    unlink,
    /** There is somebody in Photos to choose from. */
    any: all.some((p) => p.id),
    choose: () => setPicking(true),
    ui: <PersonPicker open={picking} onClose={() => setPicking(false)} c={c} name={name} people={all} busy={busy} onPick={(p) => void linkTo(p)} />,
  };
}

/** A round face crop (or a placeholder). */
export function Face({ src, size }: { src: string | null | undefined; size: number }) {
  const [broken, setBroken] = useState(false);
  if (src && !broken) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden
        loading="lazy"
        decoding="async"
        onError={() => setBroken(true)}
        className="shrink-0 rounded-full bg-[var(--surface-2)] object-cover"
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span aria-hidden className="flex shrink-0 items-center justify-center rounded-full bg-[var(--surface-2)] text-[var(--text-muted)]" style={{ width: size, height: size }}>
      <UserRound className="h-1/2 w-1/2" />
    </span>
  );
}

/** "Which one is them?": your Photos people, the likeliest by name first,
 *  then everyone named, then faces not named yet. */
function PersonPicker({
  open,
  onClose,
  c,
  name,
  people,
  busy,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  c: Contact;
  name: string;
  people: Subject[];
  busy: boolean;
  onPick: (p: Subject) => void;
}) {
  const [query, setQuery] = useState("");
  const groups = useMemo(() => {
    const q = fold(query);
    const pool = people.filter((p) => p.id && (!q || fold(p.name ?? "").includes(q)));
    const scored = pool.filter((p) => p.name).map((p) => ({ p, score: contactNameScore(c, p.name) }));
    const suggested = q ? [] : scored.filter((x) => x.score >= LIKELY).sort((a, b) => b.score - a.score).map((x) => x.p);
    const shown = new Set(suggested.map((p) => p.id));
    const named = scored.map((x) => x.p).filter((p) => !shown.has(p.id)).sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
    const unnamed = q ? [] : pool.filter((p) => !p.name);
    return [
      { label: "Suggested", list: suggested },
      { label: suggested.length ? "Everyone else" : "Your people", list: named },
      { label: "Not named yet", list: unnamed },
    ].filter((g) => g.list.length);
  }, [people, query, c]);

  return (
    <Sheet open={open} onClose={onClose} title={`Who is ${name} in Photos?`}>
      <div className="sticky top-0 z-10 -mx-5 bg-[var(--on,var(--bg))] px-5 pb-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search your people"
            aria-label="Search your Photos people"
            className="h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] pl-9 pr-9 text-base text-[var(--text)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--highlight)] focus:ring-2 focus:ring-[var(--ring)] md:h-10 md:text-sm"
          />
          {query && (
            <button type="button" aria-label="Clear search" onClick={() => setQuery("")} className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--hover)]">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
      {groups.length === 0 ? (
        <p className="py-8 text-center text-sm text-[var(--text-muted)]" aria-live="polite">
          {query ? `No one in your Photos matches “${query}”.` : "No people in your Photos yet."}
        </p>
      ) : (
        <div className="flex flex-col gap-4 pt-1">
          {groups.map((g) => (
            <section key={g.label} aria-label={g.label}>
              <h3 className="mb-1.5 px-1 text-xs font-semibold text-[var(--text-muted)]">{g.label}</h3>
              <ul className="divide-y divide-[var(--border)] overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
                {g.list.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onPick(p)}
                      className={cn(
                        "flex min-h-[56px] w-full items-center gap-3 px-3 py-2 text-left transition hover:bg-[var(--hover)] disabled:opacity-60",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]",
                      )}
                    >
                      <Face src={p.cover} size={40} />
                      <span className="min-w-0 flex-1">
                        <span className={cn("block truncate text-sm font-medium", p.name ? "text-[var(--text)]" : "italic text-[var(--text-muted)]")}>
                          {p.name ?? "Not named yet"}
                          {p.me && <span className="ml-1 text-xs font-normal text-[var(--text-muted)]">(you)</span>}
                        </span>
                        <span className="block truncate text-xs text-[var(--text-muted)]">
                          {p.photos.toLocaleString()} {p.photos === 1 ? "photo" : "photos"}
                          {p.relationship ? `, ${p.relationship}` : ""}
                          {p.contact ? ", linked to somebody else" : ""}
                          {!p.name ? `, will be named ${name}` : ""}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </Sheet>
  );
}
