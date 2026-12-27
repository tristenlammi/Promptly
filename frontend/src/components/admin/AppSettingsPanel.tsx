import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  CloudDownload,
  Gauge,
  Globe,
  KeyRound,
  TrafficCone,
  Loader2,
  Mail,
  ShieldAlert,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";

import { Button } from "@/components/shared/Button";
import { useAppSettings, useUpdateAppSettings } from "@/hooks/useAdminUsers";
import { cn } from "@/utils/cn";
import type { AppSettings } from "@/api/types";
import { apiClient } from "@/api/client";
import { adminApi, type AppSettingsPatch } from "@/api/admin";
import { apiErrorMessage } from "@/utils/apiError";

import { MapsRegionsCard } from "@/maps/regions/MapsRegionsCard";

import { SettingsCard } from "./SettingsCard";

/**
 * Admin view + editor for the global ``app_settings`` row.
 *
 * Two cards:
 *   1. Authentication — currently the MFA master switch. Enabling it
 *      forces every user without MFA enrolled into the enrollment
 *      flow on next login (Phase 2 wiring).
 *   2. SMTP — credentials used by 2FA email codes and any future
 *      transactional mail. The password is write-only — the API
 *      returns a ``smtp_password_set`` boolean instead of the value.
 *
 * The form tracks dirty state per field so we only PATCH what changed,
 * which keeps audit-log entries readable.
 */
export function AppSettingsPanel() {
  const { data, isLoading, isError, error, refetch } = useAppSettings();
  const update = useUpdateAppSettings();

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading settings...
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div
        role="alert"
        className="rounded-card border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-400"
      >
        Failed to load settings:{" "}
        {error instanceof Error ? error.message : "Unknown error"}
        <Button size="sm" variant="ghost" className="ml-3" onClick={() => refetch()}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PublicUrlCard
        settings={data}
        onSubmit={(patch) => update.mutateAsync(patch)}
        busy={update.isPending}
      />
      <AuthCard
        settings={data}
        onSubmit={(patch) => update.mutateAsync(patch)}
        busy={update.isPending}
      />
      <SmtpCard
        settings={data}
        onSubmit={(patch) => update.mutateAsync(patch)}
        busy={update.isPending}
      />
      <MapDataWarning />
      <MapsRegionsCard />
      <MapsTrafficCard
        settings={data}
        onSubmit={(patch) => update.mutateAsync(patch)}
        busy={update.isPending}
      />
      <MapsOfflineCard />
      <OidcCard
        settings={data}
        onSubmit={(patch) => update.mutateAsync(patch)}
        busy={update.isPending}
      />
      <QuotasCard
        settings={data}
        onSubmit={(patch) => update.mutateAsync(patch)}
        busy={update.isPending}
      />
      <ChatToolLimitsCard
        settings={data}
        onSubmit={(patch) => update.mutateAsync(patch)}
        busy={update.isPending}
      />
    </div>
  );
}

// --------------------------------------------------------------------
// Public URL card — used to build OAuth redirect URIs behind a proxy
// --------------------------------------------------------------------

function PublicUrlCard({ settings, onSubmit, busy }: CardSubmit) {
  const initial = (settings.public_origins ?? [])[0] ?? "";
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  useEffect(() => { setValue(initial); }, [initial]);

  const dirty = value.trim() !== initial;

  const handleSave = async () => {
    setError(null);
    const trimmed = value.trim();
    if (trimmed && !/^https?:\/\/.+/.test(trimmed)) {
      setError("Must be a full URL starting with https:// (or http:// for local dev).");
      return;
    }
    try {
      await onSubmit({ public_origins: trimmed ? [trimmed] : [] });
      setSavedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    if (!savedAt) return;
    const t = window.setTimeout(() => setSavedAt(null), 3000);
    return () => window.clearTimeout(t);
  }, [savedAt]);

  return (
    <SettingsCard
      title="Public URL"
      icon={<Globe className="h-4 w-4" />}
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
            <Button variant="ghost" size="sm" onClick={() => { setValue(initial); setError(null); }} disabled={busy}>
              Discard
            </Button>
          )}
          <Button variant="primary" size="sm" onClick={handleSave} disabled={!dirty || busy} loading={busy}>
            Save
          </Button>
        </>
      }
    >
      <p className="mb-4 text-xs text-[var(--text-muted)]">
        The externally reachable URL for this Promptly instance (e.g.{" "}
        <code className="rounded bg-black/[0.05] px-1 py-0.5 text-[11px] dark:bg-white/[0.06]">
          https://ai.example.com
        </code>
        ). Used to build OAuth redirect URIs for Gmail and other integrations
        when Promptly is behind a reverse proxy. Leave empty if running on
        localhost only.
      </p>
      <Field
        label="Public URL"
        value={value}
        onChange={(v) => { setValue(v); setError(null); setSavedAt(null); }}
        placeholder="https://ai.example.com"
        disabled={busy}
      />
    </SettingsCard>
  );
}

// Vision-relay card lives in ``DefaultsTab.tsx`` (Admin → Models →
// Defaults) where it sits alongside the global default-chat-model
// and embedding-model pickers — the three "which model for role X"
// knobs stay collocated.

// --------------------------------------------------------------------
// Chat tool limits — per-turn cap on the web_search tool
// --------------------------------------------------------------------
const WEB_SEARCH_CAP_MIN = 1;
const WEB_SEARCH_CAP_MAX = 20;

