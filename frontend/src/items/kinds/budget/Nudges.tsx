import { ChevronRight, X } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";

import type { Now, Nudge } from "./api";
import type { Pay } from "./types";
import type { BudgetTools } from "./useBudget";

export interface Goes {
  sort: () => void;
  bill: (id: string) => void;
  pays: () => void;
  up: () => void;
  archive: () => void;
  tidy: () => void;
  bring: () => void;
}

/** One line under the number, never more: the most useful thing, with its
 *  answer right there when it's a yes or a no. */
export function NudgeLine({ now, dismissed, pays, canEdit, tools, go }: { now: Now; dismissed: string[]; pays: Pay[]; canEdit: boolean; tools: BudgetTools; go: Goes }) {
  const [busy, setBusy] = useState<string | null>(null);
  const n = now.number.nudge;
  if (!canEdit) return null;
  const run = async (key: string, name: string, args: Record<string, unknown>, said?: string | null) => {
    setBusy(key);
    await tools.act(name, args, said === undefined ? {} : { said });
    setBusy(null);
  };
  const line = (text: string, onClick: () => void) => (
    <button type="button" className="bu-nudge" onClick={onClick}>
      <span>{text}</span>
      <ChevronRight aria-hidden className="h-5 w-5 shrink-0" />
    </button>
  );
  const asks = (x: Nudge, yes: [string, () => void], no: [string, () => void]) => (
    <div className="bu-nudge flex-wrap" role="group" aria-label={x.text}>
      <span>{x.text}</span>
      <div className="bu-nudge-end">
        <Button size="sm" loading={busy === "yes"} disabled={!!busy} onClick={yes[1]}>
          {yes[0]}
        </Button>
        <Button size="sm" variant="ghost" loading={busy === "no"} disabled={!!busy} onClick={no[1]}>
          {no[0]}
        </Button>
      </div>
    </div>
  );
  if (n)
    switch (n.kind) {
      case "up":
        return line(n.text, go.up);
      case "full":
        return line(n.text, go.archive);
      case "late":
        return asks(n, ["It's here", () => void run("yes", "report_pay", { pay_id: n.pay_id, due: n.due }, "Good. A new pay starts.")], ["Change", go.pays]);
      case "guess":
        return asks(n, ["Yes", () => void run("yes", "set_pays", { pays: pays.map((p) => ({ id: p.id, name: p.name, amount: p.amount_cents / 100, frequency: p.frequency, next: p.next })) }, "Good to know")], ["Change", go.pays]);
      case "leftover":
        return asks(n, ["Save it", () => void run("yes", "leftover", { save: true })], ["Keep it", () => void run("no", "leftover", { save: false })]);
      case "sort":
        return line(n.text, go.sort);
      case "bill":
      case "stopped":
        return asks(n, ["Yes", () => void run("yes", "answer_bill", { id: n.id, yes: true })], ["No", () => void run("no", "answer_bill", { id: n.id, yes: false })]);
      case "after_cancel":
      case "price":
        return (
          <div className="flex items-center">
            <div className="min-w-0 flex-1">{line(n.text, () => go.bill(n.id!))}</div>
            <div className="mt-4">
              <IconButton label="OK, got it" icon={X} onClick={() => void run("no", "dismiss", { key: n.key }, null)} />
            </div>
          </div>
        );
    }
  const offer = (key: string, text: string, onClick: () => void) => (
    <div className="flex items-center">
      <div className="min-w-0 flex-1">{line(text, onClick)}</div>
      <div className="mt-4">
        <IconButton label="No thanks" icon={X} onClick={() => void run("no", "dismiss", { key }, null)} />
      </div>
    </div>
  );
  if (now.bring > 0 && !dismissed.includes("bring")) return offer("bring", `Bring your own ${now.bring.toLocaleString()} earlier purchase${now.bring === 1 ? "" : "s"} in too?`, go.bring);
  if (now.tidy && !dismissed.includes("tidy")) return offer("tidy", "Tidy the long list of kinds into ten?", go.tidy);
  return null;
}
