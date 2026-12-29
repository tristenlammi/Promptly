import { useMemo } from "react";
import ReactMarkdown, { type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";

import type { TaskRun } from "@/api/tasks";

// ``singleDollarTextMath: false`` stops a lone ``$`` from opening inline
// math — critical for reports full of currency ("$965 billion") that
// would otherwise be swallowed into garbled KaTeX. Genuine math can still
// use ``$$…$$``.
const REMARK: Options["remarkPlugins"] = [
  remarkGfm,
  [remarkMath, { singleDollarTextMath: false }],
];
const REHYPE: Options["rehypePlugins"] = [
  [rehypeKatex, { throwOnError: false }],
  rehypeHighlight,
];

/** Renders a finished run's Markdown output as a clean standalone
 *  document (the "newsletter back-issue" reader), plus a sources
 *  footer when the run's search tools collected citations. */
export function TaskRunDocument({ run }: { run: TaskRun }) {
  const body = useMemo(
    () => (
      <ReactMarkdown remarkPlugins={REMARK} rehypePlugins={REHYPE}>
        {run.output_markdown ?? ""}
      </ReactMarkdown>
    ),
    [run.output_markdown]
  );

  if (run.status === "failed") {
    return (
      <div className="rounded-card border border-red-500/30 bg-red-500/5 p-4 text-sm text-red-600 dark:text-red-300">
        <p className="font-medium">This run failed.</p>
        <p className="mt-1 text-[var(--text-muted)]">
          {run.error ?? "Unknown error."}
        </p>
      </div>
    );
  }

  if (run.status !== "success" && run.status !== "warning") {
    return (
      <div className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
        <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--accent-strong)]" />
        {run.status === "running" ? "Generating report…" : "Queued…"}
      </div>
    );
  }

  const sources = (run.sources ?? []).filter((s) => s.url);

  return (
    // Cap long-form report text to a readable measure (~prose width) and
    // centre it, rather than letting it run edge-to-edge across an
    // ultrawide column where the line length hurts readability.
    <article className="promptly-prose mx-auto max-w-3xl">
      {run.status === "warning" && (
        <div className="mb-4 rounded-card border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm text-amber-600 dark:text-amber-400">
          This run finished, but its report says it came back empty-handed
          (dead searches or missing data) — worth a look before trusting it.
        </div>
      )}
      {body}
      {sources.length > 0 && (
        <div className="mt-6 border-t border-[var(--border)] pt-3">
          <h4 className="mb-2 text-xs font-semibold text-[var(--text-muted)]">
            Sources
          </h4>
          <ol className="space-y-1 text-sm">
            {sources.map((s, i) => (
              <li key={`${s.url}-${i}`} className="flex gap-2">
                <span className="text-[var(--text-muted)]">[{i + 1}]</span>
                <a
                  href={s.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="truncate font-medium underline decoration-[var(--border-strong)] underline-offset-2"
                  title={s.title || s.url}
                >
                  {s.title || s.url}
                </a>
              </li>
            ))}
          </ol>
        </div>
      )}
    </article>
  );
}
