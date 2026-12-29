import { useEffect, useMemo, useState } from "react";
import { AudioLines, Bot, Brain, CheckCircle2, Eye, FlaskConical, GraduationCap, ImagePlus, Images } from "lucide-react";

import { Button } from "@/components/shared/Button";
import { useAppSettings, useUpdateAppSettings } from "@/hooks/useAdminUsers";
import { useAvailableModels } from "@/hooks/useProviders";
import { cn } from "@/utils/cn";
import type { AppSettings, AvailableModel } from "@/api/types";
import type { AppSettingsPatch } from "@/api/admin";
import { useModelStore } from "@/store/modelStore";

import { AiSearchCard } from "@/mail/AdminSearchCard";
import { NotesTranscriptionCard } from "@/notes/AdminTranscriptionCard";

import { EmbeddingConfigCard } from "./CustomModelsPanel";
import { SettingsCard } from "./SettingsCard";

/**
 * Admin → Models → Defaults.
 *
 * Houses the three workspace-wide "which model does Promptly reach
 * for when it needs role X?" knobs:
 *
 *   1. **Default chat model** — the model a brand-new conversation
 *      starts with when the user has *no* personal default on their
 *      Account page. Personal defaults take precedence; this is a
 *      workspace-level fallback that makes onboarding smoother
 *      (otherwise the catalog's first-alphabetical entry wins,
 *      which is arbitrary).
 *   2. **Vision relay** — model used to caption images for chat
 *      models that can't see them. Filtered to vision-capable
 *      catalog entries.
 *   3. **Embedding model** — model used to chunk + embed files in
 *      Custom Models' knowledge libraries. Has its own modal
 *      because of the local-vs-API mode toggle + dimension picker;
 *      reused verbatim from where it lived inside the Custom
 *      Models panel.
 *
 * Why one tab instead of three locations: each setting answers the
 * same kind of question ("which model fulfils role X?"), so grouping
 * them collapses three pickers' worth of cognitive load into one
 * page. Admins land here once during install and rarely again.
 */
export function DefaultsTab() {
  const { data, isLoading, isError } = useAppSettings();
  const update = useUpdateAppSettings();

  if (isLoading) {
    return (
      <div className="text-sm text-[var(--text-muted)]">Loading defaults…</div>
    );
  }
  if (isError || !data) {
    return (
      <div className="text-sm text-red-600 dark:text-red-400">
        Couldn't load workspace defaults. Refresh and try again.
      </div>
    );
  }

  const submit = (patch: AppSettingsPatch) => update.mutateAsync(patch);

  return (
    <div className="space-y-4">
      <header className="mb-2">
        <h2 className="text-sm font-semibold">Default models</h2>
        <p className="text-xs text-[var(--text-muted)]">
          Instance-wide picks for the model roles Promptly needs to fill when a
          user hasn't customised one. They apply to everyone and reference the
          admin's connected providers. None of them override a user's personal
          default on their Account page.
        </p>
      </header>

      <DefaultChatModelCard
        settings={data}
        onSubmit={submit}
        busy={update.isPending}
      />
      <VisionRelayDefaultCard
        settings={data}
        onSubmit={submit}
        busy={update.isPending}
      />
      <ImageGenModelCard
        settings={data}
        onSubmit={submit}
        busy={update.isPending}
      />
      <VoiceModelCard
        settings={data}
        onSubmit={submit}
        busy={update.isPending}
      />
      <PhotosVisionCard
        settings={data}
        onSubmit={submit}
        busy={update.isPending}
      />
      <ResearchModelCard
        settings={data}
        onSubmit={submit}
        busy={update.isPending}
      />
      <MemoryModelCard
        settings={data}
        onSubmit={submit}
        busy={update.isPending}
      />
      <StudyModelCard
        settings={data}
        onSubmit={submit}
        busy={update.isPending}
      />
      <EmbeddingConfigCard />
      <AiSearchCard />
      <NotesTranscriptionCard />
    </div>
  );
}

// --------------------------------------------------------------------
// Shared types
// --------------------------------------------------------------------

interface CardProps {
  settings: AppSettings;
  onSubmit: (patch: AppSettingsPatch) => Promise<unknown>;
  busy: boolean;
}

// --------------------------------------------------------------------
// Default chat model
// --------------------------------------------------------------------

