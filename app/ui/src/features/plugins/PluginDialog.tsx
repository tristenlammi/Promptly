import { ExternalLink, RotateCw, Search } from "lucide-react";
import { useState } from "react";
import { Button, Callout, Checkbox, ConfirmDialog, Dialog, Field, IconButton, Input, SegmentedControl, Spinner, Switch, toast } from "@/components/ui";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { openExternal } from "@/lib/openExternal";
import type { Plugin, PluginOffer, PluginSay, PluginTool } from "@/protocol";
import { inProject, useProjects, withProject } from "@/stores";
import { PluginIcon } from "./PluginIcon";
import { standing, toolLabel, withCode } from "./words";

const failed = (e: unknown) => toast.error(errorMessage(e));

/** Opens its sign-in page. That it is done is told by `plugins.changed`. */
export async function signIn(id: string): Promise<void> {
  try {
    openExternal((await call("plugins.sign_in", { id })).url);
  } catch (e) {
    failed(e);
  }
}

/**
 * One plugin, from the first click to the end of its life: what it is and what to do first,
 * then how it stands, where it is used and what each of its tools may do.
 */
export function PluginDialog({ offer, plugin, onClose }: { offer: PluginOffer | null; plugin: Plugin | null; onClose: () => void }) {
  const name = plugin?.name ?? offer?.name ?? "";
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={
        <span className="flex items-center gap-3">
          <PluginIcon offer={offer?.id} large />
          {name}
        </span>
      }
    >
      {plugin ? <Kept plugin={plugin} offer={offer} onClose={onClose} /> : offer ? <Offered offer={offer} /> : null}
    </Dialog>
  );
}

function Steps({ offer }: { offer: PluginOffer }) {
  if (!offer.steps.length) return null;
  return (
    <ol className="flex flex-col gap-2.5">
      {offer.steps.map((s, i) => (
        <li key={s} className="flex gap-3 text-sm text-fg">
          <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-2xs font-medium tabular-nums text-fg-muted">
            {i + 1}
          </span>
          <span>{withCode(s)}</span>
        </li>
      ))}
    </ol>
  );
}

function Offered({ offer }: { offer: PluginOffer }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const missing = offer.fields.some((f) => !f.optional && !values[f.key]?.trim());
  const lacks = offer.needs && !offer.needs.found ? offer.needs : null;
  const connect = async () => {
    setBusy(true);
    try {
      const p = await call("plugins.add", { offer: offer.id, values });
      if (offer.sign_in) await signIn(p.id);
    } catch (e) {
      failed(e);
      setBusy(false);
    }
  };
  return (
    <form
      className="flex flex-col gap-5 pb-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!missing && !busy) void connect();
      }}
    >
      <p className="text-sm text-fg-muted">{offer.about}</p>
      <Steps offer={offer} />
      {offer.fields.map((f) => (
        <Field
          key={f.key}
          htmlFor={`pf-${f.key}`}
          label={f.optional ? `${f.label} (optional)` : f.label}
          hint={
            <>
              {f.hint}{" "}
              {f.link ? (
                <button type="button" className="text-fg-muted underline underline-offset-2 hover:text-fg focus-ring" onClick={() => openExternal(f.link!)}>
                  Open the page
                </button>
              ) : null}
            </>
          }
        >
          <Input
            id={`pf-${f.key}`}
            type={f.optional ? "text" : "password"}
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            value={values[f.key] ?? ""}
            onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
          />
        </Field>
      ))}
      {lacks ? (
        <Callout tone="warning" title={`Install ${lacks.name} first`} action={<Button size="sm" onClick={() => openExternal(lacks.link)}>Get {lacks.name}</Button>}>
          This plugin is started with it, and it isn't on this computer yet.
        </Callout>
      ) : null}
      <div className="flex items-end gap-4">
        <p className="min-w-0 flex-1 text-xs text-fg-subtle">
          {offer.note ? `${offer.note} ` : ""}
          <More site={offer.site} />
        </p>
        <Button type="submit" variant="primary" size="lg" loading={busy} disabled={missing}>
          {offer.sign_in ? "Sign in and connect" : "Connect"}
        </Button>
      </div>
    </form>
  );
}

