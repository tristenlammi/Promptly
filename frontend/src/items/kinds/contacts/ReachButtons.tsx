import { Mail, MessageCircle, MessageSquareText, Phone, Video, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";

import { Menu, type MenuItem } from "@/components/shared/Menu";
import type { PopoverAnchor } from "@/components/shared/Popover";

import { isTouch, useReach, wayLabel, waysToWrite, type Way } from "./reach";
import type { Contact } from "./types";

/* Message and Call: a press takes the best way, holding (or a right-click)
 * shows the others. */

export const WAY_ICON: Record<Way["how"], LucideIcon> = { promptly: MessageCircle, text: MessageSquareText, email: Mail };

const HOLD_MS = 450;

/** A button with something behind a long press. The press itself still works. */
export function HoldButton({
  onPress,
  items,
  label,
  className,
  children,
  menuLabel,
  ...rest
}: {
  onPress: () => void;
  items: MenuItem[];
  label?: string;
  menuLabel: string;
  className?: string;
  children: ReactNode;
  disabled?: boolean;
  "data-first"?: "";
  "data-testid"?: string;
}) {
  const [anchor, setAnchor] = useState<PopoverAnchor>(null);
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const timer = useRef(0);
  const held = useRef(false);
  const show = () => {
    if (!items.length) return;
    held.current = true;
    setAnchor(btn.current);
    setOpen(true);
    try {
      navigator.vibrate?.(8);
    } catch {
      /* not allowed */
    }
  };
  const stop = () => window.clearTimeout(timer.current);
  useEffect(() => stop, []);
  return (
    <>
      <button
        ref={btn}
        type="button"
        aria-label={label}
        title={items.length > 1 ? "Hold for other ways" : undefined}
        className={className}
        onPointerDown={(e: PointerEvent) => {
          held.current = false;
          stop();
          if (e.button === 0) timer.current = window.setTimeout(show, HOLD_MS);
        }}
        onPointerUp={stop}
        onPointerLeave={stop}
        onPointerCancel={stop}
        onContextMenu={(e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          stop();
          if (!open) show();
        }}
        onClick={(e) => {
          e.stopPropagation();
          // The press that opened the menu isn't also a tap.
          if (held.current) held.current = false;
          else onPress();
        }}
        {...rest}
      >
        {children}
      </button>
      <Menu open={open} onClose={() => setOpen(false)} anchor={anchor} label={menuLabel} items={items} />
    </>
  );
}

export function useWays(c: Contact, account: string | null) {
  const reach = useReach();
  const ways = useMemo(() => waysToWrite(c, account, isTouch()), [c, account]);
  const items: MenuItem[] = ways.map((w) => ({ id: `${w.how}${w.to}`, icon: WAY_ICON[w.how], label: wayLabel(w), onSelect: () => reach.write(w) }));
  return { reach, ways, items };
}

/** "Message" on a line of the list. */
export function MessageButton({ c, name, account, className = "ui-ib", children }: { c: Contact; name: string; account: string | null; className?: string; children?: ReactNode }) {
  const { reach, ways, items } = useWays(c, account);
  if (!ways.length) return null;
  return (
    <HoldButton label={`Message ${name}`} menuLabel={`Ways to write to ${name}`} items={items} onPress={() => reach.write(ways[0])} className={className}>
      {children ?? <MessageCircle className="h-5 w-5" />}
    </HoldButton>
  );
}

/** The phone numbers and calls there are, for Call's menu. */
export function callItems(c: Contact, account: string | null, call: (account: string | null, phone: string | null, video?: boolean) => void): MenuItem[] {
  return [
    ...(account
      ? [
          { icon: Phone, label: "Call on Promptly", onSelect: () => call(account, null) },
          { icon: Video, label: "Video call on Promptly", onSelect: () => call(account, null, true) },
        ]
      : []),
    ...c.phones.filter((p) => p.value.trim() && !/fax|pager/i.test(p.label)).map((p, i) => ({ id: `t${i}`, icon: Phone, label: `Call ${p.value}`, onSelect: () => call(null, p.value) })),
  ];
}
