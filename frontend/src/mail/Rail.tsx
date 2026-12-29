import { ChevronDown, PencilLine, Plus, Settings, Tags } from "lucide-react";
import { useState, type MouseEvent as ReactMouseEvent } from "react";

import { BoardButton } from "@/components/frame/BoardButton";
import { MenuButton } from "@/components/shared/Menu";
import { Segmented } from "@/components/shared/Segmented";

import type { MailAccount, MailLabel } from "./api";
import { labelRows, labelsInside, readFolded, saveFolded, unfolded } from "./labelTree";
import { CAN_LAND, PLACES, type Role, type View } from "./places";

const ALL = "all";

/** Which mailbox: a switch for a few, a list for more. Nothing with only one. */
export function Boxes({ accounts, current, onPick, asLine = false }: { accounts: MailAccount[]; current?: string; onPick: (id: string | undefined) => void; asLine?: boolean }) {
  if (accounts.length < 2) return null;
  const chosen = accounts.find((a) => a.id === current);
  const all = accounts.length === 2 ? "Both" : "All";
  // Names that don't fit beside each other get the list, where they do.
  if (!asLine && accounts.length <= 3 && accounts.reduce((n, a) => n + a.short.length, 0) <= 17) {
    return (
      <Segmented
        label="Mailbox"
        className="em-boxes"
        value={current ?? ALL}
        onChange={(v) => onPick(v === ALL ? undefined : v)}
        options={[{ value: ALL, label: <span>{all}</span>, name: "All mailboxes" }, ...accounts.map((a) => ({ value: a.id, label: <span>{a.short}</span>, name: a.short === a.email ? a.email : `${a.short}, ${a.email}` }))]}
      />
    );
  }
  return (
    <MenuButton
      label="Mailbox"
      placement={asLine ? "bottom-end" : "bottom-start"}
      className={asLine ? "em-boxname" : "em-pl em-boxpick"}
      items={[
        { label: "All mailboxes", checked: !current, onSelect: () => onPick(undefined) },
        ...accounts.map((a) => ({ label: a.short, checked: a.id === current, onSelect: () => onPick(a.id) })),
      ]}
    >
      {!asLine && <i aria-hidden style={{ background: chosen?.color ?? "var(--highlight)" }} />}
      <span>{chosen ? chosen.short : asLine ? `${all} mailboxes` : "All mailboxes"}</span><ChevronDown size={16} aria-hidden />
    </MenuButton>
  );
}

export interface PlacesProps {
  view: View;
  accounts: MailAccount[];
  labels: MailLabel[];
  counts: Partial<Record<Role, number>>;
  onRole: (role: Role) => void;
  onLabel: (id: string) => void;
  onBox: (id: string | undefined) => void;
  onLabels: () => void;
  onSettings: () => void;
  onPlaceMenu: (e: ReactMouseEvent, place: { role?: Role; labels?: string[] }) => void;
  /** Something is being dragged, and what it's over. */
  dragging?: boolean;
  hover?: string | null;
}

/** Everywhere your mail can be. The column on a computer, a sheet on a phone. */
export function Places({ view, accounts, labels, counts, onRole, onLabel, onBox, onLabels, onSettings, onPlaceMenu, dragging = false, hover = null }: PlacesProps) {
  const [folded, setFolded] = useState(readFolded);
  // Somewhere an email can land: not where it already is.
  const lands = (id: string, name: string, colour?: string) => {
    const here = view.label ? id === `label:${view.label}` : id === `role:${view.role}`;
    return { "data-over": hover === id || undefined, ...(dragging && !here ? { "data-mail-drop": id, "data-mail-drop-name": name, "data-mail-drop-colour": colour } : {}) };
  };
  const fold = (key: string) => {
    const next = new Set(folded);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setFolded(next);
    saveFolded(next);
  };
  return (
    <>
      <Boxes accounts={accounts} current={view.account} onPick={onBox} />
      {PLACES.map(({ role, label, icon: Icon }) => {
        const can = CAN_LAND.has(role);
        return (
          <button
            key={role}
            type="button"
            className="em-pl"
            aria-current={!view.label && view.role === role ? "page" : undefined}
            data-off={(dragging && !can) || undefined}
            onClick={() => onRole(role)}
            onContextMenu={(e) => onPlaceMenu(e, { role })}
            {...(can ? lands(`role:${role}`, role === "snoozed" ? "Later" : label) : {})}
          >
            <Icon aria-hidden /><span>{label}</span>{!!counts[role] && <em>{counts[role]}</em>}
          </button>
        );
      })}
      <div className="em-rule" />
      {/* Dragging an email opens everything, so any label can take it. */}
      {unfolded(labelRows(labels), dragging ? new Set() : folded).map((r) => {
        const l = r.label;
        const key = r.path.toLowerCase();
        const shut = folded.has(key) && !dragging;
        const count = shut ? r.unreadInside : (l?.unread ?? 0);
        const inside = () => labelsInside(labels, r.path).map((x) => x.id);
        const style = r.depth ? { paddingLeft: 12 + r.depth * 16 } : undefined;
        return (
          <div key={r.path} className="relative">
            {l ? (
              <button type="button" className="em-pl" data-more={r.hasChildren || undefined} style={style} aria-current={view.label === l.id ? "page" : undefined} aria-label={count ? `${l.name}, ${count} unread` : l.name} title={r.depth || r.name.length > 18 ? l.name : undefined} onClick={() => onLabel(l.id)} onContextMenu={(e) => onPlaceMenu(e, { labels: [l.id, ...(shut ? inside() : [])] })} {...lands(`label:${l.id}`, l.name, l.color)}>
                <i aria-hidden style={{ background: l.color }} /><span>{r.name}</span>{count > 0 && <em>{count}</em>}
              </button>
            ) : (
              // Only a heading: there's a label inside it, but none called this.
              <div className="em-pl" data-heading data-more style={style} onContextMenu={(e) => onPlaceMenu(e, { labels: inside() })}><i aria-hidden /><span>{r.name}</span>{count > 0 && <em>{count}</em>}</div>
            )}
            {r.hasChildren && <button type="button" className="em-plfold" aria-expanded={!shut} aria-label={`${shut ? "Show" : "Hide"} labels inside ${r.path}`} onClick={() => fold(key)}><ChevronDown size={15} /></button>}
          </div>
        );
      })}
      {dragging && <div className="em-pl" data-new {...lands("new:", "A new label")}><Plus aria-hidden /><span>New label</span></div>}
      <button type="button" className="em-pl" onClick={onLabels}><Tags aria-hidden /><span>{labels.length ? "Labels and rules" : "Add a label"}</span></button>
      <button type="button" className="em-pl" onClick={onSettings}><Settings aria-hidden /><span>Mail settings</span></button>
    </>
  );
}

export function Rail({ onWrite, ...places }: PlacesProps & { onWrite: () => void }) {
  return (
    <nav className="em-rail" aria-label="Mail">
      <div className="em-railtop"><BoardButton /><h1>Mail</h1></div>
      <button type="button" className="em-write" onClick={onWrite}><PencilLine size={18} aria-hidden />Write</button>
      <div className="em-scroll em-railin" data-mail-rail-scroll><Places {...places} /></div>
    </nav>
  );
}