function More({ site }: { site: string }) {
  return (
    <button type="button" onClick={() => openExternal(site)} className="inline-flex items-center gap-1 text-fg-muted underline-offset-2 hover:text-fg hover:underline focus-ring">
      About this plugin <ExternalLink className="size-3" />
    </button>
  );
}

function Kept({ plugin: p, offer, onClose }: { plugin: Plugin; offer: PluginOffer | null; onClose: () => void }) {
  const [removing, setRemoving] = useState(false);
  const [keys, setKeys] = useState(false);
  const { text, tone } = standing(p);
  const update = (patch: Omit<Parameters<typeof call<"plugins.update">>[1], "id" | "says" | "values"> & { says?: Record<string, PluginSay>; values?: Record<string, string> }) =>
    call("plugins.update", { id: p.id, says: {}, values: {}, ...patch }).then(() => true, (e) => (failed(e), false));
  const again = () => void call("plugins.connect", { id: p.id }).catch(failed);
  const busy = p.on && p.status === "connecting";
  return (
    <div className="flex flex-col gap-6 pb-3">
      <div className="flex min-h-8 items-center gap-3">
        <div role="status" className={cn("flex min-w-0 flex-1 items-center gap-2 text-sm", tone === "bad" ? "text-danger-text" : "text-fg-muted")}>
          {busy ? <Spinner size="sm" label="Connecting" /> : null}
          <span>
            {text}
            {busy && p.server.type === "program" && p.tools.length === 0 ? " The first time can take a minute." : ""}
          </span>
        </div>
        {p.on && p.status === "needs_sign_in" ? (
          <Button variant="primary" onClick={() => void signIn(p.id)}>
            Sign in
          </Button>
        ) : p.on && p.status === "failed" ? (
          <Button onClick={again}>Try again</Button>
        ) : p.on && !busy ? (
          <IconButton size="sm" label="Look again what it can do" icon={<RotateCw />} onClick={again} />
        ) : null}
        <Switch aria-label={`Use ${p.name}`} checked={p.on} onChange={(on) => void update({ on })} />
      </div>
      {p.on && p.status === "failed" && offer ? <Steps offer={offer} /> : null}

      <Where p={p} update={update} />
      {p.tools.length ? <Tools tools={p.tools} say={(says) => void update({ says })} /> : null}

      <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3">
        <p className="min-w-0 flex-1 truncate text-xs text-fg-subtle">{offer ? <More site={offer.site} /> : p.server.type === "address" ? p.server.url : [p.server.command, ...p.server.args].join(" ")}</p>
        {p.keeps.length ? (
          <Button variant="ghost" onClick={() => setKeys((k) => !k)} aria-expanded={keys}>
            Change key
          </Button>
        ) : null}
        {p.signed_in && p.status !== "needs_sign_in" ? (
          <Button variant="ghost" onClick={() => void signIn(p.id)}>
            Sign in as someone else
          </Button>
        ) : null}
        <Button variant="ghost" onClick={() => setRemoving(true)}>
          Remove
        </Button>
      </div>
      {keys ? <Keys names={p.keeps} offer={offer} save={async (values) => (await update({ values })) && setKeys(false)} /> : null}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={`Remove ${p.name}?`}
        description="Your agents can't use it any more, and its key or sign-in is deleted from this computer."
        confirmLabel="Remove"
        destructive
        onConfirm={async () => {
          await call("plugins.remove", { id: p.id });
          onClose();
        }}
      />
    </div>
  );
}

