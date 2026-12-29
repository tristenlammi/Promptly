import { Archive, ChevronRight, FileDown, Landmark, ListTree, WalletMinimal, Wallet, WandSparkles } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { ListRow } from "@/components/shared/ListRow";
import { ToggleRow } from "@/components/shared/Toggle";
import { useTodayTile } from "@/components/today/useTodayTile";

import { parseDay } from "@/items/ui";

import type { H } from "./common";
import { money } from "./logic";
import { UpConnect, FileFullNotice } from "./Settings";
import { PAID, PaySheetBody, payOut, payReady, payRow, type PayRow } from "./SetUp";
import type { BudgetTools } from "./useBudget";

const Go = <ChevronRight aria-hidden className="h-4 w-4 text-[var(--text-muted)]" />;

export function Preferences({ open, onClose, item, tools, today, tidy, hasLimits, onAgain, onPays, onUp, onTidy, onOld, onArchive, onCsv }: { open: boolean; onClose: () => void; item: H; tools: BudgetTools; today: string; tidy: boolean; hasLimits: boolean; onAgain: () => void; onPays: () => void; onUp: () => void; onTidy: () => void; onOld: () => void; onArchive: () => void; onCsv: () => void }) {
  const { data } = item;
  const s = data.settings;
  const cur = s.currency;
  const onToday = useTodayTile("budget");
  const set = (args: Record<string, boolean>) => void tools.act("set_settings", args, { said: null });
  return (
    <Dialog open={open} onClose={onClose} title="Settings" widthClass="max-w-[460px]">
      <div className="flex flex-col gap-5">
        <div className="ui-list">
          {data.pays.map((p) => (
            <ListRow key={p.id} leading={<Wallet className="h-5 w-5 text-[var(--text-muted)]" />} title={data.pays.length > 1 ? p.name : "Your pay"} subtitle={`${money(p.amount_cents, cur, { whole: p.amount_cents % 100 === 0 })} ${PAID[p.frequency].toLowerCase()}${p.next && p.next >= today ? `, next ${parseDay(p.next).toLocaleDateString([], { day: "numeric", month: "long" })}` : ""}`} trailing={Go} onClick={onPays} />
          ))}
          {!data.pays.length && <ListRow leading={<Wallet className="h-5 w-5 text-[var(--text-muted)]" />} title="What you're paid" trailing={Go} onClick={onPays} />}
        </div>
        <div className="ui-list">
          <ToggleRow title="Remind me the day before a bill" checked={s.bill_reminders} disabled={!item.canEdit} onChange={(v) => set({ bill_reminders: v })} />
          <ToggleRow title="Tell me when money's running low" checked={!!data.money.low_alerts} disabled={!item.canEdit} onChange={(v) => set({ low_alerts: v })} />
          {hasLimits && <ToggleRow title="Tell me when a kind goes over its limit" checked={s.overspend_alerts} disabled={!item.canEdit} onChange={(v) => set({ overspend_alerts: v })} />}
          {onToday.ready && <ToggleRow title="Show what's free on Today" checked={onToday.shown} onChange={onToday.set} />}
        </div>
        <div className="ui-list">
          <ListRow leading={<Landmark className="h-5 w-5 text-[var(--text-muted)]" />} title="Get purchases from Up Bank" subtitle={data.up.connected ? (data.up.status === "error" ? "Something's wrong with it" : "On") : "Off"} trailing={Go} onClick={onUp} />
          {tidy && item.canEdit && <ListRow leading={<ListTree className="h-5 w-5 text-[var(--text-muted)]" />} title="Tidy into ten kinds" trailing={Go} onClick={onTidy} />}
          <ListRow leading={<WalletMinimal className="h-5 w-5 text-[var(--text-muted)]" />} title="Accounts, kinds and rules" trailing={Go} onClick={onOld} />
          {item.canEdit && <ListRow leading={<WandSparkles className="h-5 w-5 text-[var(--text-muted)]" />} title="Answer the three questions again" trailing={Go} onClick={onAgain} />}
          {data.transactions.length > 0 && <ListRow leading={<FileDown className="h-5 w-5 text-[var(--text-muted)]" />} title="Download as a spreadsheet" onClick={onCsv} />}
          {data.transactions.length > 0 && item.canEdit && <ListRow leading={<Archive className="h-5 w-5 text-[var(--text-muted)]" />} title="Put older years away" trailing={Go} onClick={onArchive} />}
        </div>
      </div>
    </Dialog>
  );
}

export function PaySheet({ open, onClose, item, tools, today }: { open: boolean; onClose: () => void; item: H; tools: BudgetTools; today: string }) {
  const [rows, setRows] = useState<PayRow[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setRows(item.data.pays.length ? item.data.pays.map((p) => payRow(p, today)) : [payRow()]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="What you're paid"
      description="What lands in your account, after tax."
      widthClass="max-w-[460px]"
      footer={
        <Button
          variant="primary"
          loading={busy}
          disabled={!rows.length || !rows.every(payReady)}
          onClick={async () => {
            setBusy(true);
            const r = await tools.act("set_pays", { pays: rows.map((p) => payOut(p, rows)) }, { said: "Changed" });
            setBusy(false);
            if (r) onClose();
          }}
        >
          Save
        </Button>
      }
    >
      <PaySheetBody rows={rows} setRows={setRows} today={today} cur={item.data.settings.currency} />
    </Dialog>
  );
}

export function UpSheet({ open, onClose, item }: { open: boolean; onClose: () => void; item: H }) {
  return (
    <Dialog open={open} onClose={onClose} title="Up Bank" description="Purchases come in by themselves. Moving money to a Saver, a Cover and round-ups never count as spending." widthClass="max-w-[460px]">
      <UpConnect item={item} plain />
    </Dialog>
  );
}

export function ArchiveSheet({ open, onClose, item }: { open: boolean; onClose: () => void; item: H }) {
  return (
    <Dialog open={open} onClose={onClose} title="Put older years away" description="They go to a file of their own, which stays in your Files. Your number, bills and savings carry on here." widthClass="max-w-[460px]">
      <FileFullNotice item={item} onDone={onClose} />
    </Dialog>
  );
}
