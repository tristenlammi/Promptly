import { UserMinus } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { Select } from "./Field";
import { IconButton } from "./IconButton";
import type { Face } from "./People";
import { SkeletonAvatarRows } from "./Skeleton";
import { UserAvatar } from "./UserAvatar";

export interface SharedWith extends Face {
  /** What they may do, in words: "Owner", "Can edit". */
  role?: string;
  you?: boolean;
  /** The one who made it: shown first, can't be changed or removed. */
  owner?: boolean;
  busy?: boolean;
}

/**
 * THE sharing window, the same in every app: who has it, what they may do,
 * and adding somebody. It holds no data and knows no app: hand it the
 * people and what each thing does.
 *
 *   <ShareDialog open={open} onClose={close} what="Holiday list" people={people}
 *     roles={[{ value: "edit", label: "Can edit" }, { value: "view", label: "Can look" }]}
 *     onRole={setRole} onRemove={remove}
 *     add={<PeoplePicker selected={picked} onChange={setPicked} exclude={ids} />}
 *     onShare={picked.length ? share : undefined} />
 *
 * Only pass ``onRole``, ``onRemove`` and ``add`` to somebody who may do that;
 * the others get to see who is on it, and ``onLeave``.
 * ``link`` is for apps with a public link (its switch and Copy).
 */
export function ShareDialog({
  open,
  onClose,
  what,
  note,
  people,
  loading,
  roles,
  onRole,
  onRemove,
  add,
  onShare,
  sharing,
  onLeave,
  link,
  error,
}: {
  open: boolean;
  onClose: () => void;
  /** Its name. */
  what: string;
  /** One line on what sharing means here. */
  note?: ReactNode;
  people: SharedWith[];
  loading?: boolean;
  roles?: { value: string; label: string }[];
  onRole?: (id: string, role: string) => void;
  onRemove?: (id: string) => void;
  add?: ReactNode;
  /** Share with who was picked. Leave it undefined while nobody is. */
  onShare?: () => void;
  sharing?: boolean;
  onLeave?: () => void;
  link?: ReactNode;
  error?: ReactNode;
}) {
  const sorted = [...people].sort((a, b) => Number(!!b.owner) - Number(!!a.owner));
  const canChange = !!(add || onRemove || onRole);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={canChange ? `Share “${what}”` : `Who has “${what}”`}
      description={note}
      footer={
        <>
          {onLeave && (
            <Button variant="ghost" onClick={onLeave} className="mr-auto text-[var(--danger-ink)]">
              Leave
            </Button>
          )}
          <Button variant={add ? "ghost" : "secondary"} onClick={onClose}>
            {onShare ? "Cancel" : "Done"}
          </Button>
          {add && (
            <Button variant="primary" onClick={onShare} disabled={!onShare} loading={sharing}>
              Share
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {add}
        {loading ? (
          <SkeletonAvatarRows count={2} />
        ) : (
          <ul aria-label="Who has it" className="flex flex-col">
            {sorted.map((p) => {
              const fixed = p.owner || p.you;
              return (
                <li key={p.id} className="flex min-h-[var(--h-row2)] items-center gap-3">
                  <UserAvatar name={p.name} userId={p.id} avatarUrl={p.avatarUrl} color={p.color} size={32} />
                  <span className="min-w-0 flex-1 truncate ui-row-title">
                    {p.name}
                    {p.you && <span className="font-normal text-[var(--text-muted)]"> (you)</span>}
                  </span>
                  {roles && onRole && !fixed ? (
                    <Select aria-label={`What ${p.name} may do`} value={p.role} disabled={p.busy} onChange={(e) => onRole(p.id, e.target.value)} className="!w-auto shrink-0">
                      {roles.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <span className="ui-small shrink-0">{p.owner ? "Owner" : (roles?.find((r) => r.value === p.role)?.label ?? p.role)}</span>
                  )}
                  {onRemove && !fixed && <IconButton label={`Remove ${p.name}`} icon={UserMinus} disabled={p.busy} onClick={() => onRemove(p.id)} />}
                </li>
              );
            })}
          </ul>
        )}
        {link}
        {error && (
          <p role="alert" className="ui-small !text-[var(--danger-ink)]">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