function ChatToolLimitsCard({ settings, onSubmit, busy }: CardSubmit) {
  const initial = String(settings.chat_max_web_searches_per_turn);
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  // Resync when the source-of-truth changes (after save / refetch).
  useEffect(() => {
    setValue(initial);
  }, [initial]);

  const dirty = value !== initial;

  const handleSave = async () => {
    setError(null);
    const trimmed = value.trim();
    const parsed = Number(trimmed);
    if (
      trimmed === "" ||
      !Number.isFinite(parsed) ||
      !Number.isInteger(parsed) ||
      parsed < WEB_SEARCH_CAP_MIN ||
      parsed > WEB_SEARCH_CAP_MAX
    ) {
      setError(
        `Cap must be a whole number between ${WEB_SEARCH_CAP_MIN} and ${WEB_SEARCH_CAP_MAX}.`,
      );
      return;
    }
    try {
      await onSubmit({ chat_max_web_searches_per_turn: parsed });
      setSavedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    if (!savedAt) return;
    const t = window.setTimeout(() => setSavedAt(null), 3000);
    return () => window.clearTimeout(t);
  }, [savedAt]);

  return (
    <SettingsCard
      title="Chat tool limits"
      icon={<Globe className="h-4 w-4" />}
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
                setValue(initial);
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
      <p className="mb-4 text-xs text-[var(--text-muted)]">
        Hard cap on how many times a single assistant reply can call the{" "}
        <code className="rounded bg-black/[0.05] px-1 py-0.5 text-[11px] dark:bg-white/[0.06]">
          web_search
        </code>{" "}
        tool. Raise this if you see the model running out of searches on
        research-heavy questions; lower it to protect your search-API
        quota from runaway loops. Calls past the cap are silently
        suppressed in the chat UI when at least one earlier search
        succeeded.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field
          label={`Web searches / turn (${WEB_SEARCH_CAP_MIN}\u2013${WEB_SEARCH_CAP_MAX})`}
          value={value}
          onChange={(v) => {
            setValue(v);
            setError(null);
            setSavedAt(null);
          }}
          placeholder="5"
          type="number"
          step={1}
          min={WEB_SEARCH_CAP_MIN}
          disabled={busy}
        />
      </div>
    </SettingsCard>
  );
}

// --------------------------------------------------------------------
// Quotas card — org-wide defaults applied to users without an override
// --------------------------------------------------------------------
const BYTES_PER_GB = 1024 * 1024 * 1024;

/**
 * Render a byte count as a GB string. Whole numbers render without
 * a decimal (e.g. "10"); sub-GB values show up to two decimals so
 * stored 500 MB reads as "0.49" rather than "0.48828125".
 */
function bytesToGbString(bytes: number): string {
  const gb = bytes / BYTES_PER_GB;
  if (gb === 0) return "0";
  const rounded = Math.round(gb * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/\.?0+$/, "");
}

interface QuotasForm {
  default_storage_cap_gb: string;
  max_upload_gb: string;
  default_daily_token_budget: string;
  default_monthly_token_budget: string;
}

function quotasToForm(s: AppSettings): QuotasForm {
  return {
    default_storage_cap_gb:
      s.default_storage_cap_bytes == null
        ? ""
        : bytesToGbString(s.default_storage_cap_bytes),
    max_upload_gb: s.max_upload_bytes_large == null ? "" : bytesToGbString(s.max_upload_bytes_large),
    default_daily_token_budget:
      s.default_daily_token_budget == null
        ? ""
        : String(s.default_daily_token_budget),
    default_monthly_token_budget:
      s.default_monthly_token_budget == null
        ? ""
        : String(s.default_monthly_token_budget),
  };
}