function DefaultChatModelCard({ settings, onSubmit, busy }: CardProps) {
  // Sentinel for the "no admin default" option. The picker encodes
  // real selections as ``<provider_id>::<model_id>`` so the two
  // halves move together (the backend rejects single-half PATCHes).
  const OFF = "";

  const initialKey =
    settings.default_chat_configured &&
    settings.default_chat_provider_id &&
    settings.default_chat_model_id
      ? `${settings.default_chat_provider_id}::${settings.default_chat_model_id}`
      : OFF;

  const [value, setValue] = useState(initialKey);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const { data: models, isLoading: modelsLoading } = useAvailableModels();

  useEffect(() => {
    setValue(initialKey);
  }, [initialKey]);

  useEffect(() => {
    if (!savedAt) return;
    const t = window.setTimeout(() => setSavedAt(null), 3000);
    return () => window.clearTimeout(t);
  }, [savedAt]);

  // No filter: any model can serve as the default chat starter.
  const eligible: AvailableModel[] = (models ?? []).filter((m) => !m.needs_setup);

  const grouped = useMemo(() => {
    const byProvider = new Map<string, AvailableModel[]>();
    for (const m of eligible) {
      const existing = byProvider.get(m.provider_name) ?? [];
      existing.push(m);
      byProvider.set(m.provider_name, existing);
    }
    return Array.from(byProvider.entries()).sort((a, b) =>
      a[0].localeCompare(b[0]),
    );
  }, [eligible]);

  const dirty = value !== initialKey;

  const handleSave = async () => {
    setError(null);
    try {
      if (value === OFF) {
        await onSubmit({
          default_chat_provider_id: null,
          default_chat_model_id: null,
        });
        useModelStore.getState().setAdminDefault(null, null);
      } else {
        const [provider_id, ...rest] = value.split("::");
        const model_id = rest.join("::");
        if (!provider_id || !model_id) {
          setError("Pick a model from the list, or choose Off.");
          return;
        }
        await onSubmit({
          default_chat_provider_id: provider_id,
          default_chat_model_id: model_id,
        });
        // Push the change straight into the local modelStore so the
        // admin's own picker reflects the new fallback without
        // waiting for a re-bootstrap.
        useModelStore.getState().setAdminDefault(provider_id, model_id);
      }
      setSavedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <SettingsCard
      title="Default chat model"
      icon={<Bot className="h-4 w-4" />}
      footer={
        <>
          {error && (
            <span className="mr-auto text-xs text-red-600 dark:text-red-400">
              {error}
            </span>
          )}
          {savedAt && !error && (
            <span className="mr-auto inline-flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Saved
            </span>
          )}
          {dirty && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setValue(initialKey);
                setError(null);
              }}
              disabled={busy}
            >
              Discard
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            disabled={!dirty || busy}
            loading={busy}
          >
            Save
          </Button>
        </>
      }
    >
      <p className="mb-3 text-xs text-[var(--text-muted)]">
        Workspace-wide fallback model used when a user opens a fresh chat
        and hasn't set their own default under{" "}
        <span className="font-medium">Account → Chat preferences</span>.
        Users who have picked a personal default are unaffected.
      </p>
      <ul className="mb-4 space-y-1 text-xs text-[var(--text-muted)]">
        <li>
          <strong>Who sees this:</strong> new users on their first chat,
          and existing users who haven't customised their Account default.
        </li>
        <li>
          <strong>Doesn't override:</strong> personal defaults, existing
          conversations, or explicit picker choices.
        </li>
        <li>
          <strong>Off:</strong> picker falls back to the first available
          model in the catalog (historical behaviour).
        </li>
      </ul>
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="text-xs font-medium text-[var(--text-muted)]">
          Fallback model
        </span>
        <select
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
            setSavedAt(null);
          }}
          disabled={busy || modelsLoading}
          className={cn(
            "rounded-card border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm",
            "focus:outline-none focus:ring-2 focus:ring-[var(--ring)]",
            "disabled:cursor-not-allowed disabled:opacity-60",
          )}
        >
          <option value={OFF}>Off — use the catalog's first available model</option>
          {grouped.map(([providerName, entries]) => (
            <optgroup key={providerName} label={providerName}>
              {entries.map((m) => (
                <option
                  key={`${m.provider_id}::${m.model_id}`}
                  value={`${m.provider_id}::${m.model_id}`}
                >
                  {m.display_name || m.model_id}
                  {m.is_custom ? " (custom)" : ""}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        {modelsLoading && (
          <span className="text-xs text-[var(--text-muted)]">
            Loading models…
          </span>
        )}
        {!modelsLoading && eligible.length === 0 && (
          <span className="text-xs text-amber-700 dark:text-amber-300">
            No models in the catalog yet. Connect a provider on the
            Connections tab first.
          </span>
        )}
      </label>
    </SettingsCard>
  );
}

// --------------------------------------------------------------------
// Vision relay — same shape as the chat-default card, filtered to
// vision-capable models only.
// --------------------------------------------------------------------

function VisionRelayDefaultCard({ settings, onSubmit, busy }: CardProps) {
  const OFF = "";

  const initialKey =
    settings.vision_relay_configured &&
    settings.vision_relay_provider_id &&
    settings.vision_relay_model_id
      ? `${settings.vision_relay_provider_id}::${settings.vision_relay_model_id}`
      : OFF;

  const [value, setValue] = useState(initialKey);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const { data: models, isLoading: modelsLoading } = useAvailableModels();

  useEffect(() => {
    setValue(initialKey);
  }, [initialKey]);

  useEffect(() => {
    if (!savedAt) return;
    const t = window.setTimeout(() => setSavedAt(null), 3000);
    return () => window.clearTimeout(t);
  }, [savedAt]);

  // Only vision-capable models — Custom Models that wrap a vision base
  // are intentionally included since admins might have a tuned wrapper
  // they prefer for relay duties.
  const visionModels: AvailableModel[] = (models ?? []).filter(
    (m) => m.supports_vision === true,
  );

  const grouped = useMemo(() => {
    const byProvider = new Map<string, AvailableModel[]>();
    for (const m of visionModels) {
      const existing = byProvider.get(m.provider_name) ?? [];
      existing.push(m);
      byProvider.set(m.provider_name, existing);
    }
    return Array.from(byProvider.entries()).sort((a, b) =>
      a[0].localeCompare(b[0]),
    );
  }, [visionModels]);

  const dirty = value !== initialKey;

  const handleSave = async () => {
    setError(null);
    try {
      if (value === OFF) {
        await onSubmit({
          vision_relay_provider_id: null,
          vision_relay_model_id: null,
        });
        useModelStore.getState().setVisionRelay(null, null);
      } else {
        const [provider_id, ...rest] = value.split("::");
        const model_id = rest.join("::");
        if (!provider_id || !model_id) {
          setError("Pick a vision model from the list to enable the relay.");
          return;
        }
        await onSubmit({
          vision_relay_provider_id: provider_id,
          vision_relay_model_id: model_id,
        });
        // Sync the local mirror so the admin's own composer reflects
        // the change without waiting for a page reload — same pattern
        // the default-chat-model card uses.
        useModelStore.getState().setVisionRelay(provider_id, model_id);
      }
      setSavedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <SettingsCard
      title="Vision relay"
      icon={<Eye className="h-4 w-4" />}
      footer={
        <>
          {error && (
            <span className="mr-auto text-xs text-red-600 dark:text-red-400">
              {error}
            </span>
          )}
          {savedAt && !error && (
            <span className="mr-auto inline-flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Saved
            </span>
          )}
          {dirty && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setValue(initialKey);
                setError(null);
              }}
              disabled={busy}
            >
              Discard
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            disabled={!dirty || busy}
            loading={busy}
          >
            Save
          </Button>
        </>
      }
    >
      <p className="mb-3 text-xs text-[var(--text-muted)]">
        When a user attaches an image to a chat whose active model can't
        read images natively, Promptly routes each image through this
        vision-capable model to produce a text caption first, then splices
        the caption into the prompt so the chat model can respond as if it
        had seen the image. A pair of chips in the chat shows what
        happened.
      </p>
      <ul className="mb-4 space-y-1 text-xs text-[var(--text-muted)]">
        <li>
          <strong>Best for:</strong> photos, whiteboards, UI mockups,
          "what's in this image" questions.
        </li>
        <li>
          <strong>Worse than native vision for:</strong> code screenshots,
          dense tables, exact-text extraction (receipts, forms).
        </li>
        <li>
          <strong>Cost &amp; latency:</strong> one extra request per image
          (~1-3s, sub-cent on Gemini Flash / GPT-4o-mini).
        </li>
        <li>
          <strong>Privacy:</strong> images leave Promptly via this provider
          — pick a local model (e.g. llava on Ollama) for strict-privacy
          installs.
        </li>
      </ul>
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="text-xs font-medium text-[var(--text-muted)]">
          Relay model
        </span>
        <select
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
            setSavedAt(null);
          }}
          disabled={busy || modelsLoading}
          className={cn(
            "rounded-card border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm",
            "focus:outline-none focus:ring-2 focus:ring-[var(--ring)]",
            "disabled:cursor-not-allowed disabled:opacity-60",
          )}
        >
          <option value={OFF}>
            Off — silently drop images on non-vision models
          </option>
          {grouped.map(([providerName, entries]) => (
            <optgroup key={providerName} label={providerName}>
              {entries.map((m) => (
                <option
                  key={`${m.provider_id}::${m.model_id}`}
                  value={`${m.provider_id}::${m.model_id}`}
                >
                  {m.display_name || m.model_id}
                  {m.is_custom ? " (custom)" : ""}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        {modelsLoading && (
          <span className="text-xs text-[var(--text-muted)]">
            Loading vision-capable models…
          </span>
        )}
        {!modelsLoading && visionModels.length === 0 && (
          <span className="text-xs text-amber-700 dark:text-amber-300">
            No vision-capable models in the catalog yet. Add a provider
            with a vision model (Gemini, GPT-4o, llava, …) to enable the
            relay.
          </span>
        )}
      </label>
    </SettingsCard>
  );
}

// --------------------------------------------------------------------
// Image generation model — filtered to models that can *emit* images.
// This is the model the `generate_image` chat tool renders with; users
// never pick an image model themselves.
// --------------------------------------------------------------------

function ImageGenModelCard({ settings, onSubmit, busy }: CardProps) {
  const OFF = "";

  const initialKey =
    settings.image_gen_configured &&
    settings.image_gen_provider_id &&
    settings.image_gen_model_id
      ? `${settings.image_gen_provider_id}::${settings.image_gen_model_id}`
      : OFF;

  const [value, setValue] = useState(initialKey);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const { data: models, isLoading: modelsLoading } = useAvailableModels();

  useEffect(() => {
    setValue(initialKey);
  }, [initialKey]);

  useEffect(() => {
    if (!savedAt) return;
    const t = window.setTimeout(() => setSavedAt(null), 3000);
    return () => window.clearTimeout(t);
  }, [savedAt]);

  // Only models that can actually emit images. Custom Models that wrap
  // an image-output base are included for parity with the other cards.
  const imageModels: AvailableModel[] = (models ?? []).filter(
    (m) => m.supports_image_output === true,
  );

  const grouped = useMemo(() => {
    const byProvider = new Map<string, AvailableModel[]>();
    for (const m of imageModels) {
      const existing = byProvider.get(m.provider_name) ?? [];
      existing.push(m);
      byProvider.set(m.provider_name, existing);
    }
    return Array.from(byProvider.entries()).sort((a, b) =>
      a[0].localeCompare(b[0]),
    );
  }, [imageModels]);

  const dirty = value !== initialKey;

  const handleSave = async () => {
    setError(null);
    try {
      if (value === OFF) {
        await onSubmit({
          image_gen_provider_id: null,
          image_gen_model_id: null,
        });
      } else {
        const [provider_id, ...rest] = value.split("::");
        const model_id = rest.join("::");
        if (!provider_id || !model_id) {
          setError("Pick an image model from the list, or choose Off.");
          return;
        }
        await onSubmit({
          image_gen_provider_id: provider_id,
          image_gen_model_id: model_id,
        });
      }
      setSavedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <SettingsCard
      title="Image generation model"
      icon={<ImagePlus className="h-4 w-4" />}
      footer={
        <>
          {error && (
            <span className="mr-auto text-xs text-red-600 dark:text-red-400">
              {error}
            </span>
          )}
          {savedAt && !error && (
            <span className="mr-auto inline-flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Saved
            </span>
          )}
          {dirty && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setValue(initialKey);
                setError(null);
              }}
              disabled={busy}
            >
              Discard
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            disabled={!dirty || busy}
            loading={busy}
          >
            Save
          </Button>
        </>
      }
    >
      <p className="mb-3 text-xs text-[var(--text-muted)]">
        The model used whenever a user asks the chat to make a picture,
        illustration, logo, or edit an attached image — the AI
        calls the image tool and renders with this model. Users don't
        select image models themselves, so this one applies to everyone
        who has image generation enabled on their account.
      </p>
      <ul className="mb-4 space-y-1 text-xs text-[var(--text-muted)]">
        <li>
          <strong>Per-user access:</strong> toggle who can generate images
          under <span className="font-medium">Users → edit user</span>.
        </li>
        <li>
          <strong>Off:</strong> falls back to the first image-capable model
          in the catalog (historical behaviour).
        </li>
      </ul>
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="text-xs font-medium text-[var(--text-muted)]">
          Image model
        </span>
        <select
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
            setSavedAt(null);
          }}
          disabled={busy || modelsLoading}
          className={cn(
            "rounded-card border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm",
            "focus:outline-none focus:ring-2 focus:ring-[var(--ring)]",
            "disabled:cursor-not-allowed disabled:opacity-60",
          )}
        >
          <option value={OFF}>
            Off — use the catalog's first image-capable model
          </option>
          {grouped.map(([providerName, entries]) => (
            <optgroup key={providerName} label={providerName}>
              {entries.map((m) => (
                <option
                  key={`${m.provider_id}::${m.model_id}`}
                  value={`${m.provider_id}::${m.model_id}`}
                >
                  {m.display_name || m.model_id}
                  {m.is_custom ? " (custom)" : ""}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        {modelsLoading && (
          <span className="text-xs text-[var(--text-muted)]">
            Loading image-capable models…
          </span>
        )}
        {!modelsLoading && imageModels.length === 0 && (
          <span className="text-xs text-amber-700 dark:text-amber-300">
            No image-capable models in the catalog yet. Enable one (e.g.
            google/gemini-2.5-flash-image) on the Connections tab first.
          </span>
        )}
      </label>
    </SettingsCard>
  );
}

// --------------------------------------------------------------------
// Voice model — used for real-time voice-mode turns. Any model is valid,
// but a fast/low-latency tier is strongly preferred (latency dominates
// the spoken round-trip).
// --------------------------------------------------------------------

function VoiceModelCard({ settings, onSubmit, busy }: CardProps) {
  const OFF = "";

  const initialKey =
    settings.voice_configured &&
    settings.voice_provider_id &&
    settings.voice_model_id
      ? `${settings.voice_provider_id}::${settings.voice_model_id}`
      : OFF;

  const [value, setValue] = useState(initialKey);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const { data: models, isLoading: modelsLoading } = useAvailableModels();

  useEffect(() => {
    setValue(initialKey);
  }, [initialKey]);

  useEffect(() => {
    if (!savedAt) return;
    const t = window.setTimeout(() => setSavedAt(null), 3000);
    return () => window.clearTimeout(t);
  }, [savedAt]);

  const eligible: AvailableModel[] = (models ?? []).filter((m) => !m.needs_setup);

  const grouped = useMemo(() => {
    const byProvider = new Map<string, AvailableModel[]>();
    for (const m of eligible) {
      const existing = byProvider.get(m.provider_name) ?? [];
      existing.push(m);
      byProvider.set(m.provider_name, existing);
    }
    return Array.from(byProvider.entries()).sort((a, b) =>
      a[0].localeCompare(b[0]),
    );
  }, [eligible]);

  const dirty = value !== initialKey;

  const handleSave = async () => {
    setError(null);
    try {
      if (value === OFF) {
        await onSubmit({ voice_provider_id: null, voice_model_id: null });
      } else {
        const [provider_id, ...rest] = value.split("::");
        const model_id = rest.join("::");
        if (!provider_id || !model_id) {
          setError("Pick a model from the list, or choose Off.");
          return;
        }
        await onSubmit({ voice_provider_id: provider_id, voice_model_id: model_id });
      }
      setSavedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <SettingsCard
      title="Voice model"
      icon={<AudioLines className="h-4 w-4" />}
      footer={
        <>
          {error && (
            <span className="mr-auto text-xs text-red-600 dark:text-red-400">
              {error}
            </span>
          )}
          {savedAt && !error && (
            <span className="mr-auto inline-flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Saved
            </span>
          )}
          {dirty && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setValue(initialKey);
                setError(null);
              }}
              disabled={busy}
            >
              Discard
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            disabled={!dirty || busy}
            loading={busy}
          >
            Save
          </Button>
        </>
      }
    >
      <p className="mb-3 text-xs text-[var(--text-muted)]">
        The model used for real-time <span className="font-medium">voice
        mode</span> turns. In a spoken conversation, model latency is what
        the user feels most — so this overrides each user's chat model on
        voice turns only, letting you pin a fast model without changing how
        text chat behaves.{" "}
        <span className="font-medium">Off</span> = voice turns use the
        user's current chat model.
      </p>
      <ul className="mb-4 space-y-1 text-xs text-[var(--text-muted)]">
        <li>
          <strong>Recommended:</strong> fast/low-latency tier — DeepSeek V4
          Flash, Gemini Flash, Claude Haiku. Speed beats depth here.
        </li>
        <li>
          <strong>Avoid:</strong> reasoning models — the "thinking" delay
          makes a live conversation feel sluggish.
        </li>
      </ul>
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="text-xs font-medium text-[var(--text-muted)]">
          Voice model
        </span>
        <select
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
            setSavedAt(null);
          }}
          disabled={busy || modelsLoading}
          className={cn(
            "rounded-card border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm",
            "focus:outline-none focus:ring-2 focus:ring-[var(--ring)]",
            "disabled:cursor-not-allowed disabled:opacity-60",
          )}
        >
          <option value={OFF}>Off — use each user's current chat model</option>
          {grouped.map(([providerName, entries]) => (
            <optgroup key={providerName} label={providerName}>
              {entries.map((m) => (
                <option
                  key={`${m.provider_id}::${m.model_id}`}
                  value={`${m.provider_id}::${m.model_id}`}
                >
                  {m.display_name || m.model_id}
                  {m.is_custom ? " (custom)" : ""}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        {modelsLoading && (
          <span className="text-xs text-[var(--text-muted)]">
            Loading models…
          </span>
        )}
      </label>
    </SettingsCard>
  );
}

// --------------------------------------------------------------------
// Photos vision (PH-2) — describes the photos of people who turn
// "Describe my photos" on. A cloud model is limited to so many photos a
// month, across everyone; a local one isn't.
// --------------------------------------------------------------------

function PhotosVisionCard({ settings, onSubmit, busy }: CardProps) {
  const OFF = "";
  const initialKey =
    settings.photos_vision_configured && settings.photos_vision_provider_id && settings.photos_vision_model_id
      ? `${settings.photos_vision_provider_id}::${settings.photos_vision_model_id}`
      : OFF;
  const initialLimit = String(settings.photos_vision_monthly_limit ?? 2000);
  const [value, setValue] = useState(initialKey);
  const [limit, setLimit] = useState(initialLimit);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const { data: models, isLoading: modelsLoading } = useAvailableModels();

  useEffect(() => setValue(initialKey), [initialKey]);
  useEffect(() => setLimit(initialLimit), [initialLimit]);
  useEffect(() => {
    if (!savedAt) return;
    const t = window.setTimeout(() => setSavedAt(null), 3000);
    return () => window.clearTimeout(t);
  }, [savedAt]);

  const grouped = useMemo(() => {
    const byProvider = new Map<string, AvailableModel[]>();
    for (const m of models ?? []) {
      const existing = byProvider.get(m.provider_name) ?? [];
      existing.push(m);
      byProvider.set(m.provider_name, existing);
    }
    return Array.from(byProvider.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [models]);

  const dirty = value !== initialKey || limit !== initialLimit;

  const handleSave = async () => {
    setError(null);
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 0) {
      setError("The monthly limit is a whole number of photos.");
      return;
    }
    try {
      if (value === OFF) {
        await onSubmit({ photos_vision_provider_id: null, photos_vision_model_id: null, photos_vision_monthly_limit: n });
      } else {
        const [provider_id, ...rest] = value.split("::");
        const model_id = rest.join("::");
        if (!provider_id || !model_id) {
          setError("Pick a model from the list, or choose Off.");
          return;
        }
        await onSubmit({ photos_vision_provider_id: provider_id, photos_vision_model_id: model_id, photos_vision_monthly_limit: n });
      }
      setSavedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <SettingsCard
      title="Photos vision"
      icon={<Images className="h-4 w-4" />}
      footer={
        <>
          {error && <span className="mr-auto text-xs text-red-600 dark:text-red-400">{error}</span>}
          {savedAt && !error && (
            <span className="mr-auto inline-flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Saved
            </span>
          )}
          {dirty && (
            <Button variant="ghost" size="sm" onClick={() => { setValue(initialKey); setLimit(initialLimit); setError(null); }} disabled={busy}>
              Discard
            </Button>
          )}
          <Button variant="primary" size="sm" onClick={handleSave} disabled={!dirty || busy} loading={busy}>
            Save
          </Button>
        </>
      }
    >
      <p className="mb-3 text-xs text-[var(--text-muted)]">
        Writes a sentence and a few tags for each photo of the people who turn{" "}
        <span className="font-medium">Describe my photos</span> on (Photos → settings), so they can search for
        “birthday party” or “sunset on the water”. Each person sees this model's name before turning it on. A model on
        this server (Ollama, or a provider on your network) describes as many as it's given; a cloud model only up to the
        monthly limit below, across everyone. Photos are sent at most 1024 px, without their location.
      </p>
      <ul className="mb-4 space-y-1 text-xs text-[var(--text-muted)]">
        <li>
          <strong>Needs:</strong> a model that can see images — one running locally (e.g. in Ollama), or a cloud one.
        </li>
      </ul>
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="text-xs font-medium text-[var(--text-muted)]">Photos vision model</span>
        <select
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
            setSavedAt(null);
          }}
          disabled={busy || modelsLoading}
          className={cn(
            "rounded-card border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm",
            "focus:outline-none focus:ring-2 focus:ring-[var(--ring)]",
            "disabled:cursor-not-allowed disabled:opacity-60",
          )}
        >
          <option value={OFF}>Off — photos aren't described</option>
          {grouped.map(([providerName, entries]) => (
            <optgroup key={providerName} label={providerName}>
              {entries.map((m) => (
                <option key={`${m.provider_id}::${m.model_id}`} value={`${m.provider_id}::${m.model_id}`}>
                  {m.display_name || m.model_id}
                  {m.is_custom ? " (custom)" : ""}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <label className="mt-3 flex flex-col gap-1.5 text-sm">
        <span className="text-xs font-medium text-[var(--text-muted)]">Photos a cloud model may describe each month</span>
        <input
          type="number"
          min={0}
          step={100}
          value={limit}
          onChange={(e) => {
            setLimit(e.target.value);
            setSavedAt(null);
          }}
          disabled={busy}
          className="w-40 rounded-card border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
        />
      </label>
    </SettingsCard>
  );
}

// --------------------------------------------------------------------
// Research model — same shape as the other pickers. Any capable model
// is valid; the admin can choose any model in the catalog.
// --------------------------------------------------------------------

function ResearchModelCard({ settings, onSubmit, busy }: CardProps) {
  const OFF = "";

  const initialKey =
    settings.research_configured &&
    settings.research_provider_id &&
    settings.research_model_id
      ? `${settings.research_provider_id}::${settings.research_model_id}`
      : OFF;

  const [value, setValue] = useState(initialKey);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const { data: models, isLoading: modelsLoading } = useAvailableModels();

  useEffect(() => {
    setValue(initialKey);
  }, [initialKey]);

  useEffect(() => {
    if (!savedAt) return;
    const t = window.setTimeout(() => setSavedAt(null), 3000);
    return () => window.clearTimeout(t);
  }, [savedAt]);

  const eligible: AvailableModel[] = (models ?? []).filter((m) => !m.needs_setup);

  const grouped = useMemo(() => {
    const byProvider = new Map<string, AvailableModel[]>();
    for (const m of eligible) {
      const existing = byProvider.get(m.provider_name) ?? [];
      existing.push(m);
      byProvider.set(m.provider_name, existing);
    }
    return Array.from(byProvider.entries()).sort((a, b) =>
      a[0].localeCompare(b[0])
    );
  }, [eligible]);

  const dirty = value !== initialKey;

  const handleSave = async () => {
    setError(null);
    try {
      if (value === OFF) {
        await onSubmit({ research_provider_id: null, research_model_id: null });
      } else {
        const [provider_id, ...rest] = value.split("::");
        const model_id = rest.join("::");
        if (!provider_id || !model_id) {
          setError("Pick a model from the list, or choose Off.");
          return;
        }
        await onSubmit({ research_provider_id: provider_id, research_model_id: model_id });
      }
      setSavedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <SettingsCard
      title="Deep Research model"
      icon={<FlaskConical className="h-4 w-4" />}
      footer={
        <>
          {error && (
            <span className="mr-auto text-xs text-red-600 dark:text-red-400">
              {error}
            </span>
          )}
          {savedAt && !error && (
            <span className="mr-auto inline-flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Saved
            </span>
          )}
          {dirty && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => { setValue(initialKey); setError(null); }}
              disabled={busy}
            >
              Discard
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            disabled={busy || !dirty}
          >
            Save
          </Button>
        </>
      }
    >
      <label className="flex flex-col gap-2">
        <p className="text-xs leading-relaxed text-[var(--text-muted)]">
          When set, every Deep Research run uses this model regardless of
          the user&apos;s current chat model — ideal for pointing research at a
          capable pro model (e.g. Claude Opus) while users chat with a
          faster model. Users continue chatting with their selected model
          after research completes.{" "}
          <span className="font-medium">Off</span> = fall back to each
          user&apos;s current chat model.
        </p>
        <select
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
            setSavedAt(null);
          }}
          disabled={busy || modelsLoading}
          className={cn(
            "rounded-card border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm",
            "focus:outline-none focus:ring-2 focus:ring-[var(--ring)]",
            "disabled:cursor-not-allowed disabled:opacity-60"
          )}
        >
          <option value={OFF}>Off — use each user&apos;s current chat model</option>
          {grouped.map(([providerName, entries]) => (
            <optgroup key={providerName} label={providerName}>
              {entries.map((m) => (
                <option
                  key={`${m.provider_id}::${m.model_id}`}
                  value={`${m.provider_id}::${m.model_id}`}
                >
                  {m.display_name || m.model_id}
                  {m.is_custom ? " (custom)" : ""}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        {modelsLoading && (
          <span className="text-xs text-[var(--text-muted)]">
            Loading models…
          </span>
        )}
      </label>
    </SettingsCard>
  );
}

// Memory model (optional cheap extractor for capture + consolidation)
// --------------------------------------------------------------------

function MemoryModelCard({ settings, onSubmit, busy }: CardProps) {
  const OFF = "";

  const initialKey =
    settings.memory_configured &&
    settings.memory_provider_id &&
    settings.memory_model_id
      ? `${settings.memory_provider_id}::${settings.memory_model_id}`
      : OFF;

  const [value, setValue] = useState(initialKey);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const { data: models, isLoading: modelsLoading } = useAvailableModels();

  useEffect(() => { setValue(initialKey); }, [initialKey]);

  useEffect(() => {
    if (!savedAt) return;
    const t = window.setTimeout(() => setSavedAt(null), 3000);
    return () => window.clearTimeout(t);
  }, [savedAt]);

  const eligible: AvailableModel[] = (models ?? []).filter((m) => !m.needs_setup);

  const grouped = useMemo(() => {
    const byProvider = new Map<string, AvailableModel[]>();
    for (const m of eligible) {
      const existing = byProvider.get(m.provider_name) ?? [];
      existing.push(m);
      byProvider.set(m.provider_name, existing);
    }
    return Array.from(byProvider.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [eligible]);

  const dirty = value !== initialKey;

  const handleSave = async () => {
    setError(null);
    try {
      if (value === OFF) {
        await onSubmit({ memory_provider_id: null, memory_model_id: null });
      } else {
        const [provider_id, ...rest] = value.split("::");
        const model_id = rest.join("::");
        if (!provider_id || !model_id) {
          setError("Pick a model from the list, or choose Off.");
          return;
        }
        await onSubmit({ memory_provider_id: provider_id, memory_model_id: model_id });
      }
      setSavedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <SettingsCard
      title="Memory model"
      icon={<Brain className="h-4 w-4" />}
      footer={
        <>
          {error && (
            <span className="mr-auto text-xs text-red-600 dark:text-red-400">{error}</span>
          )}
          {savedAt && !error && (
            <span className="mr-auto inline-flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Saved
            </span>
          )}
          {dirty && (
            <Button variant="ghost" size="sm" onClick={() => { setValue(initialKey); setError(null); }} disabled={busy}>
              Discard
            </Button>
          )}
          <Button variant="primary" size="sm" onClick={handleSave} disabled={busy || !dirty} loading={busy}>
            Save
          </Button>
        </>
      }
    >
      <p className="mb-3 text-xs text-[var(--text-muted)]">
        Optional dedicated model for cross-chat memory work: the post-turn
        capture pass that lifts durable facts out of conversations, and the
        "Tidy up" consolidation pass on the Account → Memory panel. Both
        are small strict-JSON extraction jobs.{" "}
        <span className="font-medium">Off</span> = capture rides whatever
        model each conversation uses (cost varies; small local models may
        extract poorly).
      </p>
      <ul className="mb-4 space-y-1 text-xs text-[var(--text-muted)]">
        <li>
          <strong>Recommended:</strong> fast/cheap tier — Claude Haiku 4.5,
          Gemini Flash, GPT-5-mini class. Predictable cost per captured
          turn, reliable JSON output.
        </li>
      </ul>
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="text-xs font-medium text-[var(--text-muted)]">Memory model</span>
        <select
          value={value}
          onChange={(e) => { setValue(e.target.value); setError(null); setSavedAt(null); }}
          disabled={busy || modelsLoading}
          className={cn(
            "rounded-card border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm",
            "focus:outline-none focus:ring-2 focus:ring-[var(--ring)]",
            "disabled:cursor-not-allowed disabled:opacity-60",
          )}
        >
          <option value={OFF}>Off — use each conversation's own model</option>
          {grouped.map(([providerName, entries]) => (
            <optgroup key={providerName} label={providerName}>
              {entries.map((m) => (
                <option key={`${m.provider_id}::${m.model_id}`} value={`${m.provider_id}::${m.model_id}`}>
                  {m.display_name || m.model_id}{m.is_custom ? " (custom)" : ""}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        {modelsLoading && (
          <span className="text-xs text-[var(--text-muted)]">Loading models…</span>
        )}
      </label>
    </SettingsCard>
  );
}

// Study model (the teacher in the Study app)
// --------------------------------------------------------------------

function StudyModelCard({ settings, onSubmit, busy }: CardProps) {
  const OFF = "";
  const keyOf = (provider: string | null, model: string | null, on: boolean) => (on && provider && model ? `${provider}::${model}` : OFF);
  const initialKey = keyOf(settings.study_provider_id, settings.study_model_id, settings.study_configured);
  const initialMark = keyOf(settings.study_mark_provider_id, settings.study_mark_model_id, settings.study_mark_configured);

  const [value, setValue] = useState(initialKey);
  const [mark, setMark] = useState(initialMark);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const { data: models, isLoading: modelsLoading } = useAvailableModels();

  useEffect(() => { setValue(initialKey); }, [initialKey]);
  useEffect(() => { setMark(initialMark); }, [initialMark]);

  useEffect(() => {
    if (!savedAt) return;
    const t = window.setTimeout(() => setSavedAt(null), 3000);
    return () => window.clearTimeout(t);
  }, [savedAt]);

  const grouped = useMemo(() => {
    const byProvider = new Map<string, AvailableModel[]>();
    for (const m of models ?? []) {
      const existing = byProvider.get(m.provider_name) ?? [];
      existing.push(m);
      byProvider.set(m.provider_name, existing);
    }
    return Array.from(byProvider.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [models]);

  const dirty = value !== initialKey || mark !== initialMark;

  const handleSave = async () => {
    setError(null);
    try {
      const parts = (key: string) => {
        const [provider, ...rest] = key.split("::");
        return key === OFF ? [null, null] : [provider, rest.join("::")];
      };
      const [study_provider_id, study_model_id] = parts(value);
      const [study_mark_provider_id, study_mark_model_id] = parts(mark);
      await onSubmit({
        ...(value !== initialKey ? { study_provider_id, study_model_id } : {}),
        ...(mark !== initialMark ? { study_mark_provider_id, study_mark_model_id } : {}),
      });
      setSavedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <SettingsCard
      title="Study models"
      icon={<GraduationCap className="h-4 w-4" />}
      footer={
        <>
          {error && <span className="mr-auto text-xs text-red-600 dark:text-red-400">{error}</span>}
          {savedAt && !error && (
            <span className="mr-auto inline-flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Saved
            </span>
          )}
          {dirty && (
            <Button variant="ghost" size="sm" onClick={() => { setValue(initialKey); setMark(initialMark); setError(null); }} disabled={busy}>
              Discard
            </Button>
          )}
          <Button variant="primary" size="sm" onClick={handleSave} disabled={busy || !dirty} loading={busy}>
            Save
          </Button>
        </>
      }
    >
      <p className="mb-3 text-xs text-[var(--text-muted)]">
        The teacher in the Study app. One model writes the lessons: teaching
        well is hard, so this is the place for your strongest. The other reads
        what people wrote and says what's off; a quick one feels best there.
        Sums are worked out by Promptly itself.
      </p>
      <div className="flex flex-col gap-3">
        {([
          ["Writes the lessons", value, setValue, "Use the default chat model", "study-model-select"],
          ["Marks the answers", mark, setMark, "The same one", "study-mark-select"],
        ] as const).map(([label, picked, pick, none, testid]) => (
          <label key={testid} className="flex flex-col gap-1.5 text-sm">
            <span className="text-xs font-medium text-[var(--text-muted)]">{label}</span>
            <select
              data-testid={testid}
              value={picked}
              onChange={(e) => { pick(e.target.value); setError(null); setSavedAt(null); }}
              disabled={busy || modelsLoading}
              className={cn(
                "rounded-card border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm",
                "focus:outline-none focus:ring-2 focus:ring-[var(--ring)]",
                "disabled:cursor-not-allowed disabled:opacity-60",
              )}
            >
              <option value={OFF}>{none}</option>
              {grouped.map(([providerName, entries]) => (
                <optgroup key={providerName} label={providerName}>
                  {entries.map((m) => (
                    <option key={`${m.provider_id}::${m.model_id}`} value={`${m.provider_id}::${m.model_id}`}>
                      {m.display_name || m.model_id}{m.is_custom ? " (custom)" : ""}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
        ))}
        {modelsLoading && <span className="text-xs text-[var(--text-muted)]">Loading models…</span>}
      </div>
    </SettingsCard>
  );
}
