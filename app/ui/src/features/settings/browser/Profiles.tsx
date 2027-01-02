import { Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { PROFILE_ICONS, ProfileTile } from "@/features/browser/Profiles";
import { Button, Checkbox, ConfirmDialog, IconButton, Input, Popover, Select, Switch, toast } from "@/components/ui";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { plural } from "@/lib/format";
import { getShell, shellError, type PpWebArgs, type PpWebProfiles, type PpWebVault } from "@/lib/shell";
import { keyText } from "@/lib/keys/chords";
import { Row } from "../ui";

const COLOURS = ["Clay", "Ochre", "Moss", "Teal", "Blue", "Plum"];
type One = PpWebProfiles["list"][number];

/** More than one profile: off until it's turned on here, and until then nothing else mentions it. */
export function Profiles() {
  const [now, setNow] = useState<PpWebProfiles | null>(null);
  const [vaults, setVaults] = useState<PpWebVault[] | null>(null);
  const [remove, setRemove] = useState<(One & { tabs: number; chats: number }) | null>(null);
  const run = useCallback(async (op: string, args?: PpWebArgs): Promise<unknown> => {
    try {
      const said = await getShell()?.web?.(op, args);
      if (said && typeof said === "object" && "list" in said) setNow(said as PpWebProfiles);
      return said ?? null;
    } catch (e) {
      toast.error(shellError(e));
      return undefined;
    }
  }, []);
  useEffect(() => void run("profiles"), [run]);
  const on = now?.on === true;
  // Locked, or not set up: then all of them is all there is to say.
  useEffect(() => {
    if (!on) return;
    const look = () => void Promise.resolve(getShell()?.web?.("profile-vaults")).then((v) => setVaults(Array.isArray(v) ? (v as PpWebVault[]) : []), () => setVaults([]));
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [on]);

  const add = async () => {
    const used = now!.list.map((p) => p.colour);
    const colour = [5, 3, 6, 4, 2, 1].find((c) => !used.includes(c)) ?? 5;
    const work = !now!.list.some((p) => p.icon === "work");
    const made = await run("profile-add", { text: work ? "Work" : "New profile", colour, kind: work ? "work" : "star" });
    if (typeof made === "number") await run("profiles");
  };
  const ask = async (p: One) => {
    const holds = (await run("profile-holds", { id: p.no })) as { tabs: number; chats: number } | null | undefined;
    if (holds) setRemove({ ...p, ...holds });
  };

  return (
    <>
      <Row label="Use more than one profile" hint="To keep work apart from home, for example. Each profile has its own tabs, sign-ins, history and site permissions." htmlFor="profiles-on">
        <Switch id="profiles-on" aria-label="Use more than one profile" checked={on} onChange={(v) => void run("profiles-on", { on: v })} />
      </Row>
      {on ? (
        <>
          <ul aria-label="Profiles" className="mt-1">
            {now!.list.map((p) => (
              <Entry key={p.no} profile={p} vaults={vaults} run={run} onRemove={p.no === 0 ? undefined : () => void ask(p)} />
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button icon={<Plus />} disabled={now!.list.length >= now!.most} onClick={() => void add()}>
              Add a profile
            </Button>
            <p className="min-w-0 flex-1 text-xs text-fg-subtle">Change profile from the button under your tabs, or with {keyText("mod+shift+m")}. If you turn this off, your first profile is shown and the others are kept for when you turn it on again.</p>
          </div>
        </>
      ) : null}
      <ConfirmDialog
        open={!!remove}
        onOpenChange={(o) => !o && setRemove(null)}
        title={`Delete the profile "${remove?.name ?? ""}"?`}
        description={
          <>
            Gone for good: {remove?.tabs ? `${plural(remove.tabs, "open tab")}, ` : ""}its history, closed tabs, site icons and site permissions{remove?.chats ? `, and ${plural(remove.chats, "chat")} you had there` : ""}. You are signed out of every site there.
            <br />
            <br />
            Kept: files you downloaded, your passwords, and the bookmarks in your vault.
          </>
        }
        confirmLabel="Delete the profile"
        destructive
        onConfirm={async () => {
          const said = (await run("profile-remove", { id: remove!.no })) as { chats: string[]; left: boolean } | null | undefined;
          if (!said) return;
          for (const id of said.chats) await call("threads.delete", { thread_id: id, remove_worktree: false, force: true }).catch(() => undefined);
          if (said.left) toast.success("The profile is deleted. The last of its files go when Promptly starts again.");
          await run("profiles");
        }}
      />
    </>
  );
}

function Entry({ profile: p, vaults, run, onRemove }: { profile: One; vaults: PpWebVault[] | null; run: (op: string, args?: PpWebArgs) => Promise<unknown>; onRemove?: () => void }) {
  const [name, setName] = useState(p.name);
  useEffect(() => setName(p.name), [p.name]);
  const set = (args: PpWebArgs) => void run("profile-set", { id: p.no, ...args });
  const many = (vaults?.length ?? 0) > 1;
  const writes = vaults?.filter((v) => v.writes) ?? [];
  const own = writes.find((v) => v.own);
  const saves = writes.find((v) => v.id === p.saves) ?? own;
  return (
    <li className="border-b border-border-subtle py-3">
      <div className="flex items-center gap-2">
        <Popover
          className="w-56 p-3"
          trigger={
            <button type="button" className="rounded-lg focus-ring" title="Colour and picture" aria-label={`Colour and picture of ${p.name}`}>
              <ProfileTile of={p} size={30} />
            </button>
          }
        >
          <div role="group" aria-label="Colour" className="flex justify-between">
            {COLOURS.map((c, i) => (
              <button key={c} type="button" aria-label={c} title={c} aria-pressed={p.colour === i + 1} className={cn("size-7 rounded-full focus-ring", p.colour === i + 1 && "ring-2 ring-fg ring-offset-2 ring-offset-overlay")} style={{ background: `var(--tile-${i + 1})` }} onClick={() => set({ colour: i + 1 })} />
            ))}
          </div>
          <div role="group" aria-label="Picture" className="mt-3 grid grid-cols-4 gap-1">
            {Object.entries(PROFILE_ICONS).map(([id, { icon: Icon, label }]) => (
              <button key={id} type="button" aria-label={label} title={label} aria-pressed={p.icon === id} className={cn("grid h-9 place-items-center rounded-md text-fg-muted hover:bg-hover focus-ring", p.icon === id && "bg-active text-fg")} onClick={() => set({ kind: id })}>
                <Icon className="size-4" />
              </button>
            ))}
          </div>
        </Popover>
        <Input aria-label={`Name of ${p.name}`} maxLength={30} className="w-56" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() !== p.name && set({ text: name })} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
        <span className="min-w-0 flex-1 truncate text-xs text-fg-subtle">{p.no === 0 ? "Your first profile" : ""}</span>
        {onRemove ? <IconButton label={`Delete ${p.name}`} icon={<Trash2 />} onClick={onRemove} /> : null}
      </div>
      {many ? (
        <div className="mt-2.5 grid gap-x-6 gap-y-2 pl-[38px] sm:grid-cols-2">
          <div role="group" aria-label={`Passwords offered in ${p.name}`}>
            <p className="mb-1.5 text-xs text-fg-subtle">Passwords it offers</p>
            <div className="flex flex-col gap-1.5">
              {vaults!.map((v) => {
                const all = vaults!.map((x) => x.id);
                const have = p.offers ?? all;
                return (
                  <Checkbox
                    key={v.id}
                    label={v.name}
                    checked={have.includes(v.id)}
                    onChange={(yes) => {
                      const next = all.filter((id) => (id === v.id ? yes : have.includes(id)));
                      // All of them stays all of them when another vault is made.
                      set({ call: { offers: next.length === all.length ? null : next } });
                    }}
                  />
                );
              })}
            </div>
          </div>
          <div>
            <p className="mb-1.5 text-xs text-fg-subtle">New logins and bookmarks go to</p>
            <Select aria-label={`Where new logins of ${p.name} go`} value={saves?.id} onChange={(v) => set({ call: { saves: v === own?.id ? null : v } })} options={writes.map((v) => ({ value: v.id, label: v.name }))} className="w-48" />
            {saves && !saves.mine ? <p className="mt-1.5 text-xs text-fg-subtle">You share this vault, so bookmarks stay in your own.</p> : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}
