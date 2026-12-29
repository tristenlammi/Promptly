import { AlertTriangle } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { AppSettingsPatch } from "@/api/admin";
import type { AppSettings } from "@/api/types";
import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { TextInput } from "@/components/shared/Field";
import { SkeletonRows } from "@/components/shared/Skeleton";
import { useAppSettings, useUpdateAppSettings } from "@/hooks/useAdminUsers";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { Row } from "../parts";

export interface ServerSettings {
  now: AppSettings;
  busy: boolean;
  /** Saves at once. False, with a word, when it didn't work. */
  save: (patch: AppSettingsPatch) => Promise<boolean>;
}

/** The server's own settings, once they are here. */
export function WithSettings({ children }: { children: (s: ServerSettings) => ReactNode }) {
  const { data, isError, refetch } = useAppSettings();
  const update = useUpdateAppSettings();
  if (isError)
    return (
      <Callout>
        <span className="flex items-center justify-between gap-3">
          Couldn't load these settings.
          <Button size="sm" onClick={() => void refetch()}>
            Try again
          </Button>
        </span>
      </Callout>
    );
  if (!data) return <SkeletonRows count={4} label="Loading" />;
  const save = async (patch: AppSettingsPatch) => {
    try {
      await update.mutateAsync(patch);
      return true;
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't save that. Try again."));
      return false;
    }
  };
  return <>{children({ now: data, busy: update.isPending, save })}</>;
}

/** Undo and Save, for settings that only work together. */
export function SaveLine({ changed, busy, onUndo, onSave, extra }: { changed: boolean; busy: boolean; onUndo: () => void; onSave: () => void; extra?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {extra}
      {changed && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={onUndo}>
          Undo
        </Button>
      )}
      <Button size="sm" variant="primary" disabled={!changed || busy} loading={busy} onClick={onSave}>
        Save
      </Button>
    </div>
  );
}

/** A password or key. The server never sends it back: it only says there is one. */
export function Secret({ at, title, detail, kept, value, onChange, remove, onRemove, busy, placeholder }: { at?: string; title: string; detail?: ReactNode; kept: boolean; value: string; onChange: (v: string) => void; remove: boolean; onRemove: (v: boolean) => void; busy?: boolean; placeholder?: string }) {
  return (
    <Row at={at} title={title} detail={remove ? "Removed when you save." : detail} under>
      <span className="flex w-full items-center gap-2">
        <TextInput type="password" autoComplete="new-password" aria-label={title} value={value} disabled={busy || remove} onChange={(e) => onChange(e.target.value)} placeholder={kept ? "Kept. Type to put another in its place." : placeholder} />
        {kept && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onRemove(!remove)}>
            {remove ? "Keep it" : "Remove"}
          </Button>
        )}
      </span>
    </Row>
  );
}

/** Something that needs a look. */
export function Watch({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <Callout tone="warning">
      <span role="alert" className="flex items-start gap-3">
        <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{title}</span>
          {children && <span className="ui-small block">{children}</span>}
        </span>
        {action}
      </span>
    </Callout>
  );
}

/** A number, or nothing for "no limit". Undefined when it is neither. */
export function numberOf(text: string, { whole = true, min = 0, max = Infinity } = {}): number | null | undefined {
  if (!text.trim()) return null;
  const n = Number(text.replace(",", "."));
  return Number.isFinite(n) && n >= min && n <= max && (!whole || Number.isInteger(n)) ? n : undefined;
}

export function useDraft<T extends object>(from: T): [T, (p: Partial<T>) => void, () => void, boolean] {
  const [mine, setMine] = useState<Partial<T>>({});
  const now = { ...from, ...mine };
  const changed = (Object.keys(mine) as (keyof T)[]).some((k) => mine[k] !== from[k]);
  return [now, (p) => setMine((m) => ({ ...m, ...p })), () => setMine({}), changed];
}
