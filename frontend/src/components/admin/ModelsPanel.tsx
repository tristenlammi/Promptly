import { useLocation, useSearchParams } from "react-router-dom";

import { ProviderConnections } from "@/components/models/ProviderConnections";
import {
  CustomModelsPanel,
  EmbeddingMissingBanner,
} from "@/components/admin/CustomModelsPanel";
import { LocalModelsPanel } from "@/components/admin/LocalModelsPanel";
import { DefaultsTab } from "@/components/admin/DefaultsTab";
import { Segmented } from "@/components/shared/Segmented";
import { useEmbeddingConfig } from "@/hooks/useCustomModels";

const PARTS = [
  { value: "connections", label: "Connections" },
  { value: "defaults", label: "What does what" },
  { value: "custom", label: "Your own" },
  { value: "local", label: "On this server" },
] as const;
type Part = (typeof PARTS)[number]["value"];

/** Where models come from, which one does what, the admin's own ones and those on this server. */
export function ModelsPanel() {
  const [params, setParams] = useSearchParams();
  // A single setting that was searched for is under "What does what".
  const { hash } = useLocation();
  const part: Part = PARTS.find((p) => p.value === params.get("part"))?.value ?? (/^#(model|meaning|notes)-/.test(hash) ? "defaults" : "connections");
  const go = (to: Part) => setParams({ part: to }, { replace: true });

  // Without one, search by meaning in Files, workspaces and models of one's own
  // is silently off, so it is said everywhere but where it is chosen.
  const { data: embedding } = useEmbeddingConfig();
  const missing = embedding !== undefined && !(embedding?.embedding_provider_id && embedding?.embedding_model_id);

  return (
    <div className="flex flex-col gap-5">
      <Segmented label="Models" className="w-full" value={part} onChange={go} options={[...PARTS]} />
      {missing && part !== "defaults" && <EmbeddingMissingBanner onJumpToDefaults={() => go("defaults")} />}
      {part === "connections" && <ProviderConnections />}
      {part === "defaults" && <DefaultsTab />}
      {part === "custom" && <CustomModelsPanel />}
      {part === "local" && <LocalModelsPanel />}
    </div>
  );
}
