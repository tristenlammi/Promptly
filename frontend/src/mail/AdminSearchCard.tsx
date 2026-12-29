import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Row as RowOf, Rows, Switch } from "@/settings/parts";
import { notesApi } from "@/notes/api";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { mailApi } from "./api";

interface Status {
  ready: boolean;
  on: boolean;
  local: boolean;
  provider: string;
  model: string;
  indexed: number;
  total: number;
}

/**
 * AI search: the admin's choice, for everyone on this Promptly. Mail and
 * Notes each have their own switch (notes are more personal than mail),
 * with the same rule: on for an indexer on this network, off for a cloud
 * one until the admin agrees. Only totals are shown, never anyone's items.
 */
export function AiSearchCard() {
  const qc = useQueryClient();
  const mail = useQuery({
    queryKey: ["mail-ai-search"],
    queryFn: mailApi.aiSearch,
    refetchInterval: (q) => (q.state.data?.on && q.state.data.indexed < q.state.data.total ? 10_000 : false),
  });
  const notes = useQuery({
    queryKey: ["notes-ai-search"],
    queryFn: notesApi.aiSearch,
    refetchInterval: (q) => (q.state.data?.on && q.state.data.indexed < q.state.data.total ? 10_000 : false),
  });
  const setMail = useMutation({
    mutationFn: mailApi.setAiSearch,
    onSuccess: (next) => qc.setQueryData(["mail-ai-search"], next),
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't change that.")),
  });
  const setNotes = useMutation({
    mutationFn: notesApi.setAiSearch,
    onSuccess: (next) => {
      qc.setQueryData(["notes-ai-search"], next);
      void qc.invalidateQueries({ queryKey: ["notes-my-search"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't change that.")),
  });
  const any = mail.data ?? notes.data;
  if (!any) return null;
  if (!any.ready)
    return (
      <Rows title="Find by meaning">
        <RowOf title="Mail and Notes" detail="Choose an embedding model above first. Until then, search looks for the exact words." />
      </Rows>
    );
  return (
    <Rows title="Find by meaning" hint={any.local ? "Not only the exact words. The model runs on your own network, so nothing leaves it." : `Not only the exact words. The model is at ${any.provider}, a cloud service.`}>
      {mail.data && (
        <One data={mail.data} at="meaning-mail" label="In Mail" noun="emails" pending={setMail.isPending} onChange={(on) => setMail.mutate(on)} cloud="The text of everybody's email, and of who writes to them, goes to that service." />
      )}
      {notes.data && (
        <One data={notes.data} at="meaning-notes" label="In Notes" noun="notes" pending={setNotes.isPending} onChange={(on) => setNotes.mutate(on)} cloud="The words of everybody's notes go to that service." extra="Each person can keep their own notes out." />
      )}
    </Rows>
  );
}

function One({ data, at, label, noun, pending, onChange, cloud, extra = "" }: { data: Status; at: string; label: string; noun: string; pending: boolean; onChange: (on: boolean) => void; cloud: string; extra?: string }) {
  const state = !data.on ? "" : data.indexed < data.total ? `${data.indexed} of ${data.total} ${noun} are ready.` : `All ${data.total} ${noun} are ready.`;
  return <Switch at={at} title={label} detail={[data.local ? "" : cloud, extra, state].filter(Boolean).join(" ") || undefined} checked={data.on} disabled={pending} onChange={onChange} />;
}