function Keys({ names, offer, save }: { names: string[]; offer: PluginOffer | null; save: (values: Record<string, string>) => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const given = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim()));
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (Object.keys(given).length) save(given);
      }}
    >
      {names.map((k) => (
        <Field key={k} htmlFor={`pk-${k}`} label={offer?.fields.find((f) => f.key === k)?.label ?? k}>
          <Input id={`pk-${k}`} type="password" autoComplete="off" className="font-mono" placeholder="Leave empty to keep it as it is" value={values[k] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [k]: e.target.value }))} />
        </Field>
      ))}
      <Button type="submit" className="self-end" disabled={!Object.keys(given).length}>
        Save
      </Button>
    </form>
  );
}

function Where({ p, update }: { p: Plugin; update: (patch: { everywhere?: boolean; projects?: string[] }) => unknown }) {
  const { projects } = useProjects();
  // "Only some" is shown as soon as it is chosen, before any project is ticked.
  const some = !p.everywhere || p.projects.length > 0;
  return (
    <section aria-label="Where it is used">
      <div className="flex items-center gap-3">
        <h3 className="flex-1 text-sm font-medium text-fg">Used in</h3>
        <SegmentedControl
          aria-label="Used in"
          value={some ? "some" : "all"}
          onChange={(v) => void update(v === "all" ? { everywhere: true, projects: [] } : { everywhere: false, projects: projects.map((x) => x.id) })}
          segments={[
            { value: "all", label: "Every project" },
            { value: "some", label: "Only some" },
          ]}
        />
      </div>
      {some ? (
        <div className="mt-2 grid max-h-40 grid-cols-2 gap-x-4 gap-y-1.5 overflow-y-auto animate-fade-in">
          {projects.map((x) => (
            <Checkbox key={x.id} label={x.name} checked={inProject(p, x.id)} onChange={(on) => void update({ projects: withProject(p, x.id, on) })} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

const SAYS: { value: PluginSay; label: string }[] = [
  { value: "allow", label: "Allow" },
  { value: "ask", label: "Ask first" },
  { value: "block", label: "Block" },
];

function Tools({ tools, say }: { tools: PluginTool[]; say: (says: Record<string, PluginSay>) => void }) {
  const [query, setQuery] = useState("");
  const words = query.trim().toLowerCase();
  const shown = words ? tools.filter((t) => `${t.name} ${t.title ?? ""} ${t.about}`.toLowerCase().includes(words)) : tools;
  const looks = tools.filter((t) => t.reads_only && t.say === "ask");
  return (
    <section aria-label="What it can do">
      <div className="flex min-h-7 items-center gap-3">
        <h3 className="flex-1 text-sm font-medium text-fg">What it can do</h3>
        {looks.length ? (
          <Button variant="ghost" title="The plugin says these change nothing" onClick={() => say(Object.fromEntries(looks.map((t) => [t.name, "allow"])))}>
            Allow {looks.length === 1 ? "the one that only looks" : `the ${looks.length} that only look`}
          </Button>
        ) : null}
        {tools.length > 10 ? <Input aria-label="Search its tools" className="w-44" leading={<Search />} placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} /> : null}
      </div>
      <p className="mt-0.5 text-xs text-fg-subtle">A chat with full access doesn't ask. What you block is out of reach of every agent.</p>
      <ul className="mt-2 divide-y divide-border-subtle">
        {shown.map((t) => (
          <li key={t.name} className="flex items-center gap-4 py-2">
            <div className="min-w-0 flex-1">
              <div className={cn("truncate text-sm", t.say === "block" ? "text-fg-subtle line-through" : "text-fg")} title={t.name}>
                {toolLabel(t)}
              </div>
              {t.about ? (
                <div className="truncate text-xs text-fg-subtle" title={t.about}>
                  {t.about}
                </div>
              ) : null}
            </div>
            <SegmentedControl size="sm" aria-label={`${toolLabel(t)}: may it be used`} value={t.say} onChange={(v) => say({ [t.name]: v })} segments={SAYS} />
          </li>
        ))}
        {shown.length === 0 ? <li className="py-3 text-sm text-fg-subtle">Nothing matches.</li> : null}
      </ul>
    </section>
  );
}
