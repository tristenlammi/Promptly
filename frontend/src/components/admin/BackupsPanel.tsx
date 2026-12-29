import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { adminApi, type BackupRun } from "@/api/admin";
import { extractError, formatRelativeTime, humanSize } from "@/components/files/helpers";
import { toast } from "@/store/toastStore";
import { OffsiteBackupCard } from "@/components/admin/OffsiteBackupCard";
import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { EmptyState } from "@/components/shared/EmptyState";
import { SkeletonRows } from "@/components/shared/Skeleton";
import { More, Row, Rows } from "@/settings/parts";
import { Watch } from "@/settings/server/form";
import { cn } from "@/utils/cn";

const KIND_LABEL: Record<string, string> = {
  nightly: "Nightly",
  pre_migrate: "Before update",
  manual: "Manual",
  offsite: "Off-site copy",
  check: "Off-site check",
  restore_test: "Trial restore",
};
const DUMP_KINDS = new Set(["nightly", "pre_migrate", "manual"]);

/** A nightly run that's more than this old means the schedule isn't firing. */
const STALE_HOURS = 26;

/**
 * Settings, This Promptly, Backups. Promptly dumps its database before every update and
 * every night (keeping 14); this card says when that last worked, alerts
 * when it didn't, and offers "Back up now". Deleted files' bytes are held
 * for 14 days — shown here so the space they take isn't a mystery.
 */
export function BackupsPanel() {
  const qc = useQueryClient();
  const { data, isLoading, isError } = useQuery({
    queryKey: ["admin", "backups"],
    queryFn: adminApi.backups,
    // Poll while a backup is running so "Back up now" resolves on screen.
    refetchInterval: (q) =>
      q.state.data?.runs.some((r) => r.status === "running") ? 3000 : 60_000,
  });
  const run = useMutation({
    mutationFn: adminApi.runBackup,
    onSuccess: () => {
      toast.success("Backup started");
      void qc.invalidateQueries({ queryKey: ["admin", "backups"] });
    },
    onError: (e) => toast.error(extractError(e)),
  });

  if (isLoading) return <SkeletonRows count={5} label="Loading" />;
  if (isError || !data) return <Callout>Couldn't read how the backups are. Try again in a moment.</Callout>;

  const ok = data.last_success;
  const failed = data.last_failure;
  const failingNow =
    failed && (!ok || new Date(failed.created_at) > new Date(ok.created_at));
  const ageH = ok ? (Date.now() - new Date(ok.created_at).getTime()) / 3.6e6 : Infinity;
  const tone = failingNow || !ok ? "bad" : ageH > STALE_HOURS ? "warn" : "good";
  const running = data.runs.some((r) => DUMP_KINDS.has(r.kind) && r.status === "running");

  return (
    <>
      {tone !== "good" && (
        <Watch title={ok ? `The last backup was ${formatRelativeTime(ok.created_at)}` : "There is no backup yet"}>
          {failingNow && failed ? `The last try failed: ${failed.error ?? "nobody knows why"}` : ok ? "It should be made every night. See if Promptly-Worker runs." : "The first is made tonight at 02:00."}
        </Watch>
      )}
      <Rows title="On this machine" hint="The database, before every update and every night. It helps after a bad update, not when the disk breaks.">
        <Row title={ok ? "Last backup" : "Make one now"} detail={ok ? `${formatRelativeTime(ok.created_at)}, ${humanSize(ok.size_bytes ?? 0)} (${KIND_LABEL[ok.kind] ?? ok.kind})` : undefined} at="backup-now">
          <Button size="sm" loading={running || run.isPending} onClick={() => run.mutate()}>
            {running ? "Backing up" : "Back up now"}
          </Button>
        </Row>
        <Row title="Kept" detail={`In ${data.location}`}>
          <span className="ui-row-right">Every update and {data.keep_nightly} nights</span>
        </Row>
        <Row title="Free space there">
          <span className="ui-row-right">{data.disk_free_bytes === null ? "Unknown" : humanSize(data.disk_free_bytes)}</span>
        </Row>
        <Row title="Deleted files that can still come back" detail="Gone for good after 14 days">
          <span className="ui-row-right">{data.pending_deletion_count === 0 ? "None" : `${data.pending_deletion_count} ${data.pending_deletion_count === 1 ? "file" : "files"}, ${humanSize(data.pending_deletion_bytes)}`}</span>
        </Row>
      </Rows>

      <OffsiteBackupCard offsite={data.offsite} />

      <More label="All backups">
        <Rows>
          {!data.runs.length && <EmptyState compact title="None yet" />}
          {data.runs.map((r) => (
            <RunRow key={r.id} run={r} />
          ))}
        </Rows>
      </More>
    </>
  );
}

const STATE: Record<string, string> = { ok: "OK", running: "Running", skipped: "Skipped", failed: "Failed" };

function RunRow({ run }: { run: BackupRun }) {
  return (
    <Row title={KIND_LABEL[run.kind] ?? run.kind} detail={run.error ?? [new Date(run.created_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }), run.size_bytes ? humanSize(run.size_bytes) : ""].filter(Boolean).join(", ")}>
      <span className={cn("ui-row-right", run.status === "failed" && "!text-[var(--danger-ink)]")}>{STATE[run.status] ?? run.status}</span>
    </Row>
  );
}
