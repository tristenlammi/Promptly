import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Flag, Image as ImageIcon, MessageCircle } from "lucide-react";
import { useEffect, useState } from "react";

import { porchAdminApi, type PorchAdminSettings, type ReportItem } from "@/api/porch";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { Rows, Switch, Words } from "@/settings/parts";
import { numberOf } from "@/settings/server/form";
import { WhoMay } from "@/settings/server/WhoMay";
import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { EmptyState } from "@/components/shared/EmptyState";
import { Field, TextInput } from "@/components/shared/Field";

import { SettingsCard } from "./SettingsCard";
import { SkeletonRows } from "@/components/shared/Skeleton";

const KEY = ["porch", "admin"];
const REPORTS_KEY = ["porch", "admin", "reports"];
const HANDLED_KEY = ["porch", "admin", "handled"];


function when(iso: string | null | undefined): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

/**
 * Settings, This Promptly, Porch: on or off, who can use it (user groups), video limits,
 * Everyone's name, and the reports queue. Admins see a reported post here —
 * nothing else from groups they're not in.
 */
export function PorchPanel() {
  const qc = useQueryClient();
  const { data, isError, refetch } = useQuery({ queryKey: KEY, queryFn: porchAdminApi.get });
  const patch = useMutation({
    mutationFn: porchAdminApi.patch,
    onSuccess: (row) => {
      qc.setQueryData(KEY, row);
      void qc.invalidateQueries({ queryKey: ["porch", "available"] });
      void qc.invalidateQueries({ queryKey: ["porch", "bootstrap"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't save that. Try again.")),
  });
  if (isError) {
    return (
      <Callout>
        <span className="flex items-center justify-between gap-3">
          Couldn't load these settings.
          <Button size="sm" onClick={() => void refetch()}>
            Try again
          </Button>
        </span>
      </Callout>
    );
  }
  if (!data) return null;
  return (
    <div className="flex flex-col gap-7">
      <AccessCard data={data} save={(b) => patch.mutate(b)} busy={patch.isPending} />
      <EveryoneCard data={data} save={(b) => patch.mutate(b)} busy={patch.isPending} />
      <ReportsCard everyone={data.everyone_name} />
    </div>
  );
}

type Save = (b: Parameters<typeof porchAdminApi.patch>[0]) => void;

function AccessCard({ data, save, busy }: { data: PorchAdminSettings; save: Save; busy: boolean }) {
  const [picked, setPicked] = useState<string[]>(data.user_group_ids ?? []);
  useEffect(() => setPicked(data.user_group_ids ?? []), [data.user_group_ids]);
  const number = (at: string, title: string, key: "video_max_seconds" | "video_max_mb", min: number, max: number) => (
    <Words
      at={at}
      title={title}
      inputMode="numeric"
      disabled={!data.enabled}
      value={String(data[key])}
      onSave={(v) => {
        const n = numberOf(v, { min, max });
        if (n == null) {
          toast.error(`A whole number from ${min} to ${max}.`);
          return false;
        }
        save({ [key]: n });
      }}
    />
  );
  return (
    <Rows>
      <Switch at="porch-on" title="Porch is on" detail="Off, nobody sees it, admins too. Nothing is deleted." checked={data.enabled} disabled={busy} onChange={(enabled) => save({ enabled })} />
      <WhoMay
        at="porch-who"
        detail={data.enabled ? `${data.people} ${data.people === 1 ? "person" : "people"} can use it now.` : undefined}
        everyone={data.user_group_ids === null}
        picked={picked}
        groups={data.user_groups.map((g) => ({ id: g.id, name: g.name, people: g.member_count }))}
        disabled={!data.enabled || busy}
        onEveryone={() => save({ user_group_ids: null })}
        onSome={() => {
          const first = picked.length ? picked : data.user_groups.slice(0, 1).map((g) => g.id);
          setPicked(first);
          if (first.length) save({ user_group_ids: first });
          else toast.info("Make a group first, under Groups.");
        }}
        onPick={(next) => {
          // One is always left: with none, nobody could use it.
          if (!next.length) return void toast.info("Leave one group, or choose Everybody.");
          setPicked(next);
          save({ user_group_ids: next });
        }}
      />
      {number("porch-video-length", "Longest video (seconds)", "video_max_seconds", 5, 3600)}
      {number("porch-video-size", "Largest video (MB)", "video_max_mb", 1, 20480)}
    </Rows>
  );
}

function EveryoneCard({ data, save, busy }: { data: PorchAdminSettings; save: Save; busy: boolean }) {
  return (
    <Rows title="The group everyone is in" hint="Nobody can leave it, but people can keep it out of their feed.">
      <Words
        at="porch-everyone"
        title="Its name"
        value={data.everyone_name}
        maxLength={80}
        placeholder="Everyone"
        disabled={busy}
        onSave={(v) => {
          if (!v) return false;
          save({ everyone_name: v });
        }}
      />
      <Words at="porch-emoji" title="Its picture" detail="One emoji" value={data.everyone_emoji} maxLength={16} disabled={busy} onSave={(v) => save({ everyone_emoji: v })} />
    </Rows>
  );
}

function ReportsCard({ everyone }: { everyone: string }) {
  const qc = useQueryClient();
  const open = useQuery({ queryKey: REPORTS_KEY, queryFn: porchAdminApi.reports });
  const handled = useQuery({ queryKey: HANDLED_KEY, queryFn: porchAdminApi.handled });
  const done = () => {
    void qc.invalidateQueries({ queryKey: REPORTS_KEY });
    void qc.invalidateQueries({ queryKey: HANDLED_KEY });
    void qc.invalidateQueries({ queryKey: KEY });
  };
  return (
    <SettingsCard title="Reports" icon={<Flag className="h-4 w-4" />} headerExtra={open.data && open.data.length > 0 ? <span className="text-xs text-[var(--text-muted)]">{open.data.length} waiting</span> : undefined}>
      <div className="flex flex-col gap-4">
        <p className="ui-small">
          What people reported in {everyone}. You see why, never who. Removing takes it out of {everyone} only, and tells the person your reason. Reports in other groups go to those groups' own admins and never show here.
        </p>
        {open.isPending ? (
          <SkeletonRows count={3} label="Loading" />
        ) : open.isError ? (
          <p className="text-sm text-[var(--text-muted)]">Couldn't load the reports.</p>
        ) : open.data.length === 0 ? (
          <EmptyState compact title="Nothing has been reported" />
        ) : (
          <ul className="flex flex-col gap-3" aria-label="Waiting reports">
            {open.data.map((r) => (
              <ReportRow key={r.id} r={r} everyone={everyone} onDone={done} />
            ))}
          </ul>
        )}
        {handled.data && handled.data.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer text-[var(--text-muted)] hover:text-[var(--text)]">Recently handled ({handled.data.length})</summary>
            <ul className="mt-2 flex flex-col divide-y divide-[var(--border)]">
              {handled.data.map((h) => (
                <li key={h.id} className="py-1.5 text-xs text-[var(--text-muted)]">
                  <span className="font-medium text-[var(--text)]">{h.status === "removed" ? "Removed" : "Kept"}</span> a {h.target_type}
                  {h.handled_by ? ` · by ${h.handled_by.name}` : ""} · {when(h.handled_at)}
                  {h.note ? ` · “${h.note}”` : ""}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </SettingsCard>
  );
}

function ReportRow({ r, everyone, onDone }: { r: ReportItem; everyone: string; onDone: () => void }) {
  const t = r.target;
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const decide = async (action: "remove" | "keep") => {
    if (action === "remove" && !t.gone && !reason.trim()) {
      toast.error("Say why. The person who posted it will see this.");
      return;
    }
    setBusy(true);
    try {
      const out = await porchAdminApi.decide(r.id, action, reason.trim());
      const who = t.author?.name ?? "They";
      if (t.gone) toast.success("Report closed.");
      else if (action === "keep") toast.success("Kept. The report is closed.");
      else if (t.type === "comment") toast.success(`Comment removed. ${who} has been told why.`);
      else if (out.deleted) toast.success(`Removed. It was only in ${everyone}, so it's gone. ${who} has been told why.`);
      else toast.success(`Removed from ${everyone}. It stays in ${who}'s other groups, and ${who} has been told why.`);
      onDone();
    } catch (err) {
      toast.error(apiErrorMessage(err, "Couldn't do that. Try again."));
    } finally {
      setBusy(false);
    }
  };
  // Only the admin's own groups are ever named.
  const where = t.groups ? t.groups.named.map((g) => g.name).join(", ") : "";
  return (
    <li data-report={r.id} className="flex flex-col gap-3 rounded-xl border border-[var(--border)] p-3">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 text-[var(--text-muted)]" aria-hidden>
          {t.type === "comment" ? <MessageCircle className="h-4 w-4" /> : <ImageIcon className="h-4 w-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm text-[var(--text)]">
            {t.gone ? <>A reported {t.type}</> : <><b className="font-semibold">{t.author?.name ?? "Someone"}</b>'s {t.type}</>}
            {where && <span className="text-[var(--text-muted)]"> · in {where}</span>}
            {t.created_at && <span className="text-[var(--text-muted)]"> · {when(t.created_at)}</span>}
          </p>
          {t.gone ? (
            <p className="mt-1 text-sm italic text-[var(--text-muted)]">It's been deleted, or it isn't in {everyone} any more. Close the report.</p>
          ) : (
            <>
              {t.post_body && <p className="mt-1 truncate text-xs text-[var(--text-muted)]">On the post: {t.post_body}</p>}
              {t.body && <p className="mt-1 whitespace-pre-wrap break-words rounded-lg bg-[var(--surface-2)] p-2 text-sm text-[var(--text)]">{t.body}</p>}
              {t.media && t.media.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {t.media.slice(0, 6).map((m, i) =>
                    m.thumb ? (
                      <a key={i} href={m.preview ?? m.thumb} target="_blank" rel="noreferrer" title="Open larger">
                        <img src={m.thumb} alt={m.alt || `Photo ${i + 1} of the post`} className="h-20 w-20 rounded-lg object-cover" />
                      </a>
                    ) : null,
                  )}
                </div>
              )}
            </>
          )}
          <ul className="mt-2 flex flex-col gap-1">
            {r.reports.map((x) => (
              <li key={x.id} className="text-xs text-[var(--text-muted)]">
                Reported {when(x.created_at)}
                {x.reason ? `: “${x.reason}”` : " (no reason given)"}
              </li>
            ))}
          </ul>
        </div>
      </div>
      {!t.gone && (
        <Field label="Reason, if you remove it (they'll see this)">
          <TextInput value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="Please keep it friendly" />
        </Field>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {t.gone ? (
          <Button size="sm" disabled={busy} onClick={() => void decide("keep")}>
            Close report
          </Button>
        ) : (
          <>
            <Button size="sm" disabled={busy} onClick={() => void decide("keep")}>
              Keep it
            </Button>
            <Button size="sm" variant="danger" disabled={busy} onClick={() => void decide("remove")}>
              {t.type === "comment" ? "Remove comment" : `Remove from ${everyone}`}
            </Button>
          </>
        )}
      </div>
    </li>
  );
}
