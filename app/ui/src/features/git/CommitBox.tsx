import { useRef, useState, type KeyboardEvent } from "react";
import { Button, Input, Kbd, Textarea, toast } from "@/components/ui";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { loadGitStatus } from "@/stores";
import { useGitCommand } from "./commandBus";
import { joinMessage, SUBJECT_SOFT_LIMIT, splitRefusal } from "./lib";
import { LONG_CALL, useGit } from "./useGit";

/** Subject, body, and the two commit buttons. Refusals stay here, with the engine's words. */
export function CommitBox() {
  const { workspace, git, running, run } = useGit();
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [refusal, setRefusal] = useState<{ sentence: string; output: string } | null>(null);
  const subjectRef = useRef<HTMLInputElement>(null);

  const stagedCount = git.files.filter((f) => f.staged && !f.conflicted).length;
  const idle = !running;
  const over = subject.length > SUBJECT_SOFT_LIMIT;

  const commit = async (all: boolean) => {
    setRefusal(null);
    const message = joinMessage(subject, body);
    const out = await run(all ? "commit-all" : "commit", () => call("git.commit", { workspace, message, all }, LONG_CALL));
    if (out.ok) {
      setSubject("");
      setBody("");
      toast.success("Committed", { description: `${out.value.commit}: ${subject.trim()}` });
      void loadGitStatus(workspace);
    } else if (out.code !== "busy") {
      setRefusal(splitRefusal(out.code, out.message));
    }
  };

  useGitCommand("commit", () => (subject.trim() ? void commit(false) : subjectRef.current?.focus()));
  useGitCommand("commitAll", () => (subject.trim() ? void commit(true) : subjectRef.current?.focus()));

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && idle) {
      e.preventDefault();
      void commit(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5 border-t border-border-subtle p-2">
      <div className="relative">
        <Input
          ref={subjectRef}
          aria-label="Commit subject"
          placeholder="Commit subject"
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          onKeyDown={onKeyDown}
          invalid={over}
          className="pr-12"
        />
        <span
          aria-live="polite"
          title={`Subjects up to ${SUBJECT_SOFT_LIMIT} characters read well everywhere`}
          className={cn("pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 font-mono text-2xs", over ? "text-warning-text" : "text-fg-subtle")}
        >
          {subject.length}/{SUBJECT_SOFT_LIMIT}
        </span>
      </div>
      <Textarea aria-label="Commit description" placeholder="Description (optional)" minRows={2} maxRows={6} value={body} onChange={(e) => setBody(e.target.value)} onKeyDown={onKeyDown} />
      {over ? <p className="text-2xs text-warning-text">The subject is longer than {SUBJECT_SOFT_LIMIT} characters; it is still allowed.</p> : null}
      {refusal ? (
        <div role="alert" className="rounded-md border border-danger-border bg-danger-soft px-2 py-1.5 text-xs">
          <p className="text-danger-text">{refusal.sentence}</p>
          {refusal.output ? (
            <details className="mt-1">
              <summary className="cursor-pointer text-fg-muted">Show output</summary>
              <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-2xs text-fg-muted">{refusal.output}</pre>
            </details>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button variant="primary" size="sm" disabled={!idle} loading={running === "commit"} onClick={() => void commit(false)} title={`Commit the ${stagedCount} staged file${stagedCount === 1 ? "" : "s"}`}>
          Commit{stagedCount ? ` (${stagedCount})` : ""}
        </Button>
        <Button size="sm" disabled={!idle} loading={running === "commit-all"} onClick={() => void commit(true)} title="Stage everything, including new files, then commit">
          Commit all
        </Button>
        <span className="flex-1" />
        <Kbd chord="mod+enter" />
      </div>
    </div>
  );
}
