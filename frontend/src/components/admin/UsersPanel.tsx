import { forwardRef, useEffect, useMemo, useRef, useState } from "react";
import {
  Ban,
  BarChart3,
  CheckCircle2,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  ShieldOff,
  MoreHorizontal,
  Pencil,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unlock,
  Upload,
  Download,
  User as UserIcon,
} from "lucide-react";

import { confirm } from "@/components/shared/ConfirmDialog";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { createPortal } from "react-dom";

import { DeleteUserModal } from "@/components/admin/DeleteUserModal";
import { InvitePeople } from "@/components/admin/InvitePeople";
import { ResetPasswordModal } from "@/components/admin/ResetPasswordModal";
import { UserUsageModal } from "@/components/admin/UserUsageModal";
import {
  UserFormModal,
  type UserFormValues,
} from "@/components/admin/UserFormModal";
import { Button } from "@/components/shared/Button";
import { Toggle } from "@/components/shared/Toggle";
import {
  useAdminModelPool,
  useAdminUsers,
  useCreateAdminUser,
  useDeleteAdminUser,
  useDisableUser,
  useEnableUser,
  useLogoutEverywhere,
  useResetUserMfa,
  useAppSettings,
  useResetUserPassword,
  useSendResetLink,
  useUnlockUser,
  useUpdateAdminUser,
} from "@/hooks/useAdminUsers";
import { Modal } from "@/components/shared/Modal";
import {
  adminApi,
  type DeleteUserPayload,
  type UserImportResult,
} from "@/api/admin";
import { groupsApi, type UserGroup } from "@/api/groups";
import { useAuthStore } from "@/store/authStore";
import { cn } from "@/utils/cn";
import type { AdminUser } from "@/api/types";

type ModalState =
  | { kind: "closed" }
  | { kind: "create" }
  | { kind: "edit"; user: AdminUser }
  | { kind: "delete"; user: AdminUser }
  | { kind: "reset"; user: AdminUser }
  | { kind: "usage"; user: AdminUser };

