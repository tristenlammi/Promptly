import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { usePasswordPolicy } from "@/hooks/usePasswordPolicy";
import {
  Loader2,
  Search,
  ShieldCheck,
  Sparkles,
  User as UserIcon,
  Users2,
} from "lucide-react";
import { Button } from "@/components/shared/Button";
import { Modal } from "@/components/shared/Modal";
import { cn } from "@/utils/cn";
import { apiErrorMessage } from "@/utils/apiError";
import { useAppSettings } from "@/hooks/useAdminUsers";
import { PasswordChecklist, passwordMeetsRules } from "@/components/account/PasswordChecklist";

import { NewMemberCard, type NewMember } from "./NewMemberCard";
import type { AdminModelOption, AdminUser, UserRole } from "@/api/types";
import type { UserGroup } from "@/api/groups";

export interface UserFormValues {
  email: string;
  username: string;
  password: string;
  role: UserRole;
  /** `null` = full access to the admin-curated pool. */
  allowed_models: string[] | null;
  /** Whether the user can use the `generate_image` chat tool. */
  can_generate_images: boolean;
  /** Study: who lessons are pitched at, fixed here. Null = they choose. Edit only. */
  study_level_lock?: "child" | "teen" | "adult" | null;
  can_reach_private_network: boolean;
  /** Whether the user may use Automations (off unless turned on). */
  can_use_automations: boolean;
  /** Locked to the one model in ``allowed_models`` (no picker). */
  model_locked: boolean;
  /** Create only: ask them to choose their own password on first sign-in. */
  must_change_password?: boolean;
  /** Group memberships (role bundles — grant connectors + models). */
  group_ids: string[];
  /**
   * Per-user quota overrides.
   * - `undefined` → omit from the request (server leaves unchanged).
   * - `null`      → revert to org-wide default.
   * - number      → explicit per-user cap.
   *
   * The form converts the empty input to `null` so saving with an
   * empty quota field reverts the user to whatever the org default
   * says.
   */
  storage_cap_bytes?: number | null;
  daily_token_budget?: number | null;
  monthly_token_budget?: number | null;
  /** Monthly dollar limit in USD micros (null = the server default). */
  monthly_cost_budget_micros?: number | null;
}

interface UserFormModalProps {
  open: boolean;
  mode: "create" | "edit";
  /** When editing, the current row (used for prefill + title). */
  user?: AdminUser | null;
  /** Admin's curated org-wide pool of models. */
  pool: AdminModelOption[];
  poolLoading: boolean;
  /** All groups, so the admin can drop the user into role bundles. */
  groups?: UserGroup[];
  onClose: () => void;
  /**
   * Commits the form. Resolve on success; throw to surface an error inline.
   * For edits, password is only included when the caller entered one.
   * Create resolves with the new account, for the "Send them this" card.
   */
  onSubmit: (values: UserFormValues) => Promise<AdminUser | void>;
}

