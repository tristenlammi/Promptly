// Bookmarks kept in the vault, in the same list everywhere. Only a browser can change its own, so
// on the web this is for finding and opening them.
import { Bookmark, ChevronDown, ChevronRight, ExternalLink, Folder } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { type BookmarkItem, type BookmarkRoot, bookmarkTree, type BookmarkTreeNode } from "../core/bookmarks";
import { Button, Callout, inputClass, safeHref, useVault } from "./kit";
import { Page } from "./Page";

const ROOTS: [BookmarkRoot, string][] = [
  ["bar", "Bookmarks bar"],
  ["other", "Other bookmarks"],
  ["menu", "Bookmarks menu"],
  ["mobile", "Mobile bookmarks"],
];

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

function Link({ node }: { node: BookmarkTreeNode }) {
  const href = safeHref(node.url ?? "");
  if (!href) return null;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="group ui-row">
      <Bookmark className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
      <span className="min-w-0 flex-1 truncate">{node.title || href}</span>
      <span className="hidden max-w-[40%] truncate ui-small sm:block">{hostOf(href)}</span>
      <ExternalLink className="h-4 w-4 shrink-0 text-[var(--text-muted)] opacity-0 group-hover:opacity-100" />
    </a>
  );
}

function FolderRow({ title, nodes, open: startOpen = false }: { title: string; nodes: BookmarkTreeNode[]; open?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="ui-row font-medium">
        <Chevron className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
        <Folder className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className="ui-small font-normal">{nodes.length}</span>
      </button>
      {open && <div className="ml-3 border-l border-[var(--border)] pl-2">{nodes.map((n) => <NodeRow key={n.id} node={n} />)}</div>}
    </div>
  );
}

function NodeRow({ node }: { node: BookmarkTreeNode }) {
  return node.url !== undefined ? <Link node={node} /> : <FolderRow title={node.title} nodes={node.children} />;
}

export function BookmarksScreen() {
  const { vault, version, platform, bump } = useVault();
  const [query, setQuery] = useState("");
  const [personal, setPersonal] = useState<string | null>(null);
  useEffect(() => {
    vault.personalVaultId().then(setPersonal).catch(() => setPersonal(null));
  }, [vault, version]);
  const items = useMemo<BookmarkItem[]>(() => {
    void version;
    // Only your own vault's count, as in the sync: a shared vault's could be anyone's.
    return vault
      .allItems({ includeSystem: true })
      .filter((i) => i.body.kind === "bookmark" && i.vaultId === personal && i.body.bookmark)
      .map((i) => ({ id: i.id, title: i.body.title, parent: i.body.bookmark!.parent, url: i.body.bookmark!.url, pos: i.body.bookmark!.pos }));
  }, [vault, version, personal]);
  const tree = useMemo(() => bookmarkTree(items), [items]);
  const links = items.filter((i) => i.url !== undefined);
  const hits = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return links.filter((i) => words.every((w) => `${i.title} ${i.url}`.toLowerCase().includes(w))).slice(0, 200);
  }, [query, items]);
  const shown = ROOTS.filter(([r]) => tree[r].length > 0);
  const deleted = vault
    .allItems({ includeSystem: true, includeDeleted: true })
    .filter((i) => i.deleted && i.body.kind === "bookmark" && i.vaultId === personal && i.body.bookmark?.url && safeHref(i.body.bookmark.url))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const restore = async (ids: string[]) => {
    for (const id of ids) await vault.restoreItem(id);
    vault.sync().catch(() => undefined);
    bump();
  };
  return (
    <Page title="Bookmarks" parent="settings/tools" testId="bookmarks-screen" sub="Locked in your vault, so your server can't read them.">
      {platform.bookmarkControls ?? (
        <Callout>
          <span data-testid="bookmarks-get-extension">Promptly for Windows keeps these the same as the bookmarks in its browser. This page shows what's there.</span>
        </Callout>
      )}
      {links.length > 0 && <input aria-label="Search bookmarks" placeholder="Find a bookmark" className={inputClass} value={query} onChange={(e) => setQuery(e.target.value)} />}
      {query ? (
        hits.length ? <div className="ui-list">{hits.map((i) => <Link key={i.id} node={{ ...i, children: [] }} />)}</div> : <Callout>No bookmark by that name.</Callout>
      ) : shown.length ? (
        <div className="ui-list">{shown.map(([r, name], i) => <FolderRow key={r} title={name} nodes={tree[r]} open={i === 0} />)}</div>
      ) : (
        <Callout>No bookmarks yet.</Callout>
      )}
      {deleted.length > 0 && (
        <details data-testid="bookmarks-deleted">
          <summary className="ui-small cursor-pointer px-1">Recently deleted ({deleted.length})</summary>
          <div className="grid gap-3 pt-3">
            <p className="ui-small px-1">Kept for 30 days. Putting them back puts them in every browser that keeps up with these.</p>
            <Button className="w-fit" onClick={() => void restore(deleted.map((d) => d.id))}>Put all back</Button>
            <ul className="ui-list">
              {deleted.slice(0, 200).map((d) => (
                <li key={d.id} className="ui-row">
                  <span className="min-w-0 flex-1 truncate">{d.body.title || d.body.bookmark!.url}</span>
                  <Button kind="ghost" onClick={() => void restore([d.id])}>Put back</Button>
                </li>
              ))}
            </ul>
          </div>
        </details>
      )}
    </Page>
  );
}
