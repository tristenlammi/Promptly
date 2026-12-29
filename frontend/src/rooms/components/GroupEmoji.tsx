/**
 * A group's own emoji. Everybody in it uses them (``:name:`` in a message, or
 * as a reaction); those who look after the group add, rename and delete them.
 */
import { useQueryClient } from "@tanstack/react-query";
import { ImagePlus, Pencil, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { roomsApi, type Space, type SpaceEmoji } from "@/api/rooms";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { Field, TextInput } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { promptText } from "@/components/shared/PromptDialog";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { BOOTSTRAP_KEY } from "../cache";

const NAME_OK = /^[a-z0-9_]{2,30}$/;
const RULE = "Two letters or more: a to z, numbers and _";
/** ``Party Time`` → ``party_time``. */
const clean = (v: string) => v.toLowerCase().replace(/[\s-]+/g, "_").replace(/[^a-z0-9_]/g, "").slice(0, 30);

export function GroupEmoji({ group }: { group: Space }) {
  const qc = useQueryClient();
  const boss = group.role === "owner" || group.role === "admin";
  const emojis = group.emojis ?? [];
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!file) return setUrl(null);
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  const run = async (what: () => Promise<unknown>, sorry: string) => {
    try {
      await what();
      await qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      return true;
    } catch (err) {
      toast.error(apiErrorMessage(err, sorry));
      return false;
    }
  };
  const add = async () => {
    if (!file || !NAME_OK.test(name) || busy) return;
    setBusy(true);
    if (await run(() => roomsApi.addEmoji(group.id, name, file), "That emoji couldn't be added. Try another picture.")) {
      setFile(null);
      setName("");
    }
    setBusy(false);
  };
  const rename = async (e: SpaceEmoji) => {
    const next = await promptText({ title: "What's it called?", label: "Name", initialValue: e.name, confirmLabel: "Save", validate: (v) => (NAME_OK.test(clean(v)) ? null : RULE) });
    if (next && clean(next) !== e.name) await run(() => roomsApi.renameEmoji(e.id, clean(next)), "It couldn't be renamed. Try again.");
  };
  const remove = async (e: SpaceEmoji) => {
    if (await confirm({ title: `Delete ${e.name}?`, message: "Where it was used, its name stands from then on.", confirmLabel: "Delete", danger: true })) await run(() => roomsApi.deleteEmoji(e.id), "It couldn't be deleted. Try again.");
  };

  return (
    <div className="flex flex-col gap-4 pb-1">
      {boss ? (
        <form
          className="flex items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <button type="button" className="rm-emoji-pick" aria-label={file ? "Choose another picture" : "Choose a picture"} onClick={() => input.current?.click()}>
            {url ? <img src={url} alt="" /> : <ImagePlus aria-hidden />}
          </button>
          <input
            ref={input}
            type="file"
            hidden
            accept="image/png,image/jpeg,image/gif,image/webp"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              e.target.value = "";
              if (!f) return;
              setFile(f);
              if (!name) setName(clean(f.name.replace(/\.[^.]+$/, "")));
            }}
          />
          <div className="min-w-0 flex-1">
            <Field label="Name">
              <TextInput value={name} maxLength={30} placeholder="party" onChange={(e) => setName(clean(e.target.value))} />
            </Field>
          </div>
          <Button type="submit" variant="primary" disabled={!file || !NAME_OK.test(name)} loading={busy}>
            Add
          </Button>
        </form>
      ) : (
        <p className="ui-small">Whoever looks after the group adds them. Everybody here can use them.</p>
      )}
      {emojis.length > 0 ? (
        <ul>
          {emojis.map((e) => (
            <li key={e.id} className="flex min-h-[52px] items-center gap-3">
              <img src={e.url} alt="" className="h-8 w-8 shrink-0 object-contain" />
              <span className="min-w-0 flex-1 truncate">{e.name}</span>
              {boss && (
                <>
                  <IconButton label={`Rename ${e.name}`} icon={Pencil} onClick={() => void rename(e)} />
                  <IconButton label={`Delete ${e.name}`} icon={Trash2} onClick={() => void remove(e)} />
                </>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="ui-small">None yet. A small square picture works best.</p>
      )}
    </div>
  );
}
