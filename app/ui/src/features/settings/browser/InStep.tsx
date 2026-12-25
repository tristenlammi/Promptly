import { Pencil, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, ConfirmDialog, Dialog, IconButton, Input, Switch } from "@/components/ui";
import { DeviceIcon, inStepHere, sync, useSync } from "@/features/browser/devices";
import { since } from "@/features/browser/Elsewhere";
import { useWebStore, web } from "@/features/browser/store";
import type { PpDevice } from "@/lib/shell";
import { Row } from "../ui";

/** What is the same on the person's computers, and the devices a tab can be sent to. */
export function InStep() {
  const now = useSync((s) => s.now);
  const [off, setOff] = useState<{ tabs: boolean; settings: boolean } | null>(null);
  useEffect(() => void sync({ do: "state", fresh: true }).then((s) => s && useSync.setState({ now: s as never })), []);
  const state = useWebStore((s) => s.state);
  if (!now) return null;
  const first = state?.profile?.list.find((p) => p.no === 0)?.name;
  const here = inStepHere(state);
  const { tabs, settings, ready } = now;
  const set = async (to: { tabs: boolean; settings: boolean }, forget = false) => {
    const s = await sync({ do: "set", ...to, forget });
    if (s) useSync.setState({ now: s as never });
  };
  // What is turned off asks first what is to become of the copy.
  const ask = (to: { tabs: boolean; settings: boolean }) => void ((tabs && !to.tabs) || (settings && !to.settings) ? setOff(to) : set(to));
  return (
    <section aria-labelledby="in-step">
      <h2 id="in-step" className="mb-1 mt-8 text-base font-semibold text-fg">
        Keep my tabs in step on my computers
      </h2>
      <p className="text-sm text-fg-muted">
        Turn this on here and on each other computer that should join in. It is locked with your vault before it leaves this computer: your Promptly server passes it on, but nobody there can read it.
      </p>
      {first ? <p className="mt-2 text-sm text-fg-muted">{here ? `Only "${first}", your first profile, is kept in step. Your other profiles stay on this computer.` : `Only "${first}", your first profile, can be kept in step. Tabs sent to this computer arrive there.`}</p> : null}
      {ready || !here ? null : (
        <Row label="Open Passwords on this computer first." hint="Your vault holds the key. Once is enough.">
          <Button size="sm" onClick={() => void web("panel", { text: "vault" })}>
            Open Passwords
          </Button>
        </Row>
      )}
      {now.problem ? (
        <p role="status" className="mt-2 text-sm text-warning-text">
          {now.problem}
        </p>
      ) : null}
      <Row label="Tabs" hint="Pinned tabs and named groups are the same on every computer. Your other tabs stay where they are, and show in a list on the others.">
        <Switch aria-label="Tabs" checked={tabs} disabled={!ready || !here} onChange={(on) => ask({ tabs: on, settings })} />
      </Row>
      <Row label="Browser settings" hint="The layout, the side of the tabs, the bookmarks bar, and what sites may ask for.">
        <Switch aria-label="Browser settings" checked={settings} disabled={!ready || !here} onChange={(on) => ask({ tabs, settings: on })} />
      </Row>
      {now.devices ? <Devices devices={now.devices} /> : null}
      <Dialog
        open={off !== null}
        onOpenChange={(open) => !open && setOff(null)}
        size="sm"
        title="Stop keeping this in step?"
        description={
          off && !off.tabs && !off.settings
            ? "Your tabs stay open on this computer. Should its locked copy come off your server as well? What your other computers still keep in step stays."
            : "What is here stays as it is. It is only no longer the same on your other computers."
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setOff(null)}>
              Cancel
            </Button>
            {off && !off.tabs && !off.settings ? (
              <Button onClick={() => (setOff(null), void set(off, true))}>Turn off and remove</Button>
            ) : null}
            <Button variant="primary" onClick={() => (setOff(null), void set(off!))}>
              Turn off
            </Button>
          </>
        }
      />
    </section>
  );
}

function Devices({ devices }: { devices: PpDevice[] }) {
  const [naming, setNaming] = useState<string | null>(null);
  const [gone, setGone] = useState<PpDevice | null>(null);
  return (
    <>
      <h2 className="mb-1 mt-8 text-base font-semibold text-fg">Your devices</h2>
      <p className="text-sm text-fg-muted">You can send a tab to any of these: right-click it, then Send to. A tab nobody opens is gone after 30 days.</p>
      <ul aria-label="Your devices">
        {devices.map((d) => (
          <li key={d.id} className="flex items-center gap-3 border-b border-border-subtle py-2">
            <DeviceIcon kind={d.kind} className="size-4 shrink-0 text-fg-muted" />
            {naming === d.id ? (
              <form
                className="flex min-w-0 flex-1 gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = String(new FormData(e.currentTarget).get("name") ?? "").trim();
                  setNaming(null);
                  if (name && name !== d.name) void sync({ do: "rename", id: d.id, name });
                }}
              >
                <Input autoFocus name="name" aria-label="Name of the device" maxLength={60} defaultValue={d.name} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setNaming(null))} className="min-w-0 flex-1" />
                <Button type="submit" size="sm">
                  Save
                </Button>
              </form>
            ) : (
              <>
                <span className="min-w-0 flex-1 truncate text-sm text-fg">{d.name}</span>
                <span className="shrink-0 text-xs text-fg-subtle">{d.current ? "This computer" : d.last_seen_at ? `Last seen ${since(Date.parse(d.last_seen_at))}` : ""}</span>
                <IconButton label={`Rename ${d.name}`} icon={<Pencil />} onClick={() => setNaming(d.id)} />
                {d.current ? <span className="w-7" /> : <IconButton label={`Remove ${d.name}`} icon={<Trash2 />} onClick={() => setGone(d)} />}
              </>
            )}
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={gone !== null}
        onOpenChange={(open) => !open && setGone(null)}
        title={`Remove ${gone?.name ?? ""}?`}
        description="It is signed out of Passwords and gets no more tabs. To use it again, connect it to Passwords there."
        confirmLabel="Remove"
        destructive
        onConfirm={async () => void (gone && (await sync({ do: "remove", id: gone.id })))}
      />
    </>
  );
}
