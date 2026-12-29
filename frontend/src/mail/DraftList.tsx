import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, FileText, Paperclip, PencilLine, Trash2, TriangleAlert } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { IconButton } from "@/components/shared/IconButton";
import { SkeletonAvatarRows } from "@/components/shared/Skeleton";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { mailApi, shortWhen, type DraftRow } from "./api";
import { thisDevice } from "./keeper";
import { hintWords, whenWords } from "./later";

/** "From your phone", when it wasn't this one. */
function wherefrom(d: DraftRow): string {
  if (!d.id) return "From another mail app";
  return d.device && d.device !== thisDevice() ? `From your ${d.device}` : "";
}

/** Everything you've started and not sent, from any device. */
export function DraftList({ account, colourOf, onOpen, onStop, onWrite }: { account?: string; colourOf: (id: string) => string | undefined; onOpen: (d: DraftRow) => void; onStop: (outboxId: string) => void; onWrite: () => void }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["mail-drafts", account], queryFn: () => mailApi.drafts(account), refetchInterval: 20_000 });
  const [timed, setTimed] = useState<DraftRow | null>(null);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["mail-drafts"] });
    void qc.invalidateQueries({ queryKey: ["mail-overview"] });
  };
  const idOf = (d: DraftRow) => d.id ?? d.message_id ?? "";
  const back = (id: string) => setGone((v) => new Set([...v].filter((x) => x !== id)));
  const throwAway = async (d: DraftRow) => {
    const id = d.id;
    if (!id) return;
    setGone((v) => new Set(v).add(id));
    try {
      await mailApi.throwAwayDraft(id);
      toast.success("Thrown away", { action: { label: "Undo", onClick: () => void mailApi.restoreDraft(id).then(() => { back(id); refresh(); }).catch((e) => toast.error(apiErrorMessage(e, "Couldn't bring that back."))) } });
    } catch (e) {
      back(id);
      toast.error(apiErrorMessage(e, "Couldn't throw that away."));
    }
    refresh();
  };
  const again = async (d: DraftRow) => {
    if (!d.going) return;
    try {
      await mailApi.retrySend(d.going.id);
      toast.info("Trying again…");
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't try that again."));
    }
    refresh();
  };
  if (isLoading) return <div className="px-5 pt-3"><SkeletonAvatarRows /></div>;
  const drafts = data ?? [];
  if (drafts.length === 0) {
    return <EmptyState className="mt-10" icon={<FileText className="h-5 w-5" />} title="No drafts" description="What you start on one device is here on the others." action={<Button leftIcon={<PencilLine size={16} />} onClick={onWrite}>Write an email</Button>} />;
  }
  return (
    <div role="list" aria-label="Drafts">
      {drafts.map((d, i) => {
        const id = idOf(d);
        const failed = d.going?.status === "failed";
        const colour = colourOf(d.account_id);
        const Icon = failed ? TriangleAlert : d.going ? CalendarClock : FileText;
        const from = wherefrom(d);
        return (
          <div key={id} role="listitem" className="em-wrap" data-gone={gone.has(id) || undefined} data-last={i === drafts.length - 1 || undefined}>
            <div>
              <div className="em-row">
                <span className="em-pf"><span className="em-face" style={{ width: 40, height: 40, ...(failed ? { background: "var(--danger-soft)", color: "var(--danger-ink)" } : {}) }}><Icon size={18} aria-hidden /></span>{colour && <span aria-hidden className="em-box" style={{ background: colour }} />}</span>
                <div className="em-main">
                  <button type="button" className="em-rb" onClick={() => (d.going && !failed ? setTimed(d) : onOpen(d))}>
                    <span className="em-l1">
                      <span className="em-who">{d.to ? `To ${d.to.replace(/[,;\s]+$/, "")}` : "To nobody yet"}</span>
                      <span className="em-when">{d.files > 0 && <Paperclip size={14} aria-label={`${d.files} file${d.files === 1 ? "" : "s"}`} />}{d.going && !failed ? `Goes ${hintWords(new Date(d.going.at))}` : shortWhen(d.at)}</span>
                    </span>
                    <span className="em-mid">
                      <span className="em-sj">{d.subject || "No subject"}</span>
                      <span className="em-gs">{failed ? `Not sent. ${d.going?.error ?? ""}` : d.snippet || from || "Nothing written yet"}</span>
                      {from && d.snippet && !failed && <span className="em-tags"><span className="em-place">{from}</span></span>}
                    </span>
                  </button>
                  {failed && <div className="em-extra"><button type="button" className="em-pill" onClick={() => void again(d)}>Try again</button><button type="button" className="em-pill" onClick={() => onOpen(d)}>Change it</button></div>}
                </div>
                {d.id && !d.going && <IconButton label="Throw away" icon={Trash2} className="mt-2 !text-[var(--text-muted)]" onClick={() => void throwAway(d)} />}
              </div>
            </div>
          </div>
        );
      })}
      {timed?.going && (
        <Dialog open size="sm" title={`Goes ${whenWords(new Date(timed.going.at))}`} onClose={() => setTimed(null)}
          footer={<><Button variant="ghost" onClick={() => { onStop(timed.going!.id); setTimed(null); }}>Stop it, and go on writing</Button><Button variant="primary" onClick={() => setTimed(null)}>Let it go</Button></>}
        >
          <p className="font-medium">{timed.subject || "No subject"}</p>
          <p className="text-[var(--text-muted)]">To {timed.to}</p>
        </Dialog>
      )}
    </div>
  );
}