function QuotasCard({ settings, onSubmit, busy }: CardSubmit) {
  const initial = useMemo(() => quotasToForm(settings), [settings]);
  const [form, setForm] = useState<QuotasForm>(initial);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  useEffect(() => {
    setForm(initial);
  }, [initial]);

  const dirty =
    form.default_storage_cap_gb !== initial.default_storage_cap_gb ||
    form.max_upload_gb !== initial.max_upload_gb ||
    form.default_daily_token_budget !== initial.default_daily_token_budget ||
    form.default_monthly_token_budget !== initial.default_monthly_token_budget;

  const setField = <K extends keyof QuotasForm>(key: K, value: QuotasForm[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setError(null);
    setSavedAt(null);
  };

  // Convert "" → null (revert to "uncapped"), otherwise parse a
  // non-negative integer. Reject typos rather than silently sending 0.
  const parseQuota = (raw: string): number | null | "invalid" => {
    if (raw.trim() === "") return null;
    const n = Math.floor(Number(raw));
    if (!Number.isFinite(n) || n < 0) return "invalid";
    return n;
  };

  // Storage is entered in GB with decimals allowed (e.g. "0.5"), so
  // it needs a separate parser from the integer-only token quotas.
  const parseGbToBytes = (raw: string): number | null | "invalid" => {
    if (raw.trim() === "") return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return "invalid";
    return Math.round(n * BYTES_PER_GB);
  };

  const handleSave = async () => {
    setError(null);
    const patch: AppSettingsPatch = {};

    if (form.default_storage_cap_gb !== initial.default_storage_cap_gb) {
      const bytes = parseGbToBytes(form.default_storage_cap_gb);
      if (bytes === "invalid") {
        setError("Storage default must be a non-negative number of GB.");
        return;
      }
      patch.default_storage_cap_bytes = bytes;
    }
    if (form.max_upload_gb !== initial.max_upload_gb) {
      const bytes = parseGbToBytes(form.max_upload_gb);
      if (bytes === "invalid" || bytes === 0) {
        setError("The largest upload must be a positive number of GB.");
        return;
      }
      patch.max_upload_bytes_large = bytes;
    }
    if (
      form.default_daily_token_budget !== initial.default_daily_token_budget
    ) {
      const v = parseQuota(form.default_daily_token_budget);
      if (v === "invalid") {
        setError("Daily token default must be a non-negative integer.");
        return;
      }
      patch.default_daily_token_budget = v;
    }
    if (
      form.default_monthly_token_budget !== initial.default_monthly_token_budget
    ) {
      const v = parseQuota(form.default_monthly_token_budget);
      if (v === "invalid") {
        setError("Monthly token default must be a non-negative integer.");
        return;
      }
      patch.default_monthly_token_budget = v;
    }

    try {
      await onSubmit(patch);
      setSavedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    if (!savedAt) return;
    const t = window.setTimeout(() => setSavedAt(null), 3000);
    return () => window.clearTimeout(t);
  }, [savedAt]);

  return (
    <SettingsCard
      title="Default quotas"
      icon={<Gauge className="h-4 w-4" />}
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
                setForm(initial);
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
      <p className="mb-4 text-xs text-[var(--text-muted)]">
        Applied to every user whose own override is unset. Leave a field
        blank to keep that quota uncapped (the largest single upload — a
        long video, say — defaults to 10 GB). Token budgets count prompt +
        completion tokens combined; storage applies to each user's
        private file pool only (admin-uploaded shared files are
        untracked).
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field
          label="Storage / user (GB)"
          value={form.default_storage_cap_gb}
          onChange={(v) => setField("default_storage_cap_gb", v)}
          placeholder="unlimited"
          type="number"
          step={0.1}
          min={0}
          disabled={busy}
        />
        <Field
          label="Largest upload (GB)"
          value={form.max_upload_gb}
          onChange={(v) => setField("max_upload_gb", v)}
          placeholder="10"
          type="number"
          step={0.5}
          min={0}
          disabled={busy}
        />
        <Field
          label="Daily tokens / user"
          value={form.default_daily_token_budget}
          onChange={(v) => setField("default_daily_token_budget", v)}
          placeholder="unlimited"
          type="number"
          disabled={busy}
        />
        <Field
          label="Monthly tokens / user"
          value={form.default_monthly_token_budget}
          onChange={(v) => setField("default_monthly_token_budget", v)}
          placeholder="unlimited"
          type="number"
          disabled={busy}
        />
      </div>
    </SettingsCard>
  );
}

// --------------------------------------------------------------------
// Authentication card — MFA master switch
// --------------------------------------------------------------------
interface CardSubmit {
  settings: AppSettings;
  onSubmit: (patch: AppSettingsPatch) => Promise<unknown>;
  busy: boolean;
}

function AuthCard({ settings, onSubmit, busy }: CardSubmit) {
  const [mfaRequired, setMfaRequired] = useState(settings.mfa_required);
  const [error, setError] = useState<string | null>(null);
  const [confirmFlip, setConfirmFlip] = useState(false);

  // Sync local state when the server value changes (e.g. another tab).
  useEffect(() => {
    setMfaRequired(settings.mfa_required);
  }, [settings.mfa_required]);

  const dirty = mfaRequired !== settings.mfa_required;
  const enabling = mfaRequired && !settings.mfa_required;

  const handleSave = async () => {
    setError(null);
    // Enabling MFA is a high-impact change (everyone gets force-enrolled
    // on next login). Make the admin acknowledge it explicitly before
    // we PATCH.
    if (enabling && !confirmFlip) {
      setConfirmFlip(true);
      return;
    }
    try {
      await onSubmit({ mfa_required: mfaRequired });
      setConfirmFlip(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <SettingsCard
      title="Authentication"
      icon={<ShieldCheck className="h-4 w-4" />}
      footer={
        <>
          {error && (
            <span className="mr-auto text-xs text-red-600 dark:text-red-400">
              {error}
            </span>
          )}
          {dirty && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setMfaRequired(settings.mfa_required);
                setConfirmFlip(false);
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
            {enabling && confirmFlip ? "Yes, require MFA" : "Save"}
          </Button>
        </>
      }
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <label
            htmlFor="mfa-required-toggle"
            className="text-sm font-medium text-[var(--text)]"
          >
            Require multi-factor authentication
          </label>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            When enabled, everyone without MFA is signed out and goes through
            set-up the next time they sign in — single sign-on included.
            Users can choose between an authenticator app (TOTP) or one-time
            emailed codes.
          </p>
        </div>
        <Toggle
          id="mfa-required-toggle"
          checked={mfaRequired}
          onChange={(v) => {
            setMfaRequired(v);
            // Reset the confirm-step if they toggle off again.
            if (!v) setConfirmFlip(false);
          }}
          disabled={busy}
        />
      </div>

      {enabling && confirmFlip && (
        <div
          role="alert"
          className={cn(
            "mt-4 flex items-start gap-2.5 rounded-card border px-3 py-2.5 text-xs",
            "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
          )}
        >
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Everyone without MFA (except you) will be signed out now and must
            set it up when they sign back in. Click <span className="font-semibold">Yes, require MFA</span> again to confirm.
          </span>
        </div>
      )}
    </SettingsCard>
  );
}

// --------------------------------------------------------------------
// SMTP card
// --------------------------------------------------------------------
interface SmtpForm {
  smtp_host: string;
  smtp_port: string;
  smtp_username: string;
  smtp_password: string;
  smtp_use_tls: boolean;
  smtp_from_address: string;
  smtp_from_name: string;
}

function settingsToForm(s: AppSettings): SmtpForm {
  return {
    smtp_host: s.smtp_host ?? "",
    smtp_port: s.smtp_port == null ? "" : String(s.smtp_port),
    smtp_username: s.smtp_username ?? "",
    // Password is never returned by the API. The placeholder uses
    // smtp_password_set to tell the user there's already one stored.
    smtp_password: "",
    smtp_use_tls: s.smtp_use_tls,
    smtp_from_address: s.smtp_from_address ?? "",
    smtp_from_name: s.smtp_from_name ?? "",
  };
}

function SmtpCard({ settings, onSubmit, busy }: CardSubmit) {
  const initial = useMemo(() => settingsToForm(settings), [settings]);
  const [form, setForm] = useState<SmtpForm>(initial);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [clearPassword, setClearPassword] = useState(false);
  // ISPDB autoconfig ("type your email, servers fill in") — same as the
  // onboarding wizard, so an admin who skipped SMTP at setup gets the magic
  // here too.
  const [detecting, setDetecting] = useState(false);
  const [providerNote, setProviderNote] = useState<string | null>(null);
  const [autofillEmail, setAutofillEmail] = useState("");
  const [autofillMsg, setAutofillMsg] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<
    { ok: boolean; msg: string } | null
  >(null);

  // Resync if the source-of-truth changes (after a successful save or
  // a refetch). Don't blow away an in-progress edit by a stale fetch.
  useEffect(() => {
    setForm(initial);
    setClearPassword(false);
  }, [initial]);

  const isGmail = /@(gmail|googlemail)\.com$/i.test(
    (form.smtp_from_address || form.smtp_username).trim()
  );

  // Look the address up in Mozilla's ISPDB and fill in the server fields.
  //   * ``force`` (the explicit Fetch button) overwrites Host/Port/TLS — the
  //     admin asked us to set them — and fills Username/From-address if blank.
  //   * otherwise (field blur) it's non-destructive: only populates blanks so
  //     it never clobbers something already typed.
  // Returns whether a match was found so the button can surface "not found".
  const detect = async (addr: string, force = false): Promise<boolean> => {
    const email = addr.trim();
    if (!email.includes("@")) return false;
    setDetecting(true);
    setProviderNote(null);
    try {
      const cfg = await adminApi.emailAutoconfig(email);
      if (!cfg.found) return false;
      setForm((prev) => ({
        ...prev,
        smtp_host: force ? cfg.host || prev.smtp_host : prev.smtp_host || cfg.host || "",
        smtp_port: force
          ? cfg.port != null
            ? String(cfg.port)
            : prev.smtp_port
          : prev.smtp_port || (cfg.port != null ? String(cfg.port) : ""),
        smtp_username: prev.smtp_username || cfg.username || email,
        smtp_from_address: prev.smtp_from_address || email,
        smtp_use_tls:
          typeof cfg.use_tls === "boolean" ? cfg.use_tls : prev.smtp_use_tls,
      }));
      if (cfg.note) setProviderNote(cfg.note);
      setSavedAt(null);
      return true;
    } catch {
      // Best-effort — leave the fields for manual entry.
      return false;
    } finally {
      setDetecting(false);
    }
  };

  const sendTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      await adminApi.sendTestEmail();
      setTestResult({
        ok: true,
        msg: "Test email sent — check your inbox.",
      });
    } catch (err) {
      setTestResult({
        ok: false,
        msg: apiErrorMessage(err, "Couldn't send the test email."),
      });
    } finally {
      setTesting(false);
    }
  };

  const dirty = useMemo(() => {
    if (clearPassword) return true;
    if (form.smtp_password.length > 0) return true;
    return (
      form.smtp_host !== initial.smtp_host ||
      form.smtp_port !== initial.smtp_port ||
      form.smtp_username !== initial.smtp_username ||
      form.smtp_use_tls !== initial.smtp_use_tls ||
      form.smtp_from_address !== initial.smtp_from_address ||
      form.smtp_from_name !== initial.smtp_from_name
    );
  }, [form, initial, clearPassword]);

  const setField = <K extends keyof SmtpForm>(key: K, value: SmtpForm[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setError(null);
    setSavedAt(null);
  };

  const handleSave = async () => {
    setError(null);

    // Build a minimal patch: only fields that actually changed. Avoids
    // noisy audit rows and accidental clobbering.
    const patch: AppSettingsPatch = {};
    if (form.smtp_host !== initial.smtp_host)
      patch.smtp_host = form.smtp_host || null;
    if (form.smtp_port !== initial.smtp_port) {
      patch.smtp_port = form.smtp_port === "" ? null : Number(form.smtp_port);
      if (patch.smtp_port !== null && Number.isNaN(patch.smtp_port)) {
        setError("Port must be a number between 1 and 65535.");
        return;
      }
    }
    if (form.smtp_username !== initial.smtp_username)
      patch.smtp_username = form.smtp_username || null;
    if (clearPassword) patch.smtp_password = "";
    else if (form.smtp_password.length > 0)
      patch.smtp_password = form.smtp_password;
    if (form.smtp_use_tls !== initial.smtp_use_tls)
      patch.smtp_use_tls = form.smtp_use_tls;
    if (form.smtp_from_address !== initial.smtp_from_address)
      patch.smtp_from_address = form.smtp_from_address || null;
    if (form.smtp_from_name !== initial.smtp_from_name)
      patch.smtp_from_name = form.smtp_from_name || null;

    try {
      await onSubmit(patch);
      setSavedAt(Date.now());
      setForm((prev) => ({ ...prev, smtp_password: "" }));
      setClearPassword(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  // Auto-dismiss the success indicator after a moment so it doesn't
  // sit there forever.
  useEffect(() => {
    if (!savedAt) return;
    const t = window.setTimeout(() => setSavedAt(null), 3000);
    return () => window.clearTimeout(t);
  }, [savedAt]);

  const passwordPlaceholder = settings.smtp_password_set
    ? "•••••••• (leave blank to keep current)"
    : "Not set";

  return (
    <SettingsCard
      title="SMTP server"
      icon={<Mail className="h-4 w-4" />}
      headerExtra={
        <ConfigBadge
          configured={settings.smtp_configured}
          passwordSet={settings.smtp_password_set}
        />
      }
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
          {settings.smtp_configured && (
            <Button
              variant="ghost"
              size="sm"
              onClick={sendTest}
              loading={testing}
              disabled={busy}
              title={
                dirty
                  ? "Tests the saved settings — save your changes first to test them"
                  : "Send a test email to your own address"
              }
            >
              Send test
            </Button>
          )}
          {dirty && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setForm(initial);
                setClearPassword(false);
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
        Powers sign-in codes, notifications, automations, and feedback. Enter
        your email below and hit <span className="font-medium">Fetch</span> to
        auto-fill the server settings (via Mozilla's provider database), or fill
        them in by hand. The password is encrypted at rest with the same key
        used for provider API keys, and is never returned by the API after it's
        saved.
      </p>

      {/* Auto-fill helper: type an address, click Fetch, and the ISPDB lookup
          populates Host / Port / TLS (+ Username / From address if blank). */}
      <div className="mb-3 flex items-end gap-2">
        <div className="flex-1">
          <Field
            label="Auto-fill from email address"
            value={autofillEmail}
            onChange={(v) => {
              setAutofillEmail(v);
              setAutofillMsg(null);
            }}
            placeholder="you@example.com"
            type="email"
            disabled={busy || detecting}
          />
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={async () => {
            // Prefer the dedicated box; fall back to whatever email-looking
            // value is already in the fields so it works wherever they typed.
            const candidate = [
              autofillEmail,
              form.smtp_from_address,
              form.smtp_username,
              form.smtp_host,
            ].find((v) => v.includes("@"));
            if (!candidate) {
              setAutofillMsg("Enter your email address first.");
              return;
            }
            const ok = await detect(candidate, true);
            setAutofillMsg(
              ok
                ? null
                : "No settings found for that provider — enter them manually below."
            );
          }}
          loading={detecting}
          disabled={busy}
        >
          Fetch
        </Button>
      </div>
      {autofillMsg && (
        <p className="mb-3 text-[11px] text-[var(--text-muted)]">{autofillMsg}</p>
      )}
      {isGmail && (
        <p className="mb-3 text-[11px] text-[var(--text-muted)]">
          Using Gmail? You'll need an{" "}
          <a
            href="https://myaccount.google.com/apppasswords"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--accent-text)] underline"
          >
            App Password
          </a>{" "}
          (turn on 2-Step Verification first) — your normal password won't work.
        </p>
      )}
      {providerNote && (
        <div className="mb-3 rounded-card border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
          {providerNote}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field
          label="Host"
          value={form.smtp_host}
          onChange={(v) => setField("smtp_host", v)}
          placeholder="smtp.example.com"
          disabled={busy}
        />
        <Field
          label="Port"
          value={form.smtp_port}
          onChange={(v) => setField("smtp_port", v)}
          placeholder="587"
          type="number"
          disabled={busy}
        />
        <Field
          label="Username"
          value={form.smtp_username}
          onChange={(v) => setField("smtp_username", v)}
          onBlur={() => void detect(form.smtp_username)}
          placeholder="noreply@example.com"
          autoComplete="off"
          disabled={busy}
        />
        <PasswordField
          value={form.smtp_password}
          onChange={(v) => {
            setField("smtp_password", v);
            if (v.length > 0) setClearPassword(false);
          }}
          placeholder={passwordPlaceholder}
          disabled={busy || clearPassword}
          afterInput={
            settings.smtp_password_set && (
              <button
                type="button"
                onClick={() => {
                  setClearPassword((v) => !v);
                  if (!clearPassword) setField("smtp_password", "");
                }}
                className={cn(
                  "text-[11px] font-medium underline-offset-2",
                  clearPassword
                    ? "text-amber-600 dark:text-amber-400"
                    : "text-[var(--text-muted)] hover:underline"
                )}
                disabled={busy}
              >
                {clearPassword ? "Will clear on save" : "Clear stored password"}
              </button>
            )
          }
        />
        <Field
          label="From address"
          value={form.smtp_from_address}
          onChange={(v) => setField("smtp_from_address", v)}
          onBlur={() => void detect(form.smtp_from_address)}
          placeholder="noreply@example.com"
          type="email"
          disabled={busy}
        />
        <Field
          label="From name"
          value={form.smtp_from_name}
          onChange={(v) => setField("smtp_from_name", v)}
          placeholder="Promptly"
          disabled={busy}
        />
      </div>

      <div className="mt-4 flex items-center justify-between gap-4 rounded-input border border-[var(--border)] bg-black/[0.02] px-3 py-2 dark:bg-white/[0.03]">
        <div className="min-w-0">
          <div className="text-sm font-medium text-[var(--text)]">
            Use STARTTLS / TLS
          </div>
          <p className="text-xs text-[var(--text-muted)]">
            Recommended on. Most providers require it on port 587 or 465.
          </p>
        </div>
        <Toggle
          checked={form.smtp_use_tls}
          onChange={(v) => setField("smtp_use_tls", v)}
          disabled={busy}
        />
      </div>

      {testResult && (
        <div
          role="status"
          className={cn(
            "mt-3 rounded-card border px-3 py-2 text-xs",
            testResult.ok
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
              : "border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400"
          )}
        >
          {testResult.msg}
        </div>
      )}
    </SettingsCard>
  );
}

// --------------------------------------------------------------------
// Tiny presentational helpers — local to this file (the shared
// ``SettingsCard`` is imported from ``./SettingsCard``).
// --------------------------------------------------------------------
// --------------------------------------------------------------------
interface MapDataStatus {
  ready: boolean;
  building: boolean;
  step: string | null;
  failed: boolean;
  built_at: string | null;
  addresses: "ok" | "missing" | "unknown";
  overdue_days: number;
  // Offline packs for phones (maps-offline): their state, disk use, and how
  // many areas people saved (counts only).
  offline?: {
    state: "off" | "building" | "waiting" | "failed" | "ready";
    squares: number;
    bytes: number;
    build?: string | null;
    built_at?: string | null;
    areas?: number;
    people?: number;
  };
}

/** The map data's state, for the warning and the offline maps card. */
function useMapDataStatus() {
  return useQuery({
    queryKey: ["maps-data-status"],
    queryFn: async () => (await apiClient.get<MapDataStatus>("/maps/data-status")).data,
    staleTime: 60_000,
    retry: false,
  });
}

/** Warns when the map data is missing something. Quiet when maps aren't set up at all. */
function MapDataWarning() {
  const { data: status } = useMapDataStatus();
  if (!status) return null;
  const problems: { title: string; detail: string }[] = [];
  if (status.addresses === "missing") {
    problems.push({
      title: "P Maps search has no house numbers",
      detail: "The street address download failed during the last map build, so searching for an address like \"64 Example Street\" won't find it. Streets and places still work. It's tried again at the next monthly map refresh; the Promptly-Maps log has the details.",
    });
  }
  if (status.failed) {
    problems.push({
      title: "The last P Maps data update failed",
      detail: `It stopped at the ${status.step ?? "unknown"} step. ${status.ready ? "The current map stays in use." : "Maps won't work until it finishes."} It's tried again automatically; the Promptly-Maps log has the details.`,
    });
  }
  if (status.offline?.state === "failed") {
    problems.push({
      title: "P Maps offline areas weren't made",
      detail: "Making the offline map packs for phones failed during the last map build, so phones can't download new offline areas. Maps still work, and phones keep the areas they have. It's tried again at the next monthly map refresh; the Promptly-Maps log has the details.",
    });
  }
  if (status.overdue_days > 0) {
    problems.push({
      title: "P Maps data hasn't refreshed",
      detail: `It's ${status.overdue_days} days past its monthly update, so new roads, places and addresses aren't showing. Maps still work. Check that the Promptly-Maps container is running and look at its log.`,
    });
  }
  if (problems.length === 0) return null;
  return (
    <div role="alert" className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
      {problems.map((p) => (
        <div key={p.title} className="flex gap-2 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div>
            <p className="font-medium text-[var(--text)]">{p.title}</p>
            <p className="text-xs text-[var(--text-muted)]">{p.detail}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

function bytesText(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
}

/** P Maps offline areas (maps-offline): whether this server makes the packs
 *  phones download, and the disk they use. Only when maps are set up. */
function MapsOfflineCard() {
  const { data: status } = useMapDataStatus();
  const offline = status?.offline;
  if (!status || !offline || (!status.ready && !status.building)) return null;
  const date = offline.built_at ? new Date(offline.built_at).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }) : null;
  const state = {
    ready: { label: "Ready", tone: "text-emerald-700 dark:text-emerald-400", text: `${offline.squares.toLocaleString()} squares${date ? `, made ${date}` : ""}. Phones download only the squares their areas need.` },
    off: { label: "Off", tone: "text-[var(--text-muted)]", text: "Turned off with MAPS_OFFLINE=0 in the maps container's environment. Phones keep the areas they have, but can't download new ones." },
    building: { label: "Being made", tone: "text-[var(--text-muted)]", text: "They're made with this map update, and phones can download them when it finishes." },
    waiting: { label: "Not made yet", tone: "text-[var(--text-muted)]", text: "This map was built before offline maps were on. The next monthly map update makes them." },
    failed: { label: "Failed", tone: "text-red-600 dark:text-red-400", text: "The last map update couldn't make them. Phones keep the areas they have. It's tried again at the next update; the Promptly-Maps log has the details." },
  }[offline.state];
  return (
    <SettingsCard title="Offline maps for phones (P Maps)" icon={<CloudDownload className="h-4 w-4" />}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm" data-testid="maps-offline-status">
        <dt className="text-[var(--text-muted)]">State</dt>
        <dd>
          <span className={`font-medium ${state.tone}`}>{state.label}</span>
          <span className="block text-xs text-[var(--text-muted)]">{state.text}</span>
        </dd>
        <dt className="text-[var(--text-muted)]">Disk</dt>
        <dd>{offline.state === "ready" ? `${bytesText(offline.bytes)} for all your maps` : "None in use"}</dd>
        <dt className="text-[var(--text-muted)]">Areas</dt>
        <dd>
          {offline.areas
            ? `${offline.areas.toLocaleString()} saved by ${(offline.people ?? 0).toLocaleString()} ${offline.people === 1 ? "person" : "people"}`
            : "No one has saved an offline area yet"}
        </dd>
      </dl>
      <p className="mt-3 text-xs text-[var(--text-muted)]">
        People save areas in P Maps, and the Promptly app on their Android phones downloads them for when there&apos;s no signal.
        The packs are rebuilt with each monthly map update (about 5 GB, and about 10 GB while a new update replaces the old).
        They&apos;re map data like the basemap, so they don&apos;t count towards anyone&apos;s storage.
      </p>
    </SettingsCard>
  );
}

function MapsTrafficCard({ settings, onSubmit, busy }: CardSubmit) {
  const [key, setKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; message: string; used_today?: number; daily_limit?: number } | null>(null);
  const [testing, setTesting] = useState(false);
  const stored = !!settings.maps_traffic_key_set;
  const dirty = clearKey || key.trim().length > 0;

  const save = async () => {
    setError(null);
    setResult(null);
    try {
      await onSubmit({ maps_traffic_key: clearKey ? "" : key.trim() });
      setKey("");
      setClearKey(false);
    } catch (err) {
      setError(apiErrorMessage(err, "Couldn't save the key."));
    }
  };

  const test = async () => {
    setTesting(true);
    setError(null);
    try {
      setResult((await apiClient.post<{ ok: boolean; message: string; used_today?: number; daily_limit?: number }>("/maps/traffic/test")).data);
    } catch (err) {
      setError(apiErrorMessage(err, "Couldn't test the key."));
    } finally {
      setTesting(false);
    }
  };

  return (
    <SettingsCard
      title="Live traffic (P Maps)"
      icon={<TrafficCone className="h-4 w-4" />}
      footer={
        <>
          {error && <span className="mr-auto text-xs text-red-600 dark:text-red-400">{error}</span>}
          {!error && result && (
            <span className={`mr-auto text-xs ${result.ok ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>
              {result.message}
              {result.used_today !== undefined && result.daily_limit ? ` ${result.used_today.toLocaleString()} of ${result.daily_limit.toLocaleString()} requests used today.` : ""}
            </span>
          )}
          {!error && !result && stored && (
            <span className="mr-auto inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" /> Configured
            </span>
          )}
          <button type="button" onClick={() => void test()} disabled={busy || testing || dirty} className="rounded-md border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text)] hover:bg-[var(--hover)] disabled:opacity-50">
            {testing ? "Testing…" : "Test key"}
          </button>
          <button type="button" onClick={() => void save()} disabled={busy || !dirty} className="rounded-md bg-[var(--accent-strong)] px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50">
            Save
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-xs text-[var(--text-muted)]">
          Adds &quot;traffic adds 6 min&quot;, traffic-aware arrival times, warnings about crashes and closures, and routing around closed roads to P Maps, anywhere TomTom covers. This server asks TomTom by map area, so TomTom sees this server and the areas, not who is driving or where to. The one exception is a place&apos;s More details button, which names that place. Without a key, P Maps works without any of this.
        </p>
        <p className="text-xs text-[var(--text-muted)]">
          Closed roads are checked when a trip starts, every 10 minutes along the way, and after a wrong turn at most once every 5 minutes, so a day of driving stays inside the daily allowance. Once it&apos;s used up, directions carry on without closure warnings until tomorrow.
        </p>
        <p className="text-xs text-[var(--text-muted)]">
          TomTom&apos;s free tier is licensed for evaluation only, and its terms need written permission for turn-by-turn and in-car use. Get that from TomTom before relying on this day to day.
        </p>
        <div>
          <Field
            label="TomTom API key"
            type="password"
            value={key}
            onChange={(v) => {
              setKey(v);
              if (v) setClearKey(false);
            }}
            placeholder={stored ? "•••••••• (stored — leave blank to keep)" : "Paste the key from your TomTom account"}
            autoComplete="new-password"
            disabled={busy || clearKey}
          />
          {stored && (
            <label className="mt-1.5 flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
              <input
                type="checkbox"
                checked={clearKey}
                onChange={(e) => {
                  setClearKey(e.target.checked);
                  if (e.target.checked) setKey("");
                }}
                className="h-3.5 w-3.5 accent-[var(--accent)]"
                disabled={busy}
              />
              Remove the stored key
            </label>
          )}
        </div>
      </div>
    </SettingsCard>
  );
}

// SSO (OIDC) card — optional single sign-on for invited accounts.
// --------------------------------------------------------------------

function OidcCard({ settings, onSubmit, busy }: CardSubmit) {
  const [enabled, setEnabled] = useState(settings.oidc_enabled);
  const [issuer, setIssuer] = useState(settings.oidc_issuer ?? "");
  const [clientId, setClientId] = useState(settings.oidc_client_id ?? "");
  const [secret, setSecret] = useState("");
  const [clearSecret, setClearSecret] = useState(false);
  const [label, setLabel] = useState(settings.oidc_button_label ?? "");
  const [scopes, setScopes] = useState(settings.oidc_scopes ?? "");
  const [trustEmail, setTrustEmail] = useState(settings.oidc_trust_unverified_email);
  const [satisfiesMfa, setSatisfiesMfa] = useState(settings.oidc_satisfies_mfa);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setEnabled(settings.oidc_enabled);
    setIssuer(settings.oidc_issuer ?? "");
    setClientId(settings.oidc_client_id ?? "");
    setLabel(settings.oidc_button_label ?? "");
    setScopes(settings.oidc_scopes ?? "");
    setTrustEmail(settings.oidc_trust_unverified_email);
    setSatisfiesMfa(settings.oidc_satisfies_mfa);
    setSecret("");
    setClearSecret(false);
  }, [
    settings.oidc_enabled,
    settings.oidc_issuer,
    settings.oidc_client_id,
    settings.oidc_button_label,
    settings.oidc_scopes,
    settings.oidc_trust_unverified_email,
    settings.oidc_satisfies_mfa,
  ]);

  // The exact callback URL the operator must register at their IdP — shown so
  // they can copy it verbatim (built from the browser's current origin).
  const redirectUri = `${window.location.origin}/api/auth/oidc/callback`;

  const patch: AppSettingsPatch = {};
  if (enabled !== settings.oidc_enabled) patch.oidc_enabled = enabled;
  if (issuer.trim() !== (settings.oidc_issuer ?? ""))
    patch.oidc_issuer = issuer.trim() || null;
  if (clientId.trim() !== (settings.oidc_client_id ?? ""))
    patch.oidc_client_id = clientId.trim() || null;
  if (label.trim() !== (settings.oidc_button_label ?? ""))
    patch.oidc_button_label = label.trim() || null;
  if (scopes.trim() !== (settings.oidc_scopes ?? ""))
    patch.oidc_scopes = scopes.trim() || null;
  if (trustEmail !== settings.oidc_trust_unverified_email)
    patch.oidc_trust_unverified_email = trustEmail;
  if (satisfiesMfa !== settings.oidc_satisfies_mfa) patch.oidc_satisfies_mfa = satisfiesMfa;
  if (clearSecret) patch.oidc_client_secret = "";
  else if (secret) patch.oidc_client_secret = secret;
  const dirty = Object.keys(patch).length > 0;

  const handleSave = async () => {
    setError(null);
    try {
      await onSubmit(patch);
      setSecret("");
      setClearSecret(false);
    } catch (err) {
      setError(apiErrorMessage(err, "Couldn't save SSO settings."));
    }
  };

  return (
    <SettingsCard
      title="Single sign-on (OIDC)"
      icon={<KeyRound className="h-4 w-4" />}
      footer={
        <>
          {error && (
            <span className="mr-auto text-xs text-red-600 dark:text-red-400">
              {error}
            </span>
          )}
          {settings.oidc_configured && !error && (
            <span className="mr-auto inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" /> Configured
            </span>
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
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <span className="text-sm font-medium text-[var(--text)]">
            Enable single sign-on
          </span>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Optional. When on, invited users can sign in with your identity
            provider. SSO only logs in accounts an admin has already created
            (matched by verified email) — it never creates new accounts, so it
            can't widen access beyond your user list. After the first SSO
            sign-in an account is tied to that provider identity, not just the
            email. Local password login keeps working.
          </p>
        </div>
        <Toggle
          id="oidc-enabled-toggle"
          checked={enabled}
          onChange={setEnabled}
          disabled={busy}
        />
      </div>

      <div className="mt-4 space-y-3">
        <Field
          label="Discovery / issuer URL"
          value={issuer}
          onChange={setIssuer}
          placeholder="https://accounts.google.com"
          disabled={busy}
        />
        <Field
          label="Client ID"
          value={clientId}
          onChange={setClientId}
          placeholder="…apps.googleusercontent.com"
          disabled={busy}
        />
        <div>
          <Field
            label="Client secret"
            type="password"
            value={secret}
            onChange={(v) => {
              setSecret(v);
              if (v) setClearSecret(false);
            }}
            placeholder={
              settings.oidc_client_secret_set
                ? "•••••••• (stored — leave blank to keep)"
                : "Paste the client secret"
            }
            autoComplete="new-password"
            disabled={busy || clearSecret}
          />
          {settings.oidc_client_secret_set && (
            <label className="mt-1.5 flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
              <input
                type="checkbox"
                checked={clearSecret}
                onChange={(e) => {
                  setClearSecret(e.target.checked);
                  if (e.target.checked) setSecret("");
                }}
                className="h-3.5 w-3.5 accent-[var(--accent)]"
                disabled={busy}
              />
              Clear the stored client secret
            </label>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="Button label"
            value={label}
            onChange={setLabel}
            placeholder="Sign in with Google"
            disabled={busy}
          />
          <Field
            label="Scopes"
            value={scopes}
            onChange={setScopes}
            placeholder="openid email profile"
            disabled={busy}
          />
        </div>
        <SsoSwitch
          label="Accept emails the provider hasn't verified"
          hint="Only for providers that never say whether an email is verified (Azure AD). Otherwise anyone who can set that address at the provider could sign in as the account."
          checked={trustEmail}
          onChange={setTrustEmail}
          disabled={busy}
        />
        <SsoSwitch
          label="Let SSO sign-in replace two-step verification"
          hint="Off: people who use two-step verification are asked for it after SSO too, and “Require two-step verification” applies to SSO sign-ins. Turn on only if your provider already enforces MFA."
          checked={satisfiesMfa}
          onChange={setSatisfiesMfa}
          disabled={busy}
        />
      </div>

      <div className="mt-4 rounded-card border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-xs text-[var(--text-muted)]">
        <span className="font-medium text-[var(--text)]">
          Redirect URI to register at your provider:
        </span>
        <code className="mt-1 block break-all font-mono text-[11px] text-[var(--text)]">
          {redirectUri}
        </code>
      </div>
    </SettingsCard>
  );
}

function SsoSwitch({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        className="mt-0.5 h-3.5 w-3.5 accent-[var(--accent)]"
      />
      <span>
        <span className="text-sm text-[var(--text)]">{label}</span>
        <span className="mt-0.5 block text-xs text-[var(--text-muted)]">{hint}</span>
      </span>
    </label>
  );
}

function Field({
  label,
  value,
  onChange,
  onBlur,
  placeholder,
  type = "text",
  disabled,
  autoComplete,
  step,
  min,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  type?: string;
  disabled?: boolean;
  autoComplete?: string;
  step?: number | string;
  min?: number | string;
}) {
  return (
    <label className="block text-xs">
      <span className="mb-1 block font-medium text-[var(--text-muted)]">
        {label}
      </span>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        placeholder={placeholder}
        disabled={disabled}
        autoComplete={autoComplete}
        step={step}
        min={min}
        className={cn(
          "w-full rounded-input border bg-[var(--bg)] px-3 py-1.5 text-sm",
          "border-[var(--border)] text-[var(--text)] placeholder:text-[var(--text-muted)]",
          "focus:border-[var(--highlight)] focus:outline-none",
          "disabled:cursor-not-allowed disabled:opacity-60"
        )}
      />
    </label>
  );
}

function PasswordField({
  value,
  onChange,
  placeholder,
  disabled,
  afterInput,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  disabled?: boolean;
  afterInput?: React.ReactNode;
}) {
  return (
    <label className="block text-xs">
      <span className="mb-1 flex items-center justify-between">
        <span className="font-medium text-[var(--text-muted)]">Password</span>
        {afterInput}
      </span>
      <input
        type="password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        autoComplete="new-password"
        className={cn(
          "w-full rounded-input border bg-[var(--bg)] px-3 py-1.5 text-sm",
          "border-[var(--border)] text-[var(--text)] placeholder:text-[var(--text-muted)]",
          "focus:border-[var(--highlight)] focus:outline-none",
          "disabled:cursor-not-allowed disabled:opacity-60"
        )}
      />
    </label>
  );
}

function Toggle({
  id,
  checked,
  onChange,
  disabled,
}: {
  id?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      disabled={disabled}
      className={cn(
        "relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition",
        checked ? "bg-[var(--accent-strong)]" : "bg-black/15 dark:bg-white/15",
        "disabled:cursor-not-allowed disabled:opacity-60",
        "focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)]"
      )}
    >
      <span
        aria-hidden
        className={cn(
          "inline-block h-5 w-5 transform rounded-full bg-white shadow transition",
          checked ? "translate-x-5" : "translate-x-0.5"
        )}
      />
    </button>
  );
}

function ConfigBadge({
  configured,
  passwordSet,
}: {
  configured: boolean;
  passwordSet: boolean;
}) {
  if (configured && passwordSet) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
        <CheckCircle2 className="h-3 w-3" />
        Configured
      </span>
    );
  }
  if (configured && !passwordSet) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-400">
        <ShieldAlert className="h-3 w-3" />
        Missing password
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-black/[0.05] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-muted)] dark:bg-white/[0.06]">
      Not configured
    </span>
  );
}
