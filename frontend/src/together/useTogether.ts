import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import type { ThingRef } from "@/api/connections";
import { togetherApi, type GroupKey, type MightItem, type TogetherPart } from "@/api/together";
import { connectionsKey } from "@/components/links/LinkedSection";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { accepted, beyondNext, merge, sameThing, without } from "./merge";

const NOTHING: readonly GroupKey[] = [];

/** Everything about one thing: what's here so far, what's still coming, and
 *  yes / no. ``stamp`` changes when the thing itself does (a trip's edits). */
export function useTogether(about: ThingRef | null, { on, stamp, hide = NOTHING }: { on?: string; stamp?: number; hide?: readonly GroupKey[] } = {}) {
  const qc = useQueryClient();
  const base = useMemo(() => ["together", about?.kind, about?.id, on ?? ""], [about?.kind, about?.id, on]);
  const options = { enabled: !!about, staleTime: 30_000, retry: 1 } as const;
  const first = useQuery({
    ...options,
    // After an edit the old answer stays up until the new one is here (never
    // another thing's).
    placeholderData: (prev, was) => (was && base.every((k, i) => was.queryKey[i] === k) ? prev : undefined),
    queryKey: [...base, "first", stamp ?? 0],
    queryFn: () => togetherApi.get(about as ThingRef, "first", on),
  });
  const rest = useQuery({ ...options, queryKey: [...base, "rest"], queryFn: () => togetherApi.get(about as ThingRef, "rest", on) });
  const merged = useMemo(() => merge(first.data, rest.data, hide), [first.data, rest.data, hide]);

  const change = useCallback((fn: (p: TogetherPart) => TogetherPart) => qc.setQueriesData<TogetherPart>({ queryKey: base }, (p) => (p ? fn(p) : p)), [qc, base]);
  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: base });
    if (about) void qc.invalidateQueries({ queryKey: connectionsKey(about) });
  }, [qc, base, about]);

  const add = async (m: MightItem) => {
    if (!about) return;
    try {
      const { link_id } = await togetherApi.add(about, { kind: m.kind, id: m.id });
      // Only the part it came in: the other one doesn't know it.
      change((p) => (p.might.some((x) => x.kind === m.kind && x.id === m.id) ? accepted(p, m, link_id) : p));
      void qc.invalidateQueries({ queryKey: connectionsKey(about) });
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't add that. Try again."));
    }
  };

  /** Anything found with "Add something". */
  const addThing = async (thing: ThingRef & { title: string }) => {
    if (!about) return;
    try {
      const { seen_by } = await togetherApi.add(about, { kind: thing.kind, id: thing.id });
      const others = first.data?.shared_with.length ?? 0;
      toast.success(others === 0 ? "Added" : seen_by.length ? `Added. ${seen_by.join(", ")} can see it here too.` : "Added. Only you can see it here.");
      refresh();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't add that. Try again."));
    }
  };

  const no = async (item: ThingRef) => {
    if (!about) return;
    const linked = merged.groups.some((g) => g.items.some((i) => i.link_id && sameThing(i, item)));
    const thing = { kind: item.kind, id: item.id };
    change((p) => without(p, thing));
    try {
      await togetherApi.no(about, thing);
      toast.success("It won't show here again", {
        action: {
          label: "Undo",
          onClick: () =>
            void (linked ? togetherApi.add(about, thing) : togetherApi.undoNo(about, thing))
              .catch((e) => toast.error(apiErrorMessage(e, "Couldn't bring it back.")))
              .finally(refresh),
        },
      });
      void qc.invalidateQueries({ queryKey: connectionsKey(about) });
    } catch (e) {
      refresh();
      toast.error(apiErrorMessage(e, "Couldn't do that. Try again."));
    }
  };

  const next = first.data?.next;
  const groups = useMemo(() => beyondNext(merged.groups, next ?? []), [merged.groups, next]);

  return {
    ...merged,
    groups,
    next: next ?? [],
    /** Nothing gathered at all, not even in "Next". */
    nothing: !first.isPending && !rest.isPending && merged.groups.length === 0 && merged.might.length === 0,
    has: (thing: ThingRef) => merged.groups.some((g) => g.items.some((i) => i.link_id && sameThing(i, thing))),
    ready: first.data?.ready ?? [],
    sharedWith: first.data?.shared_with ?? [],
    /** Nothing yet at all. */
    loading: !!about && first.isPending,
    /** The searched apps are still on their way. */
    more: !!about && rest.isPending,
    broken: first.isError && rest.isError,
    add,
    addThing,
    no,
    refresh,
  };
}

export type TogetherState = ReturnType<typeof useTogether>;
