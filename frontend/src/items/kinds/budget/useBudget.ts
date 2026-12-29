import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { offlineStore } from "@/items/offlineStore";
import { nowISO, uid } from "@/items/ui";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { budgetApi, type Now } from "./api";
import type { H } from "./common";
import { catIndex, merchantKey } from "./logic";
import type { Line } from "./say";
import type { BudgetData, Rule, Txn } from "./types";

/** The number and what the page shows with it, always the server's. After a
 *  change it's read again; without a connection it's the last one there was. */
export function useNow(item: H): Now | undefined {
  const user = useAuthStore((s) => s.user?.id) ?? "anon";
  const [kept, setKept] = useState<Now>();
  const { data } = useQuery({
    queryKey: ["budget", item.fileId, "now", item.revision],
    queryFn: () => budgetApi.now(item.fileId),
    placeholderData: keepPreviousData,
    // Midnight, and payday, come by themselves.
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
    staleTime: 20_000,
  });
  useEffect(() => {
    if (data) void offlineStore.putShown(user, item.fileId, data);
    else void offlineStore.getShown<Now>(user, item.fileId).then((x) => x?.number && setKept(x));
  }, [data, item.fileId, user]);
  return data ?? kept;
}

let shown: string | null = null;
/** One short message at a time, so a second tap doesn't stack them. */
export function sayIt(text: string, undo?: () => void): void {
  if (shown) toast.dismiss(shown);
  shown = toast.success(text, undo ? { action: { label: "Undo", onClick: undo } } : undefined);
}
export const failed = (e: unknown, words = "That didn't work. Try again.") => void toast.error(apiErrorMessage(e, words));

function ruled(rules: Rule[], name: string): string | null {
  const a = name.toLowerCase().trim();
  for (const r of rules) {
    if (r.enabled === false || r.match === "regex" || !r.category_id) continue;
    const b = r.pattern.toLowerCase().trim();
    if (r.match === "equals" ? a === b : r.match === "starts" ? a.startsWith(b) : a.includes(b)) return r.category_id;
  }
  return null;
}

/** Everything the page does to the budget. What's done shows at once. */
export function useBudget(item: H) {
  const qc = useQueryClient();
  const live = useRef(item);
  live.current = item;
  /** The purchase just added: it comes into the list with a small move. */
  const [born, setBorn] = useState<string | null>(null);

  const change = useCallback((fn: (d: BudgetData) => void) => {
    live.current.update(fn);
    live.current.saveNow();
  }, []);

  const remove = useCallback(
    (ids: string[]) => {
      const gone = new Set(ids);
      change((d) => void (d.transactions = d.transactions.filter((t) => !gone.has(t.id))));
    },
    [change],
  );

  const putBack = useCallback(
    (rows: Txn[]) =>
      change((d) => {
        for (const t of rows) {
          if (d.transactions.some((x) => x.id === t.id)) continue;
          const at = d.transactions.findIndex((x) => x.date <= t.date);
          d.transactions.splice(at < 0 ? d.transactions.length : at, 0, structuredClone(t));
        }
      }),
    [change],
  );

  const setKind = useCallback(
    (ids: string[], kind: string | null, by: "user" | "auto" = "user") => {
      const want = new Set(ids);
      change((d) => {
        for (const t of d.transactions) {
          if (!want.has(t.id) || (by === "auto" && t.category_id)) continue;
          t.category_id = kind;
          t.category_by = by;
          if (t.splits?.length) t.splits = [];
          if (t.review) t.review = "";
          if (kind && t.transfer) {
            t.transfer = false;
            t.transfer_by = "user"; // a sync never flips it back
          }
        }
      });
    },
    [change],
  );

  const add = useCallback(
    (line: Line, chosen?: string | null) => {
      const { data, connected, fileId } = live.current;
      const kind = chosen ?? ruled(data.rules, line.name) ?? line.kind;
      const id = uid("t");
      const at = nowISO();
      const row = {
        id, date: line.date, amount_cents: line.amount_cents, payee: line.name, description: line.name, payee_by: "user",
        category_id: kind, category_by: chosen ? "user" : "auto", source: "manual", created_at: at,
      } as Txn;
      putBack([row]);
      setBorn(id);
      sayIt(`Added ${line.name}`, () => remove([id]));
      // The words didn't tell: a model may know. It never holds anything up,
      // and gets the name only.
      if (!kind && line.amount_cents < 0 && connected) {
        budgetApi
          .kind(fileId, line.name)
          .then(({ kind: k }) => k && setKind([id], k, "auto"))
          .catch(() => undefined);
      }
      return id;
    },
    [putBack, remove, setKind],
  );

  /** One of the app's own actions, with its words and what undoes it. */
  const act = useCallback(async (name: string, args: Record<string, unknown> = {}, opts: { said?: string | null; undo?: () => void } = {}) => {
    try {
      const r = await live.current.runAction(name, args);
      const said = opts.said === undefined ? r.summary : opts.said;
      if (said) sayIt(said, opts.undo);
      return r;
    } catch (e) {
      failed(e);
      return null;
    }
  }, []);

  /** Something the server does beside the file. */
  const away = useCallback(
    async <R,>(fn: () => Promise<R>): Promise<R | null> => {
      try {
        const r = await fn();
        await live.current.refresh();
        await Promise.all([qc.invalidateQueries({ queryKey: ["budget"] }), qc.invalidateQueries({ queryKey: ["today"] })]);
        return r;
      } catch (e) {
        failed(e);
        return null;
      }
    },
    [qc],
  );

  /** Not yet sorted purchases of the same shop. */
  const same = useCallback((t: Txn) => {
    const k = merchantKey(t.payee);
    return live.current.data.transactions.filter((x) => x.id === t.id || (k && !x.category_id && !x.splits.length && !x.transfer && x.amount_cents < 0 === t.amount_cents < 0 && merchantKey(x.payee) === k));
  }, []);

  const cats = useMemo(() => catIndex(item.data), [item.data]);
  return useMemo(() => ({ born, change, add, remove, putBack, setKind, act, away, same, cats }), [act, add, away, born, cats, change, putBack, remove, same, setKind]);
}
export type BudgetTools = ReturnType<typeof useBudget>;

const calm = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** A number that counts to where it goes. */
export function useCount(to: number, ms = 650): number {
  const [at, setAt] = useState(to);
  const now = useRef(to);
  useEffect(() => {
    const from = now.current;
    if (from === to) return;
    if (calm() || document.hidden) {
      now.current = to;
      setAt(to);
      return;
    }
    let frame = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - t0) / ms));
      now.current = k < 1 ? from + (to - from) * (1 - Math.pow(1 - k, 4)) : to;
      setAt(now.current);
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [ms, to]);
  return at;
}
