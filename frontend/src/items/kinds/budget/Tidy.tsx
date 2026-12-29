import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Select } from "@/components/shared/Field";

import { budgetApi } from "./api";
import type { H } from "./common";
import type { BudgetTools } from "./useBudget";

/** An older budget's many kinds, folded into the ten. Shown before it happens. */
export function Tidy({ open, onClose, item, tools }: { open: boolean; onClose: () => void; item: H; tools: BudgetTools }) {
  const { data } = useQuery({ queryKey: ["budget", item.fileId, "tidy", item.revision], queryFn: () => budgetApi.tidy(item.fileId), enabled: open });
  const [to, setTo] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const moves = data?.moves ?? [];
  const stays = Object.values(to).filter((v) => v === "").length;
  const run = async () => {
    setBusy(true);
    const r = await tools.act("tidy_kinds", { to: Object.fromEntries(moves.map((m) => [m.id, to[m.id] ?? m.to]).filter(([, v]) => v)) }, { undo: item.undo });
    setBusy(false);
    if (r) onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Fewer kinds"
      description="Ten kinds instead of a long list. Every purchase, rule and limit moves along, and you can undo it."
      widthClass="max-w-[460px]"
      footer={
        <Button variant="primary" loading={busy} disabled={!moves.length || stays === moves.length} onClick={() => void run()}>
          Tidy up
        </Button>
      }
    >
      <div className="flex flex-col">
        {moves.map((m) => (
          <div key={m.id} className="flex min-h-[52px] items-center gap-3">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{m.name}</span>
              {m.count > 0 && <span className="block text-[14px] text-[var(--text-muted)]">{m.count.toLocaleString()} purchases</span>}
            </span>
            <Select aria-label={`${m.name} becomes`} className="!w-44" value={to[m.id] ?? m.to} onChange={(e) => setTo({ ...to, [m.id]: e.target.value })}>
              {data?.kinds.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.name}
                </option>
              ))}
              <option value="">Stays as it is</option>
            </Select>
          </div>
        ))}
        {data && !moves.length && <p className="bu-say">It's tidy already.</p>}
      </div>
    </Dialog>
  );
}