export function UsersPanel() {
  const currentUserId = useAuthStore((s) => s.user?.id);

  const { data: users, isLoading, isError, error, refetch } = useAdminUsers();
  const { data: pool, isLoading: poolLoading } = useAdminModelPool();
  const createUser = useCreateAdminUser();
  const updateUser = useUpdateAdminUser();
  const deleteUser = useDeleteAdminUser();
  const unlockUser = useUnlockUser();
  const disableUser = useDisableUser();
  const enableUser = useEnableUser();
  const logoutEverywhere = useLogoutEverywhere();
  const resetMfa = useResetUserMfa();
  const resetPassword = useResetUserPassword();
  const sendResetLink = useSendResetLink();
  const { data: appSettings } = useAppSettings();

  const [modal, setModal] = useState<ModalState>({ kind: "closed" });
  const close = () => setModal({ kind: "closed" });

  // Groups feed the user form's "role bundle" picker. Refetched when a
  // form opens so newly-created groups appear without a page reload.
  const [groups, setGroups] = useState<UserGroup[]>([]);
  useEffect(() => {
    if (modal.kind !== "create" && modal.kind !== "edit") return;
    let alive = true;
    groupsApi
      .list()
      .then((g) => alive && setGroups(g))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [modal.kind]);

  // ---- CSV export / import (H1) ----
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<UserImportResult | null>(
    null
  );

  const handleExport = async () => {
    try {
      const blob = await adminApi.exportUsersCsv();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "promptly-users.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      // non-fatal
    }
  };

  const handleImportFile = async (file: File) => {
    setImporting(true);
    try {
      const result = await adminApi.importUsersCsv(file);
      setImportResult(result);
      if (result.failed) toast.error(result.failed);
      void refetch();
    } catch (e) {
      // There is no interceptor that reports this (R-137).
      toast.error(apiErrorMessage(e, "Couldn't import that file."));
    } finally {
      setImporting(false);
    }
  };

  const handleCreate = async (values: UserFormValues) => {
    return await createUser.mutateAsync({
      email: values.email,
      username: values.username,
      password: values.password,
      role: values.role,
      allowed_models: values.allowed_models,
      // These were collected by the dialog and then dropped, so a user
      // meant to be locked down got every capability (R-260).
      can_generate_images: values.can_generate_images,
      can_reach_private_network: values.can_reach_private_network,
      can_use_automations: values.can_use_automations,
      // Study pitched at a child or a teenager from the first sign-in.
      study_level_lock: values.study_level_lock ?? undefined,
      model_locked: values.model_locked,
      must_change_password: values.must_change_password ?? true,
      group_ids: values.group_ids,
      storage_cap_bytes: values.storage_cap_bytes,
      daily_token_budget: values.daily_token_budget,
      monthly_token_budget: values.monthly_token_budget,
      monthly_cost_budget_micros: values.monthly_cost_budget_micros,
    });
  };

  // Helper to only ship a quota field when it actually changed. Sending
  // `null` reverts a user to the org-wide default; omitting the key
  // leaves their override untouched. The form gives us the post-edit
  // value (number | null), so compare with `!=` to coerce numeric vs
  // string-numeric edge cases the same way the form does.
  const diffQuota = (next: number | null | undefined, prev: number | null) =>
    next === undefined ? undefined : next === prev ? undefined : next;

  // Order-insensitive equality so an untouched group list isn't re-sent.
  const sameStringSet = (a: string[], b: string[]) =>
    a.length === b.length && new Set([...a, ...b]).size === a.length;

  const handleEdit = async (target: AdminUser, values: UserFormValues) => {
    await updateUser.mutateAsync({
      id: target.id,
      payload: {
        email: values.email !== target.email ? values.email : undefined,
        username:
          values.username !== target.username ? values.username : undefined,
        password: values.password ? values.password : undefined,
        role: values.role !== target.role ? values.role : undefined,
        allowed_models: values.allowed_models,
        can_generate_images:
          values.can_generate_images !== target.can_generate_images
            ? values.can_generate_images
            : undefined,
        study_level_lock:
          values.study_level_lock !== undefined && (values.study_level_lock ?? null) !== (target.study_level_lock ?? null)
            ? values.study_level_lock
            : undefined,
        can_reach_private_network:
          values.can_reach_private_network !== target.can_reach_private_network
            ? values.can_reach_private_network
            : undefined,
        can_use_automations:
          values.can_use_automations !== target.can_use_automations
            ? values.can_use_automations
            : undefined,
        model_locked:
          values.model_locked !== target.model_locked ? values.model_locked : undefined,
        group_ids: sameStringSet(values.group_ids, target.group_ids)
          ? undefined
          : values.group_ids,
        storage_cap_bytes: diffQuota(
          values.storage_cap_bytes,
          target.storage_cap_bytes
        ),
        daily_token_budget: diffQuota(
          values.daily_token_budget,
          target.daily_token_budget
        ),
        monthly_token_budget: diffQuota(
          values.monthly_token_budget,
          target.monthly_token_budget
        ),
        monthly_cost_budget_micros: diffQuota(
          values.monthly_cost_budget_micros,
          target.monthly_cost_budget_micros ?? null
        ),
      },
    });
  };

  const handleDelete = async (target: AdminUser, payload: DeleteUserPayload) => {
    await deleteUser.mutateAsync({ id: target.id, payload });
    close();
  };

  const handleResetPassword = async (target: AdminUser, password: string) => {
    await resetPassword.mutateAsync({
      id: target.id,
      payload: { password },
    });
  };

  const lockedCount = (users ?? []).filter((u) => u.locked_at !== null).length;
  const disabledCount = (users ?? []).filter((u) => u.disabled).length;
  const noMfaCount = (users ?? []).filter(
    (u) => !u.mfa_enrolled_method
  ).length;
  // The "N without MFA" pill doubles as a filter toggle so an admin can act
  // on the list it summarises instead of scanning the table for the chips.
  const [showNoMfaOnly, setShowNoMfaOnly] = useState(false);
  // Find someone in a long list (R-192): search, a status/role filter and
  // a sort, all on what's already loaded.
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "disabled" | "locked" | "admins">("all");
  const [sortBy, setSortBy] = useState<"name" | "seen" | "created" | "storage">("name");
  const visibleUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const seen = (u: AdminUser) => new Date(u.last_seen_at ?? u.last_login_at ?? 0).getTime();
    return (users ?? [])
      .filter((u) => !showNoMfaOnly || !u.mfa_enrolled_method)
      .filter((u) => !q || u.username.toLowerCase().includes(q) || u.email.toLowerCase().includes(q))
      .filter((u) =>
        statusFilter === "all"
          ? true
          : statusFilter === "active"
            ? !u.disabled && u.locked_at === null
            : statusFilter === "disabled"
              ? u.disabled
              : statusFilter === "locked"
                ? u.locked_at !== null
                : u.role === "admin"
      )
      .sort((a, b) =>
        sortBy === "seen"
          ? seen(b) - seen(a)
          : sortBy === "storage"
            ? (b.storage_used_bytes ?? 0) - (a.storage_used_bytes ?? 0)
          : sortBy === "created"
            ? new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
            : a.username.localeCompare(b.username)
      );
  }, [users, showNoMfaOnly, search, statusFilter, sortBy]);

  return (
    <>
      <InvitePeople />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs">
          {lockedCount > 0 && (
            <Pill tone="danger" icon={<Lock className="h-3 w-3" />}>
              {lockedCount} locked
            </Pill>
          )}
          {disabledCount > 0 && (
            <Pill tone="warn" icon={<Ban className="h-3 w-3" />}>
              {disabledCount} disabled
            </Pill>
          )}
          {noMfaCount > 0 && (
            <button
              type="button"
              onClick={() => setShowNoMfaOnly((v) => !v)}
              aria-pressed={showNoMfaOnly}
              title={
                showNoMfaOnly
                  ? "Showing only users without multi-factor authentication — click to show everyone"
                  : "These users haven't enrolled in multi-factor authentication — click to filter the list to them"
              }
              className={cn(
                "rounded-full transition",
                showNoMfaOnly && "ring-2 ring-amber-500/60"
              )}
            >
              <Pill tone="warn" icon={<ShieldAlert className="h-3 w-3" />}>
                {noMfaCount} without MFA
              </Pill>
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name or email"
            aria-label="Search users"
            className="h-8 w-48 rounded-input border border-[var(--border)] bg-[var(--bg)] px-2.5 text-xs text-[var(--text)] focus:border-[var(--highlight)] focus:outline-none"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
            aria-label="Filter users"
            className="h-8 rounded-input border border-[var(--border)] bg-[var(--bg)] px-2 text-xs text-[var(--text)]"
          >
            <option value="all">Everyone</option>
            <option value="active">Active</option>
            <option value="disabled">Disabled</option>
            <option value="locked">Locked</option>
            <option value="admins">Admins</option>
          </select>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            aria-label="Sort users"
            className="h-8 rounded-input border border-[var(--border)] bg-[var(--bg)] px-2 text-xs text-[var(--text)]"
          >
            <option value="name">Sort: name</option>
            <option value="seen">Sort: last seen</option>
            <option value="created">Sort: newest</option>
            <option value="storage">Sort: most storage</option>
          </select>
          <input
            ref={importInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImportFile(f);
              e.target.value = "";
            }}
          />
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<Download className="h-3.5 w-3.5" />}
            onClick={() => void handleExport()}
          >
            Export CSV
          </Button>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<Upload className="h-3.5 w-3.5" />}
            disabled={importing}
            onClick={() => importInputRef.current?.click()}
          >
            {importing ? "Importing…" : "Import CSV"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<Plus className="h-3.5 w-3.5" />}
            onClick={() => setModal({ kind: "create" })}
          >
            Create user
          </Button>
        </div>
      </div>

      {importResult && (
        <ImportResultModal
          result={importResult}
          onClose={() => setImportResult(null)}
        />
      )}

      {isLoading && (
        <div className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading users…
        </div>
      )}

      {isError && (
        <div
          role="alert"
          className="rounded-card border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-400"
        >
          Failed to load users:{" "}
          {error instanceof Error ? error.message : "Unknown error"}
          <Button size="sm" variant="ghost" className="ml-3" onClick={() => refetch()}>
            Retry
          </Button>
        </div>
      )}

      {users && users.length > 0 && (
        <p className="mb-2 text-xs text-[var(--text-muted)]">
          Lives here: they see and can change what everybody at home shares, such as House in Contacts. Off for guests.
        </p>
      )}
      {users && users.length > 0 && (
        <div className="overflow-x-auto rounded-card border border-[var(--border)] bg-[var(--surface)]">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] bg-black/[0.02] text-left text-[11px] uppercase tracking-wider text-[var(--text-muted)] dark:bg-white/[0.03]">
                <th className="px-4 py-2.5 font-semibold">User</th>
                <th className="px-4 py-2.5 font-semibold">Role</th>
                <th className="px-4 py-2.5 font-semibold">Status</th>
                <th className="whitespace-nowrap px-4 py-2.5 font-semibold">Lives here</th>
                <th className="px-4 py-2.5 font-semibold">Last seen</th>
                <th className="px-4 py-2.5 font-semibold">Model access</th>
                <th className="px-4 py-2.5 font-semibold">Storage</th>
                <th className="px-4 py-2.5 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {(visibleUsers ?? []).map((u) => (
                <UserRow
                  key={u.id}
                  user={u}
                  isSelf={u.id === currentUserId}
                  poolSize={pool?.length ?? 0}
                  onEdit={() => setModal({ kind: "edit", user: u })}
                  onDelete={() => setModal({ kind: "delete", user: u })}
                  onResetPassword={() => setModal({ kind: "reset", user: u })}
                  onViewUsage={() => setModal({ kind: "usage", user: u })}
                  onUnlock={() => unlockUser.mutate(u.id)}
                  onLivesHere={(v) =>
                    updateUser.mutate(
                      { id: u.id, payload: { lives_here: v } },
                      { onError: (e) => toast.error(apiErrorMessage(e, "Couldn't change that. Try again.")) },
                    )
                  }
                  savingHome={updateUser.isPending && updateUser.variables?.id === u.id}
                  onDisable={async () => {
                    const ok = await confirm({
                      title: `Disable ${u.username}?`,
                      message: "They're signed out everywhere and can't sign in until you enable the account again. Nothing is deleted.",
                      confirmLabel: "Disable",
                      danger: true,
                    });
                    if (ok) disableUser.mutate(u.id, { onSuccess: () => toast.success(`${u.username} disabled.`) });
                  }}
                  onEnable={() => enableUser.mutate(u.id)}
                  onLogoutEverywhere={async () => {
                    const ok = await confirm({
                      title: `Sign ${u.username} out everywhere?`,
                      message: "Every device they're signed in on is signed out. They can sign straight back in.",
                      confirmLabel: "Sign out",
                    });
                    if (ok) logoutEverywhere.mutate(u.id, { onSuccess: () => toast.success(`${u.username} signed out everywhere.`) });
                  }}
                  onResetMfa={async () => {
                    const ok = await confirm({
                      title: `Reset two-step verification for ${u.username}?`,
                      message:
                        "Their authenticator and backup codes stop working and they're signed out everywhere. They can set it up again after signing in.",
                      confirmLabel: "Reset",
                      danger: true,
                    });
                    if (ok) resetMfa.mutate(u.id, { onSuccess: () => toast.success("Two-step verification reset.") });
                  }}
                  busy={
                    unlockUser.isPending ||
                    disableUser.isPending ||
                    enableUser.isPending ||
                    logoutEverywhere.isPending
                  }
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <UserFormModal
        open={modal.kind === "create"}
        mode="create"
        pool={pool ?? []}
        poolLoading={poolLoading}
        groups={groups}
        onClose={close}
        onSubmit={handleCreate}
      />
      <UserFormModal
        open={modal.kind === "edit"}
        mode="edit"
        user={modal.kind === "edit" ? modal.user : null}
        pool={pool ?? []}
        poolLoading={poolLoading}
        groups={groups}
        onClose={close}
        onSubmit={(values) =>
          modal.kind === "edit" ? handleEdit(modal.user, values) : Promise.resolve()
        }
      />
      <DeleteUserModal
        open={modal.kind === "delete"}
        userId={modal.kind === "delete" ? modal.user.id : null}
        username={modal.kind === "delete" ? modal.user.username : ""}
        onDisableInstead={
          modal.kind === "delete" && !modal.user.disabled
            ? async () => {
                await disableUser.mutateAsync(modal.user.id);
                close();
              }
            : undefined
        }
        onClose={close}
        onConfirm={(payload) =>
          modal.kind === "delete"
            ? handleDelete(modal.user, payload)
            : Promise.resolve()
        }
      />
      <ResetPasswordModal
        open={modal.kind === "reset"}
        username={modal.kind === "reset" ? modal.user.username : ""}
        onClose={close}
        onConfirm={(password) =>
          modal.kind === "reset"
            ? handleResetPassword(modal.user, password)
            : Promise.resolve()
        }
        canEmail={!!appSettings?.smtp_configured && modal.kind === "reset" && !!modal.user.email}
        onSendLink={async () => {
          if (modal.kind !== "reset") return;
          await sendResetLink.mutateAsync(modal.user.id);
          toast.success(`Reset link emailed to ${modal.user.username}.`);
        }}
      />
      <UserUsageModal
        open={modal.kind === "usage"}
        user={modal.kind === "usage" ? modal.user : null}
        onClose={close}
      />
    </>
  );
}

