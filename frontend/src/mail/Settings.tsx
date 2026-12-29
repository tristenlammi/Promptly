import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import { ModelSelector } from "@/components/chat/ModelSelector";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { Dialog } from "@/components/shared/Dialog";
import { Field, TextArea, TextInput } from "@/components/shared/Field";
import { Segmented } from "@/components/shared/Segmented";
import { ToggleRow } from "@/components/shared/Toggle";
import { SuggestionsSheet } from "@/components/today/Suggestions";
import { useSelectedModel } from "@/store/modelStore";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { Colours, Mailboxes } from "./AccountSheet";
import { mailApi, type MailAccount, type MailSettings, type NotifyAbout } from "./api";
import { SortingWords } from "./Sheets";

const ABOUT: { value: NotifyAbout; label: string }[] = [{ value: "people", label: "People" }, { value: "all", label: "Everything" }, { value: "none", label: "Nothing" }];

function Setting({ title, about, children }: { title: string; about?: ReactNode; children: ReactNode }) {
  return <div className="em-set" role="group" aria-label={title}><p>{title}</p>{about && <small>{about}</small>}{children}</div>;
}

/** How Mail looks and behaves for you, on every device. */
export function MailSettingsSheet({ phone, accounts, onAdd, onEdit, onClose }: { phone: boolean; accounts: MailAccount[]; onAdd: () => void; onEdit: (a: MailAccount) => void; onClose: () => void }) {
  const qc = useQueryClient();
  const model = useSelectedModel();
  const { data } = useQuery({ queryKey: ["mail-settings"], queryFn: mailApi.settings });
  const [suggestions, setSuggestions] = useState(false);
  // Straight away: what's behind this changes as you choose.
  const change = useMutation({
    mutationFn: ({ job }: { now: Partial<MailSettings>; job: () => Promise<MailSettings> }) => job(),
    onMutate: ({ now }) => {
      const before = qc.getQueryData<MailSettings>(["mail-settings"]);
      qc.setQueryData<MailSettings>(["mail-settings"], (old) => (old ? { ...old, ...now } : old));
      return before;
    },
    onSuccess: (next) => {
      qc.setQueryData(["mail-settings"], next);
      void qc.invalidateQueries({ queryKey: ["mail-overview"] });
    },
    onError: (e, _v, before) => {
      qc.setQueryData(["mail-settings"], before);
      toast.error(apiErrorMessage(e, "Couldn't change that."));
    },
  });
  const notify = useMutation({
    mutationFn: async (about: NotifyAbout) => { for (const a of accounts) await mailApi.editAccount(a.id, { notify_about: about }); },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't change that.")),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["mail-overview"] }),
  });
  if (suggestions) return <SuggestionsSheet onClose={() => setSuggestions(false)} />;
  const set = <K extends keyof MailSettings>(key: K, value: MailSettings[K], job: () => Promise<MailSettings>) => change.mutate({ now: { [key]: value } as Partial<MailSettings>, job });
  const about = notify.isPending ? notify.variables : accounts.every((a) => a.notify_about === accounts[0]?.notify_about) ? accounts[0]?.notify_about : undefined;
  const sorting = Boolean(data?.sorting);
  return (
    <Dialog open size="sm" title="Mail settings" onClose={onClose}>
      <Setting title="Your mailboxes"><Mailboxes accounts={accounts} onAdd={onAdd} onEdit={onEdit} /></Setting>
      {data && (
        <>
          <Setting title="Notify me about" about={about ? "Newsletters and receipts never make a sound." : "Your mailboxes differ. Choose here to make them the same."}>
            <Segmented label="Notify me about" value={about ?? ("" as NotifyAbout)} onChange={(v) => notify.mutate(v)} options={ABOUT} />
          </Setting>
          {phone ? (
            <Setting title="Swipe left" about="A long swipe always deletes. A swipe to the right means done.">
              <Segmented label="Swipe left" value={data.swipe} onChange={(v) => set("swipe", v, () => mailApi.setSwipe(v))} options={[{ value: "later", label: "Later" }, { value: "delete", label: "Delete" }]} />
            </Setting>
          ) : (
            <Setting title="Layout">
              <Segmented label="Layout" value={data.layout} onChange={(v) => set("layout", v, () => mailApi.setLayout(v))} options={[{ value: "split", label: "Side by side" }, { value: "full", label: "Full list" }]} />
            </Setting>
          )}
          <Setting title="Newest email in a conversation">
            <Segmented label="Newest email in a conversation" value={data.newest ?? "top"} onChange={(v) => set("newest", v, () => mailApi.setNewest(v))} options={[{ value: "top", label: "At the top" }, { value: "bottom", label: "At the bottom" }]} />
          </Setting>
          {!phone && (
            <Setting title="Write a reply">
              <Segmented label="Write a reply" value={data.reply_in ?? "inline"} onChange={(v) => set("reply_in", v, () => mailApi.setReplyIn(v))} options={[{ value: "inline", label: "In the email" }, { value: "window", label: "In a window" }]} />
            </Setting>
          )}
          <Setting title="Undo sending" about="How long an email waits before it really goes.">
            <Segmented label="Undo sending" value={String(data.undo_seconds)} onChange={(v) => set("undo_seconds", Number(v), () => mailApi.setUndo(Number(v)))} options={[5, 10, 20, 30].map((s) => ({ value: String(s), label: `${s} s` }))} />
          </Setting>
          <div className="em-set">
            <ToggleRow className="-mx-2.5" title="AI helps sort my mail" checked={sorting} disabled={change.isPending || (!sorting && !model)} onChange={(on) => set("sorting", on && model ? { provider_id: model.provider_id, model_id: model.model_id } : null, () => mailApi.setSorting(on && model ? { provider_id: model.provider_id, model_id: model.model_id } : {}))} />
            {!sorting && model && <SortingWords model={model} />}
            {sorting && data.sorting?.model_id !== model?.model_id && <small>It uses {data.sorting?.model_id}. For another one, choose it here, then turn this off and on.</small>}
            <div className="flex justify-end"><ModelSelector floating /></div>
          </div>
          <div className="em-set"><p>Suggestions on Today</p><small>Notices a dinner or a bill in an email, and offers to add it.</small><Button className="justify-self-start" onClick={() => setSuggestions(true)}>Set up</Button></div>
        </>
      )}
    </Dialog>
  );
}