export function UserFormModal({
  open,
  mode,
  user,
  pool,
  poolLoading,
  groups = [],
  onClose,
  onSubmit,
}: UserFormModalProps) {
  const policy = usePasswordPolicy();
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<UserRole>("user");
  const [fullAccess, setFullAccess] = useState(true);
  const [canGenerateImages, setCanGenerateImages] = useState(true);
  const [studyLevel, setStudyLevel] = useState<"" | "child" | "teen" | "adult">("");
  const [canReachPrivate, setCanReachPrivate] = useState(false);
  const [canUseAutomations, setCanUseAutomations] = useState(false);
  const [locked, setLocked] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(true);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [groupIds, setGroupIds] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // After Create: the details to send them (password held only here).
  const [created, setCreated] = useState<NewMember | null>(null);
  const { data: appSettings } = useAppSettings();

  // Quota fields stored as the strings the user types so an empty
  // input is distinguishable from "0" (which is a valid cap meaning
  // "this user gets nothing"). The submit handler folds these back
  // into number | null when shipping to the server.
  //
  // Storage is captured in GB with up to two decimal places — the
  // canonical unit for personal cloud caps (10 GB / 50 GB / 1 TB
  // all read naturally) while still letting an admin type "0.5" for
  // a 512 MB allocation without breaking out of the field's units.
  const [storageCapGb, setStorageCapGb] = useState("");
  const [dailyTokens, setDailyTokens] = useState("");
  const [monthlyTokens, setMonthlyTokens] = useState("");
  // Typed in dollars; sent as USD micros.
  const [monthlyDollars, setMonthlyDollars] = useState("");

  // Re-initialize whenever the modal is opened.
  useEffect(() => {
    if (!open) {
      setCreated(null);
      return;
    }
    setError(null);
    setCreated(null);
    setBusy(false);
    setSearch("");
    if (mode === "edit" && user) {
      setEmail(user.email);
      setUsername(user.username);
      setPassword("");
      setRole(user.role);
      setFullAccess(user.allowed_models === null);
      setCanGenerateImages(user.can_generate_images ?? true);
      setStudyLevel(user.study_level_lock ?? "");
      setCanReachPrivate(user.can_reach_private_network ?? false);
      setCanUseAutomations(user.can_use_automations ?? false);
      setLocked(!!user.model_locked && user.allowed_models !== null);
      setPicked(new Set(user.allowed_models ?? []));
      setGroupIds(new Set(user.group_ids ?? []));
      setStorageCapGb(
        user.storage_cap_bytes === null
          ? ""
          : formatGb(user.storage_cap_bytes)
      );
      setDailyTokens(
        user.daily_token_budget === null
          ? ""
          : String(user.daily_token_budget)
      );
      setMonthlyTokens(
        user.monthly_token_budget === null
          ? ""
          : String(user.monthly_token_budget)
      );
      setMonthlyDollars(
        user.monthly_cost_budget_micros == null
          ? ""
          : String(user.monthly_cost_budget_micros / 1_000_000)
      );
    } else {
      setStudyLevel("");
      setEmail("");
      setUsername("");
      setPassword("");
      setRole("user");
      setFullAccess(true);
      setCanGenerateImages(true);
      setCanReachPrivate(false);
      setCanUseAutomations(false);
      setLocked(false);
      setPicked(new Set());
      setGroupIds(new Set());
      setStorageCapGb("");
      setDailyTokens("");
      setMonthlyTokens("");
      setMonthlyDollars("");
    }
  }, [open, mode, user]);

  // The built-in Promptly model: first in the list, and ticked to begin
  // with for a new person. It can be unticked like any other.
  const builtinId = useMemo(() => pool.find((m) => m.is_builtin)?.model_id ?? null, [pool]);
  const ordered = useMemo(() => [...pool].sort((a, b) => Number(!!b.is_builtin) - Number(!!a.is_builtin)), [pool]);
  const tickedBuiltin = useRef(false);
  useEffect(() => {
    if (!open) {
      tickedBuiltin.current = false;
      return;
    }
    if (mode !== "create" || !builtinId || tickedBuiltin.current) return;
    tickedBuiltin.current = true;
    setPicked((prev) => new Set([builtinId, ...prev]));
  }, [open, mode, builtinId]);

  const filteredPool = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return ordered;
    return ordered.filter(
      (m) =>
        m.model_id.toLowerCase().includes(q) ||
        m.display_name.toLowerCase().includes(q) ||
        m.provider_name.toLowerCase().includes(q)
    );
  }, [ordered, search]);

  const toggle = (id: string) => {
    // Locked = exactly one model, so a tick replaces the last one.
    if (locked) {
      setPicked(new Set([id]));
      return;
    }
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = () => setPicked(new Set(pool.map((m) => m.model_id)));
  const clearAll = () => setPicked(new Set());

  // Distinct models the selected groups contribute (union), for the hint.
  const groupModelCount = useMemo(() => {
    const ids = new Set<string>();
    for (const g of groups) {
      if (groupIds.has(g.id)) g.allowed_models.forEach((m) => ids.add(m));
    }
    return ids.size;
  }, [groups, groupIds]);

  // Someone who joined with an invite may not have one; it can stay that way.
  const emailOptional = mode === "edit" && !!user && !user.email;

  const canSubmit =
    (email.trim().length > 0 || emailOptional) &&
    username.trim().length >= 3 &&
    (mode === "edit"
      ? password.length === 0 || passwordMeetsRules(password, policy.min_length)
      : passwordMeetsRules(password, policy.min_length)) &&
    !(role === "user" && locked && picked.size !== 1);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit || busy) return;
    setError(null);
    setBusy(true);

    // Quota inputs: empty string = revert to org default (`null`),
    // otherwise convert to int. NaN guards against typos like "abc".
    const parseQuota = (raw: string): number | null => {
      const trimmed = raw.trim();
      if (trimmed === "") return null;
      const n = Math.floor(Number(trimmed));
      return Number.isFinite(n) && n >= 0 ? n : null;
    };
    const storageBytes = parseGbToBytes(storageCapGb);

    try {
      const result = await onSubmit({
        email: email.trim(),
        username: username.trim(),
        password,
        role,
        // Admins ignore the allowlist server-side, but we still send null
        // for UI clarity. Non-admin + full access → null; otherwise a list.
        allowed_models:
          role === "admin" || fullAccess ? null : Array.from(picked),
        can_generate_images: canGenerateImages,
        study_level_lock: studyLevel || null,
        can_reach_private_network: canReachPrivate,
        can_use_automations: canUseAutomations,
        model_locked: role === "user" && !fullAccess && locked,
        must_change_password: mode === "create" ? mustChangePassword : undefined,
        group_ids: Array.from(groupIds),
        storage_cap_bytes: storageBytes,
        daily_token_budget: parseQuota(dailyTokens),
        monthly_token_budget: parseQuota(monthlyTokens),
        monthly_cost_budget_micros: (() => {
          const t = monthlyDollars.trim();
          if (t === "") return null;
          const n = Number(t);
          return Number.isFinite(n) && n >= 0 ? Math.round(n * 1_000_000) : null;
        })(),
      });
      if (mode === "create" && result) {
        setCreated({
          id: result.id,
          username: result.username,
          email: result.email,
          password,
          temporary: result.must_change_password ?? mustChangePassword,
        });
        setPassword("");
      } else {
        onClose();
      }
    } catch (err) {
      setError(apiErrorMessage(err, "Request failed"));
    } finally {
      setBusy(false);
    }
  };

  const title = mode === "create" ? "Create user" : `Edit ${user?.username ?? "user"}`;
  const description =
    mode === "create"
      ? "Make an account for someone in your family. Next you'll get the details to send them."
      : "Update this user's details. Leave password blank to keep it unchanged.";

  if (created) {
    return (
      <Modal
        open={open}
        onClose={onClose}
        title="Send them this"
        description="How they get in. Copy it into a message, share it, or email it."
        widthClass="max-w-lg"
        dismissible={false}
        footer={
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        }
      >
        <NewMemberCard member={created} smtpConfigured={!!appSettings?.smtp_configured} />
      </Modal>
    );
  }

  return (
    <Modal
      open={open}
      onClose={() => (busy ? undefined : onClose())}
      title={title}
      description={description}
      widthClass="max-w-2xl"
      dismissible={false}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleSubmit}
            loading={busy}
            disabled={!canSubmit}
          >
            {mode === "create" ? "Create user" : "Save changes"}
          </Button>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-5">
        {/* Identity */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <LabeledInput
            label="Email"
            type="email"
            value={email}
            onChange={setEmail}
            required={!emailOptional}
            autoComplete="off"
          />
          <LabeledInput
            label="Username"
            value={username}
            onChange={setUsername}
            minLength={3}
            required
            autoComplete="off"
          />
        </div>
        <LabeledInput
          label={mode === "create" ? "Password" : "New password (optional)"}
          type="password"
          value={password}
          onChange={setPassword}
          minLength={mode === "create" ? policy.min_length : undefined}
          required={mode === "create"}
          autoComplete="new-password"
          placeholder={mode === "edit" ? "Leave blank to keep unchanged" : undefined}
        />
        {(mode === "create" || password.length > 0) && (
          <PasswordChecklist password={password} minLength={policy.min_length} />
        )}

        {/* Role toggle */}
        <div>
          <span className="mb-1 block text-xs font-medium text-[var(--text-muted)]">
            Role
          </span>
          <div className="flex gap-2">
            <RoleOption
              active={role === "user"}
              onClick={() => setRole("user")}
              icon={<UserIcon className="h-4 w-4" />}
              title="User"
              body="Messages, photos, calendar, notes, files and the AI helper. Can't change settings or other people's accounts."
            />
            <RoleOption
              active={role === "admin"}
              onClick={() => setRole("admin")}
              icon={<ShieldCheck className="h-4 w-4" />}
              title="Admin"
              body="Everything, plus running this Promptly: people, settings and AI models."
            />
          </div>
        </div>

        {/* Quotas */}
        <div>
          <span className="mb-1 block text-xs font-medium text-[var(--text-muted)]">
            Quotas
          </span>
          <p className="mb-2 text-[11px] text-[var(--text-muted)]">
            Leave a field blank to inherit the org-wide default. Enter
            0 to revoke without disabling. Storage is in gigabytes
            (decimals allowed, e.g. 0.5 for 512 MB); token budgets
            count prompt + completion tokens combined. The dollar limit
            counts this month's recorded cost in US dollars (reported and
            estimated; calls with an unknown cost can't be counted).
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <LabeledInput
              label="Storage (GB)"
              type="number"
              value={storageCapGb}
              onChange={setStorageCapGb}
              min={0}
              step={0.1}
              placeholder="org default"
              autoComplete="off"
            />
            <LabeledInput
              label="Daily tokens"
              type="number"
              value={dailyTokens}
              onChange={setDailyTokens}
              min={0}
              placeholder="org default"
              autoComplete="off"
            />
            <LabeledInput
              label="Monthly tokens"
              type="number"
              value={monthlyTokens}
              onChange={setMonthlyTokens}
              min={0}
              placeholder="org default"
              autoComplete="off"
            />
            <LabeledInput
              label="Monthly spend (USD)"
              type="number"
              value={monthlyDollars}
              onChange={setMonthlyDollars}
              min={0}
              step={0.01}
              placeholder="org default"
              autoComplete="off"
            />
          </div>
        </div>

        {/* Capabilities — hidden for admins (they're never gated) */}
        {role === "user" && (
          <div>
            <span className="mb-2 block text-xs font-medium text-[var(--text-muted)]">
              Capabilities
            </span>
            {mode === "create" && (
              <label className="mb-2 flex cursor-pointer items-start gap-2 rounded-card border border-[var(--border)] px-3 py-2">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={mustChangePassword}
                  onChange={(e) => setMustChangePassword(e.target.checked)}
                />
                <span className="text-xs">
                  <span className="font-medium text-[var(--text)]">
                    Ask them to choose their own password
                  </span>
                  <span className="block text-[11px] text-[var(--text-muted)]">
                    They sign in with the password you set here, then pick a new one
                    before they can do anything else.
                  </span>
                </span>
              </label>
            )}
            <label className="flex cursor-pointer items-start gap-2 rounded-card border border-[var(--border)] px-3 py-2">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={canGenerateImages}
                onChange={(e) => setCanGenerateImages(e.target.checked)}
              />
              <span className="text-xs">
                <span className="font-medium text-[var(--text)]">
                  Image generation
                </span>
                <span className="block text-[11px] text-[var(--text-muted)]">
                  Let this user ask the chat to generate or edit images. Off =
                  the image tool is withheld entirely for them.
                </span>
              </span>
            </label>
            {
              <label className="mt-2 flex items-start justify-between gap-3 rounded-card border border-[var(--border)] px-3 py-2">
                <span className="text-xs">
                  <span className="font-medium text-[var(--text)]">Study lessons are for</span>
                  <span className="block text-[11px] text-[var(--text-muted)]">
                    Fix who Study teaches this person as (for a child's account). They can't change it. You
                    still can't see their subjects or progress.
                  </span>
                </span>
                <select
                  value={studyLevel}
                  onChange={(e) => setStudyLevel(e.target.value as "" | "child" | "teen" | "adult")}
                  aria-label="Study lessons are for"
                  className="h-8 shrink-0 rounded-input border border-[var(--border)] bg-[var(--bg)] px-2 text-xs text-[var(--text)]"
                >
                  <option value="">They choose</option>
                  <option value="child">A child (8 to 11)</option>
                  <option value="teen">A teenager (12 to 16)</option>
                  <option value="adult">An adult</option>
                </select>
              </label>
            }
            <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-card border border-[var(--border)] px-3 py-2">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={canUseAutomations}
                onChange={(e) => setCanUseAutomations(e.target.checked)}
              />
              <span className="text-xs">
                <span className="font-medium text-[var(--text)]">
                  AI tasks and flows
                </span>
                <span className="block text-[11px] text-[var(--text-muted)]">
                  Let this user have the AI do things on a schedule, and
                  build flows. Off = AI tasks are hidden for them and any
                  they already have stop running. (A home's own automations
                  don't need this.)
                </span>
              </span>
            </label>
            <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-card border border-[var(--border)] px-3 py-2">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={canReachPrivate}
                onChange={(e) => setCanReachPrivate(e.target.checked)}
              />
              <span className="text-xs">
                <span className="font-medium text-[var(--text)]">
                  Automations can reach your network
                </span>
                <span className="block text-[11px] text-[var(--text-muted)]">
                  Let this user's automation HTTP steps call devices on your
                  own network (LAN, Tailscale, this server). Promptly's own
                  services stay off-limits either way.
                </span>
              </span>
            </label>
          </div>
        )}

        {/* Model access — hidden for admins */}
        {role === "user" && (
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--text-muted)]">
                Model access
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">
                {fullAccess
                  ? `All ${pool.length} available`
                  : `${picked.size} selected`}
              </span>
            </div>

            <div className="mb-2 flex gap-2">
              <AccessOption
                active={fullAccess}
                onClick={() => {
                  setFullAccess(true);
                  setLocked(false);
                }}
                title="Full access"
                body="Every model the admin has curated."
              />
              <AccessOption
                active={!fullAccess && !locked}
                onClick={() => {
                  setFullAccess(false);
                  setLocked(false);
                }}
                title="Custom"
                body="Pick specific models below."
              />
              <AccessOption
                active={!fullAccess && locked}
                onClick={() => {
                  setFullAccess(false);
                  setLocked(true);
                  setPicked((prev) => new Set([...prev].slice(0, 1)));
                }}
                title="Locked"
                body="One model, no model picker."
              />
            </div>

            {!fullAccess && locked && (
              <p className="mb-2 text-[11px] text-[var(--text-muted)]">
                Pick the one model they get. They won't see a model picker, and groups can't add more.
              </p>
            )}
            {!fullAccess && (
              <div className="rounded-card border border-[var(--border)]">
                <div className="flex items-center gap-2 border-b border-[var(--border)] px-3 py-2">
                  <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <input
                    className="flex-1 bg-transparent text-xs outline-none placeholder:text-[var(--text-muted)]"
                    placeholder="Search models"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  {!locked && (
                    <button
                      type="button"
                      className="text-[11px] text-[var(--accent-text)] hover:underline"
                      onClick={selectAll}
                    >
                      Select all
                    </button>
                  )}
                  <button
                    type="button"
                    className="text-[11px] text-[var(--text-muted)] hover:underline"
                    onClick={clearAll}
                  >
                    Clear
                  </button>
                </div>
                <div className="max-h-64 overflow-y-auto px-1 py-1">
                  {poolLoading && (
                    <div className="flex items-center gap-2 px-2 py-3 text-xs text-[var(--text-muted)]">
                      <Loader2 className="h-3 w-3 animate-spin" /> Loading models...
                    </div>
                  )}
                  {!poolLoading && pool.length === 0 && (
                    <div className="px-2 py-3 text-xs text-[var(--text-muted)]">
                      No models available. Configure a provider in the Models page first.
                    </div>
                  )}
                  {!poolLoading &&
                    filteredPool.map((m) => {
                      const checked = picked.has(m.model_id);
                      return (
                        <label
                          key={`${m.provider_id}-${m.model_id}`}
                          className={cn(
                            "flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-xs transition",
                            checked
                              ? "bg-[color-mix(in_srgb,var(--text)_7%,transparent)]"
                              : "hover:bg-[var(--hover)]"
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggle(m.model_id)}
                            data-testid={m.is_builtin ? "user-model-builtin" : "user-model"}
                            className="mt-0.5 h-3.5 w-3.5 accent-[var(--accent)]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium text-[var(--text)]">
                              {m.display_name}
                            </div>
                            <div className="truncate text-[10px] text-[var(--text-muted)]">
                              {m.is_builtin ? "The built-in assistant" : `${m.model_id} · ${m.provider_name}`}
                              {m.context_window
                                ? ` · ${m.context_window.toLocaleString()} ctx`
                                : ""}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Groups (role bundles) — hidden for admins */}
        {role === "user" && groups.length > 0 && (
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--text-muted)]">
                Groups
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">
                {groupModelCount > 0
                  ? `+${groupModelCount} model${groupModelCount === 1 ? "" : "s"} granted`
                  : `${groupIds.size} selected`}
              </span>
            </div>
            <p className="mb-2 text-[11px] text-[var(--text-muted)]">
              A group grants its connectors and models to every member, on top
              of the access set above.
            </p>
            <div className="max-h-44 space-y-0.5 overflow-y-auto rounded-card border border-[var(--border)] p-1">
              {groups.map((g) => {
                const checked = groupIds.has(g.id);
                return (
                  <label
                    key={g.id}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs transition",
                      checked ? "bg-[color-mix(in_srgb,var(--text)_7%,transparent)]" : "hover:bg-[var(--hover)]"
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setGroupIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(g.id)) next.delete(g.id);
                          else next.add(g.id);
                          return next;
                        })
                      }
                      className="h-3.5 w-3.5 accent-[var(--accent)]"
                    />
                    <Users2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span className="font-medium text-[var(--text)]">
                      {g.name}
                    </span>
                    {g.allowed_models.length > 0 && (
                      <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--text)_7%,transparent)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-text)]">
                        <Sparkles className="h-2.5 w-2.5" />
                        {g.allowed_models.length}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-card border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400"
          >
            {error}
          </div>
        )}
      </form>
    </Modal>
  );
}

const BYTES_PER_GB = 1024 * 1024 * 1024;

/**
 * Render a byte count as a GB string suitable for the input field.
 * - Whole GB values render without a trailing ".00" (e.g. "10", not "10.00").
 * - Sub-GB values round to two decimal places so the field doesn't
 *   display noise like "0.48828125" when the stored value is 500 MB.
 */
function formatGb(bytes: number): string {
  const gb = bytes / BYTES_PER_GB;
  if (gb === 0) return "0";
  const rounded = Math.round(gb * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/\.?0+$/, "");
}

/**
 * Parse a GB string from the input field back into bytes.
 * - "" → null (revert to org-wide default).
 * - Anything non-numeric / negative also falls through to null so an
 *   accidental typo doesn't silently wipe a user's cap to 0.
 */
function parseGbToBytes(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * BYTES_PER_GB);
}

function LabeledInput({
  label,
  value,
  onChange,
  ...rest
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-[var(--text-muted)]">
        {label}
      </span>
      <input
        {...rest}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-input border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--highlight)]"
      />
    </label>
  );
}

function RoleOption({
  active,
  onClick,
  icon,
  title,
  body,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  title: string;
  body: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex flex-1 flex-col gap-1 rounded-card border px-3 py-2.5 text-left transition",
        active
          ? "border-[var(--highlight)] bg-[var(--highlight-soft)]"
          : "border-[var(--border)] hover:bg-[var(--hover)]"
      )}
    >
      <div className="flex items-center gap-2 text-sm font-semibold">
        {icon}
        {title}
      </div>
      <span className="text-[11px] text-[var(--text-muted)]">{body}</span>
    </button>
  );
}

function AccessOption({
  active,
  onClick,
  title,
  body,
}: {
  active: boolean;
  onClick: () => void;
  title: string;
  body: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex flex-1 flex-col gap-0.5 rounded-card border px-3 py-2 text-left transition",
        active
          ? "border-[var(--highlight)] bg-[var(--highlight-soft)]"
          : "border-[var(--border)] hover:bg-[var(--hover)]"
      )}
    >
      <span className="text-xs font-semibold">{title}</span>
      <span className="text-[10px] text-[var(--text-muted)]">{body}</span>
    </button>
  );
}
