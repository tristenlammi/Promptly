import { Plus, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, EmptyState, ErrorState, Input, Skeleton, Switch, toast } from "@/components/ui";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { Plugin, PluginCategory, PluginOffer } from "@/protocol";
import { loadPlugins, usePlugins } from "@/stores";
import { OwnDialog } from "./OwnDialog";
import { PluginDialog, signIn } from "./PluginDialog";
import { PluginIcon } from "./PluginIcon";
import { standing } from "./words";

const CATEGORIES: { id: PluginCategory; name: string }[] = [
  { id: "yours", name: "Your own apps" },
  { id: "games", name: "3D and games" },
  { id: "design", name: "Design" },
  { id: "code", name: "Building and running apps" },
  { id: "work", name: "Planning and notes" },
  { id: "home", name: "Your home" },
  { id: "docs", name: "Documentation" },
];

/** Plugins: what the person connected, and what they could. */
export function PluginsPage() {
  const { plugins, offers, status, error } = usePlugins();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<{ offer: string } | { plugin: string } | null>(null);
  const [own, setOwn] = useState(false);

  // How those on the web stand is looked up when the page is opened. A program is started only
  // when an agent uses it.
  const looked = useRef(false);
  useEffect(() => {
    if (looked.current || status !== "ready") return;
    looked.current = true;
    for (const p of plugins) if (p.on && p.status === "ready" && p.server.type !== "program") void call("plugins.connect", { id: p.id }).catch(() => {});
  }, [status, plugins]);

  const words = query.trim().toLowerCase();
  const fits = (...text: (string | undefined)[]) => !words || text.join(" ").toLowerCase().includes(words);
  const offerOf = (p: Plugin | null) => offers.find((o) => o.id === p?.offer) ?? null;
  const mine = plugins.filter((p) => fits(p.name, offerOf(p)?.about));
  const rest = offers.filter((o) => !plugins.some((p) => p.offer === o.id) && fits(o.name, o.about));

  // An offer that was connected while it is open goes on as the plugin it became.
  const plugin = open ? (plugins.find((p) => ("plugin" in open ? p.id === open.plugin : p.offer === open.offer)) ?? null) : null;
  const offer = open && "offer" in open ? (offers.find((o) => o.id === open.offer) ?? null) : offerOf(plugin);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-6 pb-16 pt-8">
        <header className="flex flex-wrap items-center gap-3">
          <div className="min-w-60 flex-1">
            <h1 className="text-xl font-semibold tracking-tight text-fg">Plugins</h1>
            <p className="mt-0.5 text-sm text-fg-muted">Connect your apps once, and your agents can use them.</p>
          </div>
          <Input aria-label="Search plugins" className="w-52" leading={<Search />} placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
          <Button icon={<Plus />} onClick={() => setOwn(true)}>
            Add your own
          </Button>
        </header>

        {status === "error" ? (
          <ErrorState title="The plugins couldn't be loaded" message={error ?? undefined} onRetry={() => void loadPlugins()} />
        ) : status !== "ready" ? (
          <div className="mt-8 grid grid-cols-2 gap-3">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-16" />
            ))}
          </div>
        ) : (
          <>
            {mine.length ? (
              <section aria-label="Connected" className="mt-8">
                <h2 className="mb-2 text-sm font-medium text-fg-muted">Yours</h2>
                <ul className="divide-y divide-border-subtle overflow-hidden rounded-xl border border-border bg-surface">
                  {mine.map((p) => (
                    <Row key={p.id} plugin={p} onOpen={() => setOpen({ plugin: p.id })} />
                  ))}
                </ul>
              </section>
            ) : null}
            {CATEGORIES.map((c) => {
              const here = rest.filter((o) => o.category === c.id);
              return here.length ? (
                <section key={c.id} aria-label={c.name} className="mt-8">
                  <h2 className="mb-2 text-sm font-medium text-fg-muted">{c.name}</h2>
                  <ul className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3">
                    {here.map((o) => (
                      <Offer key={o.id} offer={o} onOpen={() => setOpen({ offer: o.id })} />
                    ))}
                  </ul>
                </section>
              ) : null;
            })}
            {!mine.length && !rest.length ? (
              <EmptyState
                title="Nothing matches"
                description="If what you're after has an MCP server, you can add it yourself."
                action={
                  <Button icon={<Plus />} onClick={() => setOwn(true)}>
                    Add your own
                  </Button>
                }
              />
            ) : null}
          </>
        )}
      </div>
      {open && (plugin || offer) ? <PluginDialog plugin={plugin} offer={offer} onClose={() => setOpen(null)} /> : null}
      {own ? (
        <OwnDialog
          onClose={() => setOwn(false)}
          onAdded={(id) => {
            setOwn(false);
            setOpen({ plugin: id });
          }}
        />
      ) : null}
    </div>
  );
}

function Row({ plugin: p, onOpen }: { plugin: Plugin; onOpen: () => void }) {
  const { text, tone } = standing(p);
  return (
    <li className="relative flex items-center gap-3 px-3.5 py-3 transition-colors hover:bg-hover">
      <PluginIcon offer={p.offer} />
      <div className="min-w-0 flex-1">
        {/* The whole row opens it. */}
        <button type="button" onClick={onOpen} className="block max-w-full truncate text-left text-sm font-medium text-fg outline-none after:absolute after:inset-0 focus-visible:after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring">
          {p.name}
        </button>
        <div className={cn("truncate text-xs", tone === "bad" ? "text-danger-text" : tone === "wait" ? "text-warning-text" : "text-fg-subtle")}>{text}</div>
      </div>
      {p.on && p.status === "needs_sign_in" ? (
        <Button className="relative z-10" onClick={() => void signIn(p.id)}>
          Sign in
        </Button>
      ) : null}
      <Switch
        className="relative z-10"
        aria-label={`Use ${p.name}`}
        checked={p.on}
        onChange={(on) => void call("plugins.update", { id: p.id, on, says: {}, values: {} }).catch((e) => toast.error(errorMessage(e)))}
      />
    </li>
  );
}

function Offer({ offer: o, onOpen }: { offer: PluginOffer; onOpen: () => void }) {
  return (
    <li>
      <button type="button" onClick={onOpen} aria-label={`Connect ${o.name}`} className="group flex h-full w-full items-start gap-3 rounded-xl border border-border bg-surface p-3.5 text-left transition-[background-color,border-color,transform] duration-150 hover:border-border-strong hover:bg-hover active:scale-[0.99] focus-ring motion-reduce:transform-none">
        <PluginIcon offer={o.id} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-fg">{o.name}</span>
          <span className="mt-0.5 block text-xs text-fg-subtle">{o.about}</span>
        </span>
        <Plus aria-hidden className="size-4 shrink-0 text-fg-subtle opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
      </button>
    </li>
  );
}
