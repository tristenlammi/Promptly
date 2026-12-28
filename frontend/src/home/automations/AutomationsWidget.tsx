import { AutomationRow } from "./AutomationRow";
import type { Automations } from "./useAutomations";

const SHOWN = 6;

/** The home's automations on its page: what to say for each, and running it, a tap away. */
export function AutomationsWidget({ it, onOpen }: { it: Automations; onOpen: () => void }) {
  if (it.list.length === 0) {
    return (
      <section aria-label="Automations">
        <div className="hm-head"><h3>Automations</h3><button type="button" className="hm-link" onClick={onOpen}>Make one</button></div>
        <p className="hm-muted max-w-xl">Several things at once when you say “movie time”, at a time of day, or when a device changes.</p>
      </section>
    );
  }
  // The ones that can run first; the rest are a tap away.
  const list = [...it.list].sort((a, b) => Number(b.enabled && b.steps > 0) - Number(a.enabled && a.steps > 0)).slice(0, SHOWN);
  return (
    <section aria-label="Automations">
      <div className="hm-head"><h3>Automations</h3><button type="button" className="hm-link" onClick={onOpen}>{it.canEdit ? "See and change" : "See all"}</button></div>
      <ul className="hm-autos">
        {list.map((a) => <li key={a.id} className="hm-list"><AutomationRow a={a} busy={it.busy === a.id} onRun={(el) => it.run(a, el)} /></li>)}
      </ul>
    </section>
  );
}