/** One mailbox: how you appear, a new password when it changes, and taking it out of Promptly. */
export function EditMailboxSheet({ account, onClose, onRemoved }: { account: MailAccount; onClose: () => void; onRemoved: (id: string) => void }) {
  const qc = useQueryClient();
  const [short, setShort] = useState(account.name);
  const [name, setName] = useState(account.display_name);
  const [colour, setColour] = useState(account.color);
  const [signature, setSignature] = useState(account.signature);
  const [about, setAbout] = useState(account.notify_about);
  const [password, setPassword] = useState("");
  const wrong = account.status === "error";
  const save = useMutation({
    mutationFn: () => mailApi.editAccount(account.id, { name: short.trim(), display_name: name, color: colour, signature, notify_about: about, ...(password ? { password } : {}) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["mail-overview"] });
      onClose();
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't save that.")),
  });
  const remove = async () => {
    const [drafts, overview] = await Promise.all([mailApi.drafts(account.id).catch(() => []), mailApi.overview().catch(() => null)]);
    const written = drafts.filter((d) => d.id && !d.going).length;
    const going = drafts.filter((d) => d.going && d.going.status !== "failed").length;
    const lost = [written && `${written} draft${written === 1 ? "" : "s"}`, going && `${going} email${going === 1 ? "" : "s"} waiting to go`].filter(Boolean).join(" and ");
    const ok = await confirm({
      title: `Take ${account.email} out of Promptly?`,
      message: `Your mail stays in the mailbox itself.${lost ? ` ${lost} here would be lost.` : ""}${overview && overview.accounts.length === 1 ? " It's your only mailbox here." : ""}`,
      confirmLabel: "Take it out",
      danger: true,
    });
    if (!ok) return;
    try {
      await mailApi.removeAccount(account.id);
      onRemoved(account.id);
      onClose();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't remove that mailbox."));
    }
  };
  const field = (
    <Field label={wrong ? "New password" : "New password, if it has changed"} hint={wrong && /gmail|googlemail/i.test(account.email) ? "Google wants an app password here, not your usual one. Changing your security settings at Google removes the old ones: make a new one at myaccount.google.com/apppasswords and paste it in." : undefined}>
      <TextInput type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" data-autofocus={wrong || undefined} />
    </Field>
  );
  return (
    <Dialog open size="sm" title={account.email} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Save</Button></>}>
      <div className="grid gap-3">
        {wrong && account.status_detail && <p className="rounded-xl bg-[var(--danger-soft)] p-3 text-sm">{account.status_detail}</p>}
        {/* First, when the mailbox has stopped letting us in: it's what you came here for. */}
        {wrong && field}
        <Field label="What you call it here"><TextInput value={short} onChange={(e) => setShort(e.target.value)} maxLength={20} placeholder={account.name ? "Work" : account.short} autoComplete="off" /></Field>
        <Field label="Your name, as people will see it"><TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></Field>
        <Field label="Under your emails"><TextArea value={signature} onChange={(e) => setSignature(e.target.value)} rows={3} maxLength={10_000} /></Field>
        <div className="grid gap-1.5"><span className="ui-small font-medium">Colour</span><Colours value={colour} onChange={setColour} /></div>
        <div className="grid gap-1.5"><span className="ui-small font-medium">Notify me about</span><Segmented label="Notify me about" className="w-full" value={about} onChange={setAbout} options={ABOUT} /></div>
        {!wrong && field}
        <Button variant="ghost" className="justify-self-start !px-0 !text-[var(--danger-ink)]" onClick={() => void remove()}>Take this mailbox out</Button>
      </div>
    </Dialog>
  );
}
