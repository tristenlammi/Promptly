import { useState } from "react";
import { Link } from "react-router-dom";

import { authApi } from "@/api/auth";
import { extractError } from "@/components/files/helpers";
import { useDockNames } from "@/components/frame/Dock";
import { List } from "@/components/shared/ListRow";
import { Section } from "@/components/shared/Section";
import { Segmented } from "@/components/shared/Segmented";
import { ToggleRow } from "@/components/shared/Toggle";
import { useCanUseAutomations } from "@/hooks/useCanUseAutomations";
import { useNavApps } from "@/items/navApps";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";

/** Pages a person can leave out (``settings.hidden_nav``). Nothing is deleted:
 *  the page is only not offered. */
const OPTIONAL = [
  { key: "workspaces", label: "Workspaces", text: "Chats, files and notes shared with others" },
  { key: "places", label: "Places", text: "Trips, photos, events and addresses on one map" },
  { key: "tasks", label: "AI tasks", text: "What the AI does for you on a schedule" },
];

/** How the dock looks, and which pages there are. */
export function DockPanel() {
  const names = useDockNames();
  const { iconStyle, setIconStyle } = useNavApps();
  const canAutomate = useCanUseAutomations();
  const hidden = useAuthStore((s) => s.user?.settings?.hidden_nav) ?? [];
  const patch = useAuthStore((s) => s.patchSettings);
  const [busy, setBusy] = useState(false);

  const show = async (key: string, on: boolean) => {
    const next = on ? hidden.filter((k) => k !== key) : [...new Set([...hidden, key])];
    patch({ hidden_nav: next });
    setBusy(true);
    try {
      await authApi.updatePreferences({ hidden_nav: next });
    } catch (err) {
      patch({ hidden_nav: hidden });
      toast.error(extractError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <Section title="The dock" hint={<>Drag an app in the dock to move it, right-click it to take it off. <Link to="/apps" className="underline">Choose its apps</Link></>}>
        <List>
          <ToggleRow title="Names under the icons" checked={names.names} onChange={names.choose} />
          <div className="ui-row">
            <span className="ui-row-title flex-1">Icons</span>
            <Segmented
              label="Icons in the dock"
              value={iconStyle}
              onChange={(v) => void setIconStyle(v)}
              options={[
                { value: "color", label: "Colour" },
                { value: "line", label: "Plain" },
              ]}
            />
          </div>
        </List>
      </Section>
      <Section title="Pages" hint="Switched off, a page is only not shown. Nothing in it is deleted.">
        <List>
          {OPTIONAL.filter((o) => o.key !== "tasks" || canAutomate).map((o) => (
            <ToggleRow key={o.key} title={o.label} detail={o.text} checked={!hidden.includes(o.key)} disabled={busy} onChange={(on) => void show(o.key, on)} />
          ))}
        </List>
      </Section>
    </div>
  );
}
