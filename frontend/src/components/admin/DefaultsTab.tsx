import type { AppSettingsPatch } from "@/api/admin";
import type { AppSettings, AvailableModel } from "@/api/types";
import { useAvailableModels } from "@/hooks/useProviders";
import { AiSearchCard } from "@/mail/AdminSearchCard";
import { NotesTranscriptionCard } from "@/notes/AdminTranscriptionCard";
import { Pick, Rows, Words } from "@/settings/parts";
import { numberOf, WithSettings } from "@/settings/server/form";
import { useModelStore } from "@/store/modelStore";
import { toast } from "@/store/toastStore";

import { EmbeddingConfigCard } from "./CustomModelsPanel";

type Role = "default_chat" | "vision_relay" | "image_gen" | "voice" | "photos_vision" | "research" | "memory" | "study" | "study_mark" | "booking";

interface Job {
  role: Role;
  title: string;
  /** What it does, and which kind of model suits it. */
  detail: string;
  /** Said when none is chosen. */
  none: string;
  fits?: (m: AvailableModel) => boolean;
  /** Said when no model here can do it. */
  missing?: string;
}

const ready = (m: AvailableModel) => !m.needs_setup;

const JOBS: Job[] = [
  { role: "default_chat", title: "Ask", detail: "For who hasn't chosen one in Settings, Apps, Ask. Chats that exist keep theirs.", none: "The first of the list", fits: ready },
  { role: "voice", title: "Talking", detail: "A quick one. One that thinks first makes people wait.", none: "The chat's own", fits: ready },
  { role: "image_gen", title: "Making pictures", detail: "Who may make them is chosen for each person, under People.", none: "The first that can", fits: (m) => m.supports_image_output === true, missing: "No model here can make pictures. Add one under Connections." },
  { role: "vision_relay", title: "Looking at pictures", detail: "Describes a picture for a chat model that can't see. The picture goes to this model.", none: "Nothing: the picture is left out", fits: (m) => m.supports_vision === true, missing: "No model here can see. Add one under Connections." },
  { role: "research", title: "Deep Research", detail: "A strong one. The chat goes on with its own model afterwards.", none: "The chat's own", fits: ready },
  { role: "study", title: "Teaching in Study", detail: "The strongest you have. It plans a course and writes each lesson.", none: "The one for chats" },
  { role: "study_mark", title: "Marking in Study", detail: "Reads what a learner writes and answers their questions. A quick one keeps the wait short. Sums are marked without it.", none: "The one that teaches" },
  { role: "booking", title: "Booking appointments", detail: "Goes through a place's website and stops before the last button. One in the middle does it well; who has their own Claude connected uses that.", none: "The newest Sonnet, or the one for chats", fits: ready },
  { role: "memory", title: "Remembering", detail: "Finds what is worth keeping after an answer. A small, cheap one will do.", none: "The chat's own", fits: ready },
  { role: "photos_vision", title: "Describing photos", detail: "For who turns it on in Photos, and they see its name first. Photos go small, without their place.", none: "Nothing: photos aren't described" },
];

const keyOf = (provider: string, model: string) => `${provider}::${model}`;

/** Which model does what, for everybody here. */
export function DefaultsTab() {
  const { data: models = [], isLoading } = useAvailableModels();
  return (
    <div className="flex flex-col gap-7">
      <WithSettings>
        {({ now, busy, save }) => {
          const choose = async ({ role }: Job, value: string) => {
            const [provider, ...rest] = value.split("::");
            const [p, m] = value ? [provider, rest.join("::")] : [null, null];
            if (!(await save({ [`${role}_provider_id`]: p, [`${role}_model_id`]: m } as AppSettingsPatch))) return;
            // This page's own composer goes along at once.
            if (role === "default_chat") useModelStore.getState().setAdminDefault(p, m);
            if (role === "vision_relay") useModelStore.getState().setVisionRelay(p, m);
          };
          const chosen = (role: Role) => {
            const s = now as AppSettings & Record<string, unknown>;
            const [p, m] = [s[`${role}_provider_id`], s[`${role}_model_id`]];
            return s[`${role}_configured`] && p && m ? keyOf(String(p), String(m)) : "";
          };
          return (
            <Rows title="Which model does what" hint="For everybody here. Someone's own choice goes before it.">
              {JOBS.map((job) => {
                const fit = job.fits ? models.filter(job.fits) : models;
                const value = chosen(job.role);
                const gone = !!value && !isLoading && !fit.some((m) => keyOf(m.provider_id, m.model_id) === value);
                const providers = [...new Set(fit.map((m) => m.provider_name))].sort((a, b) => a.localeCompare(b));
                return (
                  <Pick key={job.role} at={`model-${job.role.replace(/_/g, "-")}`} title={job.title} detail={!isLoading && !fit.length && job.missing ? job.missing : job.detail} value={value} disabled={busy || isLoading} onChange={(v) => void choose(job, v)}>
                    <option value="">{isLoading ? "Loading" : job.none}</option>
                    {gone && <option value={value}>Not here any more</option>}
                    {providers.map((name) => (
                      <optgroup key={name} label={name}>
                        {fit
                          .filter((m) => m.provider_name === name)
                          .map((m) => (
                            <option key={keyOf(m.provider_id, m.model_id)} value={keyOf(m.provider_id, m.model_id)}>
                              {m.display_name || m.model_id}
                              {m.is_custom ? " (your own)" : ""}
                            </option>
                          ))}
                      </optgroup>
                    ))}
                  </Pick>
                );
              })}
              {chosen("photos_vision") && (
                <Words
                  at="model-photos-limit"
                  title="Photos a cloud model describes in a month"
                  detail="For everybody together. A model on your own network has no limit."
                  inputMode="numeric"
                  value={String(now.photos_vision_monthly_limit ?? 2000)}
                  disabled={busy}
                  onSave={(v) => {
                    const n = numberOf(v);
                    if (n == null) {
                      toast.error("That isn't a whole number of photos.");
                      return false;
                    }
                    return save({ photos_vision_monthly_limit: n });
                  }}
                />
              )}
            </Rows>
          );
        }}
      </WithSettings>
      <EmbeddingConfigCard />
      <AiSearchCard />
      <NotesTranscriptionCard />
    </div>
  );
}
