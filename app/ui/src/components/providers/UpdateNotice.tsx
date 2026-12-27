import { CircleArrowUp } from "lucide-react";
import { Button, Callout, toast } from "@/components/ui";
import { isAway, theComputer } from "@/lib/away";
import { errorMessage } from "@/lib/engine/types";
import type { ProviderInfo } from "@/protocol";
import { updateProvider, useProvidersStore } from "@/stores";

/** The number in what a program says of itself: "2.1.332 (Claude Code)" is 2.1.332. */
export const versionNumber = (version: string | null | undefined) => /\d+(\.\d+)+/.exec(version ?? "")?.[0] ?? null;

/** The app can update it from here: not from another device, where nothing is installed. */
export const canUpdateHere = (p: ProviderInfo) => !!p.update?.can_update && !isAway();

/** Runs the agent's own update and says how it went. */
export async function runUpdate(p: ProviderInfo): Promise<void> {
  try {
    await updateProvider(p.id);
    const now = versionNumber(useProvidersStore.getState().providers.find((x) => x.id === p.id)?.version);
    toast.success(`${p.name} is updated${now ? ` to ${now}` : ""}`, { description: "New models are in the list now." });
  } catch (e) {
    toast.error(`Couldn't update ${p.name}`, { description: errorMessage(e) });
  }
}

/** "Version 2.1.356 is out", with a button that updates the agent. Nothing when it is up to date. */
export function UpdateNotice({ provider: p, className }: { provider: ProviderInfo; className?: string }) {
  const updating = useProvidersStore((s) => s.updating);
  if (!p.update) return null;
  const have = versionNumber(p.version);
  const here = canUpdateHere(p);
  return (
    <Callout
      tone="warning"
      icon={<CircleArrowUp />}
      title={`Version ${p.update.version} is out`}
      className={className}
      action={
        here ? (
          <Button size="sm" loading={updating === p.id} disabled={!!updating} onClick={() => void runUpdate(p)}>
            {updating === p.id ? "Updating…" : "Update"}
          </Button>
        ) : undefined
      }
    >
      {have ? `You have ${have}. ` : ""}New models often need the newest version.
      {here ? "" : isAway() ? ` Update it on ${theComputer()}.` : " Update it the way you installed it."}
    </Callout>
  );
}
