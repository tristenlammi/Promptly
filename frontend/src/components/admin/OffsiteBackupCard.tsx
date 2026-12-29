import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import {
  adminApi,
  type BackupRun,
  type OffsiteOverview,
  type OffsiteTargetKind,
  type OffsiteUpdatePayload,
} from "@/api/admin";
import { extractError, formatRelativeTime, humanSize } from "@/components/files/helpers";
import { toast } from "@/store/toastStore";
import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { TextArea, TextInput } from "@/components/shared/Field";
import { Pick, Row, Rows, Switch } from "@/settings/parts";
import { cn } from "@/utils/cn";

const TARGETS: { value: OffsiteTargetKind; label: string; hint: string }[] = [
  { value: "folder", label: "USB disk or NAS folder", hint: "A disk or share mounted on this machine (OFFSITE_BACKUP_DIR in .env)." },
  { value: "s3", label: "S3 / Backblaze B2", hint: "Any S3-compatible bucket: AWS, Backblaze B2, Wasabi, MinIO…" },
  { value: "sftp", label: "Another computer (SFTP)", hint: "A NAS or a friend's machine you can reach over SSH." },
  { value: "rest", label: "restic rest-server", hint: "Best run with --append-only, so this server can't delete its own copies." },
];

const LOCATION: Record<OffsiteTargetKind, { label: string; placeholder: string }> = {
  folder: { label: "Folder inside the mounted disk", placeholder: "promptly" },
  s3: { label: "Endpoint / bucket / folder", placeholder: "s3.us-west-002.backblazeb2.com/my-bucket/promptly" },
  sftp: { label: "user@host:/path", placeholder: "backup@nas.lan:/volume1/promptly" },
  rest: { label: "rest-server URL", placeholder: "https://backup.example.com:8000/promptly" },
};

const CREDENTIALS: Record<OffsiteTargetKind, { key: string; label: string; secret?: boolean; multiline?: boolean }[]> = {
  folder: [],
  s3: [
    { key: "access_key_id", label: "Access key ID (B2: key ID)" },
    { key: "secret_access_key", label: "Secret access key (B2: application key)", secret: true },
    { key: "region", label: "Region (optional)" },
  ],
  sftp: [{ key: "private_key", label: "SSH private key", secret: true, multiline: true }],
  rest: [
    { key: "username", label: "Username (optional)" },
    { key: "password", label: "Password", secret: true },
  ],
};

/**
 * Off-site backup (WP-2.3, D11). The dumps above live on this machine; a
 * failed disk or a stolen box takes them too. This sends encrypted copies
 * of the database, files and config to a target the admin chooses, checks
 * them weekly, and test-restores monthly.
 */