// --------------------------------------------------------------------
// Row
// --------------------------------------------------------------------
interface UserRowProps {
  user: AdminUser;
  isSelf: boolean;
  poolSize: number;
  onEdit: () => void;
  onDelete: () => void;
  onResetPassword: () => void;
  onViewUsage: () => void;
  onUnlock: () => void;
  onLivesHere: (v: boolean) => void;
  savingHome: boolean;
  onDisable: () => void;
  onEnable: () => void;
  onLogoutEverywhere: () => void;
  onResetMfa: () => void;
  busy: boolean;
}

function UserRow({
  user,
  isSelf,
  poolSize,
  onEdit,
  onDelete,
  onResetPassword,
  onViewUsage,
  onUnlock,
  onLivesHere,
  savingHome,
  onDisable,
  onEnable,
  onLogoutEverywhere,
  onResetMfa,
  busy,
}: UserRowProps) {
  const isAdmin = user.role === "admin";
  const allowed = user.allowed_models;
  const accessLabel = isAdmin
    ? "Full (admin)"
    : allowed === null
      ? `Full (${poolSize})`
      : `${allowed.length} / ${poolSize}`;

  const initials = user.username.slice(0, 2).toUpperCase();
  const isLocked = user.locked_at !== null;

  return (
    <tr className="border-t border-[var(--border)] first:border-t-0 align-middle">
      <td className="px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--text)_11%,transparent)] text-xs font-semibold text-[var(--text)]">
            {initials}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-sm font-medium">{user.username}</span>
              {isSelf && (
                <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] ring-1 ring-[var(--border)]">
                  You
                </span>
              )}
            </div>
            <div className="truncate text-xs text-[var(--text-muted)]">
              {user.email}
            </div>
          </div>
        </div>
      </td>

      <td className="px-4 py-3">
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold",
            isAdmin
              ? "bg-[color-mix(in_srgb,var(--text)_7%,transparent)] text-[var(--accent-text)]"
              : "bg-black/[0.04] text-[var(--text-muted)] dark:bg-white/[0.06]"
          )}
        >
          {isAdmin ? <ShieldCheck className="h-3 w-3" /> : <UserIcon className="h-3 w-3" />}
          {isAdmin ? "Admin" : "User"}
        </span>
      </td>

      <td className="px-4 py-3">
        <StatusBadges user={user} />
      </td>

      <td className="px-4 py-3">
        <Toggle checked={user.lives_here} onChange={onLivesHere} disabled={savingHome} label={`${user.username} lives here`} />
      </td>

      <td className="px-4 py-3 text-xs text-[var(--text-muted)]">
        {user.last_seen_at || user.last_login_at ? (
          <div title={`Last signed in ${user.last_login_at ?? "—"}${user.last_login_ip ? ` from ${user.last_login_ip}` : ""}`}>
            {formatRelative(new Date((user.last_seen_at ?? user.last_login_at)!))}
          </div>
        ) : (
          <span className="text-[var(--text-muted)]">Never</span>
        )}
      </td>

      <td className="px-4 py-3 text-xs text-[var(--text-muted)]">{accessLabel}</td>
      <td className="px-4 py-3">
        <StorageCell used={user.storage_used_bytes ?? 0} limit={user.storage_limit_bytes ?? null} />
      </td>

      <td className="px-4 py-3">
        <div className="flex items-center justify-end gap-1">
          <IconButton onClick={onEdit} title="Edit user" ariaLabel={`Edit ${user.username}`}>
            <Pencil className="h-3.5 w-3.5" />
          </IconButton>
          <ActionMenu
            user={user}
            isSelf={isSelf}
            isLocked={isLocked}
            busy={busy}
            onResetPassword={onResetPassword}
            onViewUsage={onViewUsage}
            onUnlock={onUnlock}
            onDisable={onDisable}
            onEnable={onEnable}
            onLogoutEverywhere={onLogoutEverywhere}
            onResetMfa={onResetMfa}
            onDelete={onDelete}
          />
        </div>
      </td>
    </tr>
  );
}

