// Who can use what, by name. The server knows who shares a vault with whom, so asking it for the
// names tells it nothing new. They're kept sealed on the device for when it can't be reached.
import { useCallback, useEffect, useRef, useState } from "react";

import type { Item } from "../core/model";
import { andList } from "../core/show";
import type { VaultClient, VaultInfo } from "../core/vault";

/** `yes`: they've said yes to it, so it's on their devices. */
export type Member = { id: string; name: string; yes: boolean };
export type Person = { id: string; username: string; has_vault: boolean; home?: boolean };
type Known = { people: Person[]; members: Record<string, Member[]> };

export type People = {
  /** Everyone else on this Promptly. */
  all: Person[];
  /** The vaults this person can open and hasn't hidden, their own first. */
  vaults: VaultInfo[];
  /** Vaults somebody else would like them to open. */
  invited: VaultInfo[];
  /** Everybody but them who can use what's in that vault. */
  inVault: (vaultId: string) => Member[];
  of: (item: Item) => Member[];
  /** "Sam and Nia", "Everyone at home", or a shared vault's own name. */
  nameOf: (vaultId: string) => string;
  refresh: () => Promise<void>;
};

const NOTE = "people";

export function usePeople(vault: VaultClient, version: number): People {
  const [known, setKnown] = useState<Known>({ people: [], members: {} });
  const [vaults, setVaults] = useState<VaultInfo[]>([]);
  const [invited, setInvited] = useState<VaultInfo[]>([]);
  const asked = useRef("");

  const load = useCallback(async () => {
    const open = (await vault.vaults()).filter((v) => v.accepted && !v.hidden && v.kind !== "personal");
    const me = vault.userId;
    const [people, ...lists] = await Promise.all([vault.api.request<Person[]>("GET", "/people"), ...open.map((v) => vault.api.members(v.id).catch(() => null))]);
    setKnown((was) => {
      const next: Known = { people, members: {} };
      open.forEach((v, i) => (next.members[v.id] = lists[i]?.filter((m) => m.user_id !== me).map((m) => ({ id: m.user_id, name: m.username, yes: m.accepted })) ?? was.members[v.id] ?? []));
      void vault.putNote(NOTE, next).catch(() => undefined);
      return next;
    });
  }, [vault]);

  const refresh = useCallback(() => load().catch(() => undefined), [load]);

  useEffect(() => {
    void vault.getNote<Known>(NOTE).then((k) => k && setKnown((was) => (was.people.length ? was : k))).catch(() => undefined);
  }, [vault]);

  useEffect(() => {
    let live = true;
    void vault.vaults().then((all) => {
      if (!live) return;
      setVaults(all.filter((v) => (v.accepted || v.kind === "personal") && !v.hidden).sort((a, b) => Number(b.kind === "personal") - Number(a.kind === "personal")));
      setInvited(all.filter((v) => v.kind === "shared" && !v.accepted));
      const key = all.map((v) => `${v.id}${v.accepted ? 1 : 0}`).sort().join();
      if (key !== asked.current) {
        asked.current = key;
        void refresh();
      }
    });
    return () => {
      live = false;
    };
  }, [vault, version, refresh]);

  const inVault = (id: string) => known.members[id] ?? [];
  const atHome = known.people.filter((p) => p.home && p.has_vault);
  return {
    all: known.people,
    vaults,
    invited,
    inVault,
    of: (item) => inVault(item.vaultId),
    nameOf: (id) => {
      const v = vaults.find((x) => x.id === id);
      const who = inVault(id);
      if (!v || v.kind === "personal") return "Only you";
      if (!vault.isDirect(id)) return v.displayName;
      if (atHome.length > 1 && atHome.every((p) => who.some((w) => w.id === p.id)) && who.length === atHome.length) return "Everyone at home";
      return who.length ? andList(who.map((w) => w.name)) : "Only you";
    },
    refresh,
  };
}
