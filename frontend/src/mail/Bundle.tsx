import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronDown, Newspaper, ReceiptText } from "lucide-react";
import { useEffect, useMemo } from "react";

import { mailApi, subjectOf, type FoldedLine, type ThreadRow } from "./api";
import { shownName, type People } from "./Face";
import { idOf, type ListPage } from "./sections";

const WORDS = {
  news: { title: "Newsletters", icon: Newspaper },
  receipt: { title: "Receipts", icon: ReceiptText },
} as const;

function namesLine(names: string[], total: number): string {
  if (names.length === 0) return `${total} email${total === 1 ? "" : "s"}`;
  const shown = names.slice(0, 2);
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and more`;
  return shown.join(" and ");
}

/** Newsletters, or receipts: one line you open. */
export function Bundle({ line, account, open, onToggle, onRows, leaving, openId, picked, dragId, people, does, onStop, onAway, hiding }: {
  line: FoldedLine;
  account?: string;
  open: boolean;
  onToggle: () => void;
  /** What's in it, once it's here: the keyboard walks through these too. */
  onRows: (kind: FoldedLine["kind"], rows: ThreadRow[]) => void;
  leaving: ReadonlySet<string>;
  openId: string | null;
  picked: ReadonlySet<string>;
  /** The email being dragged to a label, if any. */
  dragId: string | null;
  people: People;
  does: { open: (row: ThreadRow, e?: React.MouseEvent) => void; menu: (row: ThreadRow, e: React.MouseEvent) => void; drag?: (e: React.PointerEvent<HTMLElement>, row: ThreadRow) => void };
  onStop: (row: ThreadRow) => void;
  onAway: () => void;
  hiding: boolean;
}) {
  const { title, icon: Icon } = WORDS[line.kind];
  const list = useInfiniteQuery({
    queryKey: ["mail-threads", "folded", line.kind, account],
    queryFn: ({ pageParam }): Promise<ListPage> => mailApi.threads({ role: "inbox", account, kind: line.kind, before: pageParam ?? undefined }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    enabled: open,
  });
  const rows = useMemo(() => list.data?.pages.flatMap((p) => p.threads) ?? [], [list.data]);
  useEffect(() => onRows(line.kind, open ? rows : []), [line.kind, open, rows, onRows]);
  useEffect(() => () => onRows(line.kind, []), [line.kind, onRows]);
  return (
    <section className="em-bundle" data-gone={hiding || undefined} aria-label={title}>
      <button type="button" className="em-bh" aria-expanded={open} onClick={onToggle}>
        <span className="em-bi"><Icon size={20} aria-hidden /></span>
        <span className="em-bt"><b>{title}</b><span>{namesLine(line.names, line.total)}</span></span>
        <span className="em-bn" aria-label={`${line.total} in all`}>{line.total}</span>
        <ChevronDown size={18} aria-hidden />
      </button>
      <div className="em-fold" data-open={open || undefined}>
        <div>
          {rows.map((row) => {
            const id = idOf(row);
            return (
              <div key={id} className="em-wrap" data-mail-row={id} data-gone={leaving.has(id) || undefined}>
                <div>
                  <div
                    className="em-bl"
                    data-on={openId === id || picked.has(id) || undefined}
                    data-dragged={(!!dragId && (dragId === id || (picked.has(dragId) && picked.has(id)))) || undefined}
                    onContextMenu={(e) => does.menu(row, e)}
                    onPointerDown={does.drag ? (e) => does.drag!(e, row) : undefined}
                  >
                    <button type="button" aria-current={openId === id ? "true" : undefined} onClick={(e) => does.open(row, e)}>
                      <b data-unread={row.unread > 0 || undefined}>{shownName(row.from, people)}</b>
                      <span>{subjectOf(row.subject)}</span>
                    </button>
                    {line.kind === "news"
                      ? <button type="button" className="em-pill" onPointerDown={(e) => e.stopPropagation()} onClick={() => onStop(row)}>Stop these</button>
                      : row.tag && <em>{row.tag}</em>}
                  </div>
                </div>
              </div>
            );
          })}
          {open && list.isLoading && <p className="em-bl" style={{ paddingBlock: 12 }}><span>One moment…</span></p>}
          <div className="em-bf">
            {list.hasNextPage && <button type="button" className="em-pill" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Show more</button>}
            <button type="button" className="em-pill" onClick={onAway}>{line.total === 1 ? "Put it away" : `Put all ${line.total} away`}</button>
          </div>
        </div>
      </div>
    </section>
  );
}
