import { ExternalLink, LockOpen, RotateCw, Search } from "lucide-react";
import { useState } from "react";
import { Button, Callout, Checkbox, ConfirmDialog, Dialog, Field, IconButton, Input, SegmentedControl, Spinner, Switch, toast } from "@/components/ui";
import { cn } from "@/lib/cn";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { openExternal } from "@/lib/openExternal";
import type { Plugin, PluginField, PluginOffer, PluginSay, PluginTool } from "@/protocol";
import { inProject, useProjects, withProject } from "@/stores";
import { PluginIcon } from "./PluginIcon";
import { inTheClear, standing, toolLabel, withCode } from "./words";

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

/** One thing to fill in. A key is hidden as it is typed; an address says when a key would travel openly to it. */
function Ask({ field: f, id, value, placeholder, onChange, keyed }: { field: PluginField; id: string; value: string; placeholder?: string; onChange: (v: string) => void; keyed: boolean }) {
  const open = f.kind === "address" && keyed && inTheClear(value);
  return (
    <Field
      htmlFor={id}
      label={f.optional ? `${f.label} (optional)` : f.label}
      hint={
        <>
          {f.hint}{" "}
          {f.link ? (
            <button type="button" className="text-fg-muted underline underline-offset-2 hover:text-fg focus-ring" onClick={() => openExternal(f.link!)}>
              Open the page
            </button>
          ) : null}
          {open ? (
            <span role="status" className="mt-1 flex items-start gap-1.5 text-warning-text animate-fade-in">
              <LockOpen aria-hidden className="mt-px size-3.5 shrink-0" />
              Over http:// your key is sent unencrypted, and others on your network could read it. Use an https:// address if you have one.
            </span>
          ) : null}
        </>
      }
    >
      <Input id={id} type={f.kind === "secret" ? "password" : "text"} autoComplete="off" spellCheck={false} className="font-mono" placeholder={placeholder ?? f.example ?? undefined} value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

function Offered({ offer }: { offer: PluginOffer }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyed = offer.sign_in || offer.fields.some((f) => f.kind === "secret");
  const missing = offer.fields.some((f) => !f.optional && !values[f.key]?.trim());
  const lacks = offer.needs && !offer.needs.found ? offer.needs : null;
  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      const p = await call("plugins.add", { offer: offer.id, values });
      if (offer.sign_in) await signIn(p.id);
    } catch (e) {
      setError(errorMessage(e));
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
        <Ask key={f.key} field={f} id={`pf-${f.key}`} keyed={keyed} value={values[f.key] ?? ""} onChange={(v) => setValues((had) => ({ ...had, [f.key]: v }))} />
      ))}
      {error ? (
        <p role="alert" className="text-sm text-danger-text animate-fade-in">
          {error}
        </p>
      ) : null}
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
  const [wanted, setKeys] = useState<boolean | null>(null);
  const promptly = p.server.type === "promptly";
  const place = offer?.fields.find((f) => f.kind === "address");
  const fields = [...(place ? [place] : []), ...p.keeps.map((k) => offer?.fields.find((f) => f.key === k) ?? own(k))];
  // What it was given is the likeliest thing to be wrong with one that doesn't answer.
  const keys = fields.length > 0 && (wanted ?? (p.on && p.status === "failed" && !!offer));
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
      {p.tools.length ? <Tools tools={p.tools} promptly={promptly} say={(says) => void update({ says })} /> : null}

      <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3">
        <p className="min-w-0 flex-1 truncate text-xs text-fg-subtle">{offer ? <More site={offer.site} /> : p.server.type === "address" ? p.server.url : p.server.type === "program" ? [p.server.command, ...p.server.args].join(" ") : null}</p>
        {fields.length ? (
          <Button variant="ghost" onClick={() => setKeys(!keys)} aria-expanded={keys}>
            {place ? (p.keeps.length ? "Change address or key" : "Change address") : "Change key"}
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
      {keys ? <Keys fields={fields} address={p.address ?? ""} keyed={p.keeps.length > 0 || !!offer?.sign_in} save={async (values) => (await update({ values })) && setKeys(null)} /> : null}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={`Remove ${p.name}?`}
        description={promptly ? "Your agents can't use your apps any more. Nothing in the apps themselves changes." : "Your agents can't use it any more, and its key or sign-in is deleted from this computer."}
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

/** Something the person named themselves, for a plugin the app doesn't know. */
const own = (key: string): PluginField => ({ key, label: key, hint: "", kind: "secret", optional: false });

function Keys({ fields, address, keyed, save }: { fields: PluginField[]; address: string; keyed: boolean; save: (values: Record<string, string>) => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const at = (f: PluginField) => (f.kind === "address" ? address : "");
  // An empty key stays as it is; an address is there to be changed.
  const given = Object.fromEntries(Object.entries(values).filter(([k, v]) => (fields.find((f) => f.key === k)?.kind === "address" ? v.trim() !== address : v.trim())));
  return (
    <form
      className="flex flex-col gap-4 animate-fade-in"
      onSubmit={(e) => {
        e.preventDefault();
        if (Object.keys(given).length) save(given);
      }}
    >
      {fields.map((f) => (
        <Ask
          key={f.key}
          field={{ ...f, optional: false }}
          id={`pk-${f.key}`}
          keyed={keyed}
          placeholder={f.kind === "address" ? undefined : "Leave empty to keep it as it is"}
          value={values[f.key] ?? at(f)}
          onChange={(v) => setValues((had) => ({ ...had, [f.key]: v }))}
        />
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

function Tools({ tools, promptly, say }: { tools: PluginTool[]; promptly: boolean; say: (says: Record<string, PluginSay>) => void }) {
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
      <p className="mt-0.5 text-xs text-fg-subtle">{promptly ? "A change is put to you first even in a chat with full access, until you allow it here." : "A chat with full access doesn't ask."} What you block is out of reach of every agent.</p>
      <ul className="mt-2 divide-y divide-border-subtle">
        {shown.map((t) => (
          <li key={t.name} className="flex items-center gap-4 py-2">
            <div className="min-w-0 flex-1">
              <div className={cn("truncate text-sm", t.say === "block" ? "text-fg-subtle line-through" : "text-fg")} title={t.name}>
                {toolLabel(t)}
              </div>
              {/* What an agent is told of the person's own Promptly is not written for them. */}
              {t.about && !promptly ? (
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
