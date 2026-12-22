import { useState } from "react";
import { Button, Checkbox, Dialog, Field, Input } from "@/components/ui";
import { addTab, editTab, TAB_NAME_MAX, useOrganising, useProjects, type ProjectTab } from "@/stores";

/** What the dialog is for: changing `tab`, or making a new one (with `projectId` in it to start with). */
export interface TabAsk {
  tab: ProjectTab | null;
  projectId: string | null;
}

/** A tab's name and the projects in it, in one place. A project is in one tab: ticking it here takes it out of another. */
export function TabDialog({ ask, onClose }: { ask: TabAsk; onClose: () => void }) {
  const { projects } = useProjects();
  const { tabs, tabOf, archived } = useOrganising();
  const { tab } = ask;
  const [name, setName] = useState(tab?.name ?? "");
  const [chosen, setChosen] = useState<Record<string, boolean>>(() =>
    ask.projectId ? { [ask.projectId]: true } : Object.fromEntries(Object.entries(tabOf).filter(([, t]) => t === tab?.id).map(([p]) => [p, true])),
  );
  const known = projects.map((p) => p.id);
  const listed = [...projects].filter((p) => !(p.id in archived) || chosen[p.id]).sort((a, b) => a.name.localeCompare(b.name));
  const clean = name.trim();
  const taken = tabs.some((t) => t.id !== tab?.id && t.name.toLowerCase() === clean.toLowerCase()) || clean.toLowerCase() === "all";

  const save = () => {
    if (!clean || taken) return;
    const ids = known.filter((id) => chosen[id]);
    void (tab ? editTab(tab.id, clean, ids) : addTab(clean, ids));
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      size="sm"
      title={tab ? "Edit tab" : "New tab"}
      description="Tabs only sort the list. The projects themselves stay as they are."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!clean || taken} onClick={save}>
            {tab ? "Save" : "Create tab"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 pb-1">
        <Field label="Name" htmlFor="tab-name" error={taken ? "There is already a tab with that name." : undefined}>
          <Input
            id="tab-name"
            autoFocus
            maxLength={TAB_NAME_MAX}
            placeholder="Work, Personal…"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) save();
            }}
          />
        </Field>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-xs font-medium text-fg-muted">Projects in it</legend>
          {listed.map((p) => {
            const other = tabs.find((t) => t.id === tabOf[p.id] && t.id !== tab?.id);
            return (
              <Checkbox
                key={p.id}
                checked={!!chosen[p.id]}
                onChange={(on) => setChosen((c) => ({ ...c, [p.id]: on }))}
                label={p.name}
                description={other ? (chosen[p.id] ? `Moves here from ${other.name}` : `In ${other.name}`) : undefined}
              />
            );
          })}
        </fieldset>
      </div>
    </Dialog>
  );
}