export function OffsiteBackupCard({ offsite }: { offsite: OffsiteOverview }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<OffsiteTargetKind>(offsite.target_kind);
  const [location, setLocation] = useState(offsite.location);
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [hour, setHour] = useState(offsite.hour);
  const [restoreTest, setRestoreTest] = useState(offsite.restore_test_enabled);
  // Shown straight away; the server's answer settles it.
  const [enabled, setEnabled] = useState(offsite.enabled);
  useEffect(() => setEnabled(offsite.enabled), [offsite.enabled]);
  const [testResult, setTestResult] = useState<string | null>(null);

  useEffect(() => {
    setKind(offsite.target_kind);
    setLocation(offsite.location);
    setHour(offsite.hour);
    setRestoreTest(offsite.restore_test_enabled);
  }, [offsite.target_kind, offsite.location, offsite.hour, offsite.restore_test_enabled]);

  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin", "backups"] });
  const save = useMutation({
    mutationFn: (patch: OffsiteUpdatePayload) => adminApi.updateOffsite(patch),
    onSuccess: () => {
      setCreds({});
      refresh();
    },
    onError: (e) => toast.error(extractError(e)),
  });
  const test = useMutation({
    mutationFn: adminApi.testOffsite,
    onSuccess: (r) =>
      setTestResult(
        r.ok
          ? r.created
            ? "Connected. A new, empty place for copies was made there."
            : `Connected. ${r.snapshots} cop${r.snapshots === 1 ? "y" : "ies"} there${r.latest ? `, latest ${formatRelativeTime(r.latest)}` : ""}.`
          : `Couldn't use it: ${r.error}`
      ),
    onError: (e) => setTestResult(extractError(e)),
  });
  const action = useMutation({
    mutationFn: (a: "run" | "check" | "restore-test") => adminApi.offsiteAction(a),
    onSuccess: (_d, a) => {
      toast.success(a === "run" ? "Off-site copy started" : a === "check" ? "Check started" : "Trial restore started");
      refresh();
    },
    onError: (e) => toast.error(extractError(e)),
  });

  const settingsPatch = (): OffsiteUpdatePayload => ({
    target_kind: kind,
    location,
    hour,
    restore_test_enabled: restoreTest,
    ...(Object.keys(creds).length ? { credentials: creds } : {}),
  });
  const saveAndTest = async () => {
    setTestResult(null);
    await save.mutateAsync(settingsPatch());
    test.mutate();
  };

  const running = [offsite.last_copy, offsite.last_check, offsite.last_restore_test].some((r) => r?.status === "running");
  const ok = offsite.last_copy_ok;
  const kept = (key: string) => offsite.target_kind === kind && offsite.credentials_set.includes(key);

  return (
    <div data-testid="offsite" className="flex flex-col gap-3">
      <Rows title="A copy somewhere else" hint="The database, everyone's files and this server's keys, encrypted. For when this machine breaks or is stolen.">
        <Switch
          at="offsite"
          title="Make a copy every night"
          detail={
            offsite.warning ?? `Last off-site copy ${ok ? formatRelativeTime(ok.created_at) : "never"}${ok?.detail ? `, ${ok.detail}` : ""}.`
          }
          checked={enabled}
          onChange={(on) => {
            setEnabled(on);
            save.mutate({ ...settingsPatch(), enabled: on }, { onError: () => setEnabled(offsite.enabled) });
          }}
        />
        <Pick
          at="offsite-where"
          title="Where"
          detail={TARGETS.find((t) => t.value === kind)?.hint}
          value={kind}
          onChange={(v) => {
            setKind(v as OffsiteTargetKind);
            setCreds({});
            setTestResult(null);
          }}
        >
          {TARGETS.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </Pick>
        <Row title={LOCATION[kind].label} under>
          <TextInput aria-label={LOCATION[kind].label} value={location} onChange={(e) => setLocation(e.target.value)} placeholder={LOCATION[kind].placeholder} />
        </Row>
        {CREDENTIALS[kind].map((c) => {
          const own = { "aria-label": c.label, value: creds[c.key] ?? "", placeholder: kept(c.key) ? "Kept. Type to put another in its place." : undefined, onChange: (e: { target: { value: string } }) => setCreds((v) => ({ ...v, [c.key]: e.target.value })) };
          return (
            <Row key={c.key} title={c.label} under>
              {c.multiline ? <TextArea {...own} rows={4} spellCheck={false} className="font-mono" /> : <TextInput {...own} type={c.secret ? "password" : "text"} autoComplete="off" />}
            </Row>
          );
        })}
        <Pick at="offsite-hour" title="At" detail="By this server's clock (UTC)" value={String(hour)} onChange={(v) => setHour(Number(v))}>
          {Array.from({ length: 24 }, (_, h) => (
            <option key={h} value={h}>
              {String(h).padStart(2, "0")}:20
            </option>
          ))}
        </Pick>
        <Switch at="offsite-trial" title="Try to restore it every month" detail="On the 1st, into a spare database. The only way to know it works." checked={restoreTest} onChange={setRestoreTest} />
      </Rows>
      {offsite.last_copy?.status === "failed" && offsite.last_copy.error && <Callout>{offsite.last_copy.error}</Callout>}
      {testResult && (
        <p role="status" className="ui-small px-1">
          {testResult}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" loading={save.isPending || test.isPending} onClick={() => void saveAndTest()}>
          Save and test
        </Button>
        <Button size="sm" loading={running} disabled={!offsite.enabled} onClick={() => action.mutate("run")}>
          Copy now
        </Button>
        <Button size="sm" variant="ghost" disabled={!offsite.enabled || !ok} onClick={() => action.mutate("check")}>
          Check the copies
        </Button>
        <Button size="sm" variant="ghost" disabled={!offsite.enabled || !ok} onClick={() => action.mutate("restore-test")}>
          Try to restore
        </Button>
      </div>
      <Rows>
        <Last label="Last copy" run={offsite.last_copy} />
        <Last label="Last check" run={offsite.last_check} />
        <Last label="Last time it was restored" run={offsite.last_restore_test} />
        <Row
          title="Keep the key somewhere else"
          detail={
            <>
              Without its password nobody can read a copy, you neither. Run <code>scripts/recovery-kit.sh</code> (<code>.ps1</code> on Windows) on the server, and keep the file on paper or in a password manager.
            </>
          }
        />
      </Rows>
    </div>
  );
}

function Last({ label, run }: { label: string; run: BackupRun | null }) {
  const word = !run
    ? "Never"
    : run.status === "running"
      ? "Running"
      : `${run.status === "ok" ? "OK" : run.status === "skipped" ? "Skipped" : "Failed"}, ${formatRelativeTime(run.created_at)}${run.status === "ok" && run.size_bytes ? `, ${humanSize(run.size_bytes)}` : ""}`;
  return (
    <Row title={label} detail={run?.status === "failed" ? run.error : undefined}>
      <span className={cn("ui-row-right", run?.status === "failed" && "!text-[var(--danger-ink)]")}>{word}</span>
    </Row>
  );
}