function ImportResultModal({
  result,
  onClose,
}: {
  result: UserImportResult;
  onClose: () => void;
}) {
  const copyAll = () => {
    const text = result.created
      .map((c) => `${c.email},${c.temp_password}`)
      .join("\n");
    void navigator.clipboard?.writeText(text);
  };
  return (
    <Modal
      open
      onClose={onClose}
      title="Import complete"
      description={`Created ${result.created_count} user${result.created_count === 1 ? "" : "s"}, skipped ${result.skipped_count}.`}
      widthClass="max-w-xl"
      footer={
        <Button variant="primary" size="sm" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="space-y-3 text-sm">
        {result.created.length > 0 && (
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                Temporary passwords (shown once)
              </span>
              <button
                type="button"
                onClick={copyAll}
                className="text-xs text-[var(--accent-text)] hover:underline"
              >
                Copy all
              </button>
            </div>
            <div className="max-h-60 overflow-auto rounded-md border border-[var(--border)]">
              <table className="w-full text-xs">
                <tbody>
                  {result.created.map((c) => (
                    <tr key={c.email} className="border-b border-[var(--border)] last:border-0">
                      <td className="px-2 py-1.5">{c.email}</td>
                      <td className="px-2 py-1.5 font-mono text-[var(--text-muted)]">
                        {c.temp_password}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
              Each user must change their password on first login. These
              passwords aren't stored — copy them now.
            </p>
          </div>
        )}
        {result.skipped.length > 0 && (
          <div>
            <span className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              Skipped
            </span>
            <ul className="mt-1 space-y-0.5 text-xs text-[var(--text-muted)]">
              {result.skipped.map((s, i) => (
                <li key={`${s.email}-${i}`}>
                  Row {s.row}: {s.email || "(no email)"} — {s.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Modal>
  );
}

function StatusBadges({ user }: { user: AdminUser }) {
  const isLocked = user.locked_at !== null;
  const primary = user.disabled ? (
    <Pill tone="danger" icon={<Ban className="h-3 w-3" />}>
      Disabled
    </Pill>
  ) : isLocked ? (
    <Pill tone="danger" icon={<Lock className="h-3 w-3" />}>
      Locked
    </Pill>
  ) : user.failed_login_attempts > 0 ? (
    <Pill tone="warn" icon={<Lock className="h-3 w-3" />}>
      {user.failed_login_attempts} failed
    </Pill>
  ) : user.must_change_password ? (
    <Pill tone="warn" icon={<KeyRound className="h-3 w-3" />}>
      Must change password
    </Pill>
  ) : (
    <Pill tone="success" icon={<CheckCircle2 className="h-3 w-3" />}>
      Active
    </Pill>
  );

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {primary}
      {/* MFA enrollment — surfaced so an admin can see who's unprotected. */}
      {user.mfa_enrolled_method ? (
        <span
          className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]"
          title={`MFA: ${user.mfa_enrolled_method}${user.mfa_enrolled_at ? ` · enrolled ${new Date(user.mfa_enrolled_at).toLocaleDateString()}` : ""}`}
        >
          <ShieldCheck className="h-3 w-3 text-emerald-500" />
          MFA
        </span>
      ) : (
        <span
          className="inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400"
          title="No second factor enrolled"
        >
          <ShieldAlert className="h-3 w-3" />
          No MFA
        </span>
      )}
    </div>
  );
}

// --------------------------------------------------------------------
// Per-user action menu (portal-anchored to escape table overflow)
// --------------------------------------------------------------------
interface ActionMenuProps {
  user: AdminUser;
  isSelf: boolean;
  isLocked: boolean;
  busy: boolean;
  onResetPassword: () => void;
  onViewUsage: () => void;
  onUnlock: () => void;
  onDisable: () => void;
  onEnable: () => void;
  onLogoutEverywhere: () => void;
  onResetMfa: () => void;
  onDelete: () => void;
}

function ActionMenu({
  user,
  isSelf,
  isLocked,
  busy,
  onResetPassword,
  onViewUsage,
  onUnlock,
  onDisable,
  onEnable,
  onLogoutEverywhere,
  onResetMfa,
  onDelete,
}: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; right: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    if (trigger) {
      const rect = trigger.getBoundingClientRect();
      // Low on the screen it opens upwards, or its last items are out of reach.
      const low = rect.bottom > window.innerHeight / 2;
      setPos({
        ...(low ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
        right: window.innerWidth - rect.right,
      });
    }
    const onClickOutside = (e: MouseEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      if (triggerRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onClickOutside);
    window.addEventListener("keydown", onEsc);
    return () => {
      window.removeEventListener("mousedown", onClickOutside);
      window.removeEventListener("keydown", onEsc);
    };
  }, [open]);

  const close = () => setOpen(false);
  const wrap = (fn: () => void) => () => {
    close();
    fn();
  };

  return (
    <>
      <IconButton
        ref={triggerRef}
        onClick={() => setOpen((v) => !v)}
        title="More actions"
        ariaLabel={`More actions for ${user.username}`}
        active={open}
      >
        <MoreHorizontal className="h-3.5 w-3.5" />
      </IconButton>

      {open &&
        pos &&
        createPortal(
          <div
            ref={menuRef}
            className={cn(
              "fixed z-50 min-w-[14rem] overflow-hidden rounded-card border shadow-lg",
              "border-[var(--border)] bg-[var(--surface)]"
            )}
            style={pos}
          >
            <MenuItem
              icon={<KeyRound className="h-3.5 w-3.5" />}
              label="Reset password…"
              onClick={wrap(onResetPassword)}
            />
            <MenuItem
              icon={<BarChart3 className="h-3.5 w-3.5" />}
              label="View usage…"
              onClick={wrap(onViewUsage)}
            />
            {isLocked ? (
              <MenuItem
                icon={<Unlock className="h-3.5 w-3.5" />}
                label="Unlock account"
                onClick={wrap(onUnlock)}
                disabled={busy}
              />
            ) : null}
            <MenuItem
              icon={<LogOut className="h-3.5 w-3.5" />}
              label="Log out everywhere"
              onClick={wrap(onLogoutEverywhere)}
              disabled={busy}
            />
            {user.mfa_enrolled_method ? (
              <MenuItem
                icon={<ShieldOff className="h-3.5 w-3.5" />}
                label="Reset two-step verification"
                onClick={wrap(onResetMfa)}
                disabled={busy || isSelf}
              />
            ) : null}
            {user.disabled ? (
              <MenuItem
                icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                label="Enable account"
                onClick={wrap(onEnable)}
                disabled={busy}
              />
            ) : (
              <MenuItem
                icon={<Ban className="h-3.5 w-3.5" />}
                label="Disable account"
                onClick={wrap(onDisable)}
                disabled={busy || isSelf}
                title={isSelf ? "You can't disable yourself" : undefined}
              />
            )}
            <div className="border-t border-[var(--border)]" />
            <MenuItem
              icon={<Trash2 className="h-3.5 w-3.5" />}
              label="Delete user…"
              onClick={wrap(onDelete)}
              disabled={isSelf}
              title={isSelf ? "You can't delete yourself" : undefined}
              tone="danger"
            />
          </div>,
          document.body
        )}
    </>
  );
}

function MenuItem({
  icon,
  label,
  onClick,
  disabled,
  title,
  tone = "default",
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  tone?: "default" | "danger";
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={cn(
        "flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition",
        "disabled:cursor-not-allowed disabled:opacity-50",
        tone === "danger"
          ? "text-red-600 hover:bg-red-500/10 dark:text-red-400"
          : "text-[var(--text)] hover:bg-[var(--hover)]"
      )}
    >
      {icon}
      {label}
    </button>
  );
}

// --------------------------------------------------------------------
// Tiny presentational helpers
// --------------------------------------------------------------------
type PillTone = "success" | "warn" | "danger" | "info";

function Pill({
  tone,
  icon,
  children,
}: {
  tone: PillTone;
  icon?: React.ReactNode;
  children: React.ReactNode;
}) {
  const styles: Record<PillTone, string> = {
    success: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
    info: "bg-[color-mix(in_srgb,var(--text)_7%,transparent)] text-[var(--accent-text)]",
    warn: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
    danger: "bg-red-500/10 text-red-600 dark:text-red-400",
  };
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold",
        styles[tone]
      )}
    >
      {icon}
      {children}
    </span>
  );
}

// `forwardRef` is load-bearing here. React 18 silently drops a ``ref``
// prop unless the recipient component is wrapped in ``forwardRef``,
// which meant the ActionMenu trigger above used to end up with a dead
// ``triggerRef`` whose ``.current`` was always null. That in turn left
// ``pos`` null, so the portal menu never rendered — the 3-dots button
// appeared inert. Do not "simplify" this back to a plain function
// component that accepts ``ref`` in its props.
interface IconButtonProps {
  onClick: () => void;
  title: string;
  ariaLabel: string;
  children: React.ReactNode;
  active?: boolean;
}

const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  function IconButton({ onClick, title, ariaLabel, children, active }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        onClick={onClick}
        title={title}
        aria-label={ariaLabel}
        className={cn(
          "rounded-md p-1.5 transition",
          active
            ? "bg-black/[0.06] text-[var(--text)] dark:bg-white/[0.08]"
            : "text-[var(--text-muted)] hover:bg-black/[0.04] hover:text-[var(--text)] dark:hover:bg-white/[0.06]"
        )}
      >
        {children}
      </button>
    );
  }
);

function formatRelative(when: Date): string {
  const diffSec = Math.round((Date.now() - when.getTime()) / 1000);
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 7 * 86_400) return `${Math.floor(diffSec / 86_400)}d ago`;
  return when.toLocaleDateString();
}

/** Storage used, as a small bar and "used / limit". No limit: just the amount. */
function StorageCell({ used, limit }: { used: number; limit: number | null }) {
  const size = (n: number) => {
    if (n < 1024 * 1024) return n < 1024 ? `${n} B` : `${Math.round(n / 1024)} KB`;
    const mb = n / (1024 * 1024);
    if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
    const gb = mb / 1024;
    return `${gb < 10 ? gb.toFixed(2) : gb < 100 ? gb.toFixed(1) : Math.round(gb)} GB`;
  };
  if (limit === null) {
    return (
      <span className="whitespace-nowrap text-xs tabular-nums text-[var(--text-muted)]">
        {size(used)} <span className="opacity-70">/ no limit</span>
      </span>
    );
  }
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 100;
  const tone = pct >= 95 ? "bg-red-500" : pct >= 80 ? "bg-amber-500" : "bg-[var(--accent-strong)]";
  return (
    <div className="flex items-center gap-2 whitespace-nowrap">
      <div
        className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-[var(--border)]"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-label={`${pct}% of storage used`}
      >
        <div className={`h-full rounded-full ${tone}`} style={{ width: `${used > 0 ? Math.max(pct, 3) : 0}%` }} />
      </div>
      <span className="text-xs tabular-nums text-[var(--text-muted)]">
        {pct}% · {size(used)} / {size(limit)}
      </span>
    </div>
  );
}
