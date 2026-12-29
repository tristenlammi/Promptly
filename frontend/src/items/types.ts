import type { ComponentType, ReactNode } from "react";

import type { MenuItem } from "@/components/shared/Menu";

import type { ItemDoc } from "./api";
import type { ItemHandle } from "./useItem";

/**
 * What an item kind's frontend exports (``src/items/kinds/<kind>/index.tsx``,
 * ``export default`` an {@link ItemModule}). The registry finds it on its own.
 *
 * The shell (``ItemShell``) owns the chrome — the shared ``PageHeader`` with its
 * name, its parts in one grey switch, Ask, the main action and the menu
 * (share, versions, download) — and renders the module's **tabs**. Each tab gets the live item handle.
 */
export interface ItemModule<T = any> {
  kind: string;
  /** Tabs, in order. The first is where the item opens. 2–5 on a phone. */
  tabs: ItemTab<T>[];
  /** The view draws its own top (``PageHeader`` or ``TopNav``): the shell keeps
   *  only what lies around it, and hands over its menu in ``shell``. */
  bare?: boolean;
  /** A lucide icon for Files / the Store, when the name in the spec isn't
   *  one the shared icon map knows. */
  icon?: ComponentType<{ className?: string; style?: React.CSSProperties }>;
  /** An optional quick action in the header ("Start workout", "Add expense").
   *  ``nav`` switches tab / asks the assistant; to open a view's own sheet,
   *  switch to the tab and have the view read a ``?do=`` param or listen
   *  for an event. ``nav.tab`` is the part that is open: each part may have
   *  its own. On a phone the views draw their own ``Fab``. */
  primaryAction?: (h: ItemHandle<T>, nav: ItemNav) => { label: string; icon?: ComponentType<{ className?: string }> | ReactNode; onClick: () => void } | null;
  /** The app's own rows, above Share and the rest in the menu at the top. */
  more?: (h: ItemHandle<T>, nav: ItemNav) => MenuItem[];
  /** How full the file is by the app's own limit (0–1), when it reaches that
   *  before it's too large: the page then offers to archive older data. */
  filled?: (data: T) => number;
  /** Extra, kind-specific setup the first time a new file opens (a goal
   *  picker…) — shown full-screen instead of the tabs while it returns true. */
  needsOnboarding?: (data: T) => boolean;
  Onboarding?: ComponentType<ItemViewProps<T>>;
}

export interface ItemNav {
  goTo: (tabId: string) => void;
  ask: (prompt: string, opts?: { send?: boolean }) => void;
  tab: string;
}

export interface ItemTab<T = any> {
  id: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  /** Not one of the parts in the switch: a row in the menu (Settings). */
  inMenu?: boolean;
  View: ComponentType<ItemViewProps<T>>;
}

export interface ItemViewProps<T = any> {
  item: ItemHandle<T>;
  /** True below 768px: lay out for one hand. */
  isPhone: boolean;
  /** Ask the AI panel something (opens it on a phone). */
  /** Ask the AI panel something (opens it on a phone). ``{ send: false }``
   *  only puts the text in the box ("We played …") for the person to finish. */
  ask: (prompt: string, opts?: { send?: boolean }) => void;
  /** Switch to another of this item's tabs. */
  goTo: (tabId: string) => void;
  doc: ItemDoc<T>;
  /** For a ``bare`` view: what the shell's header would have had. */
  shell?: { menu: MenuItem[]; asking: boolean; toggleAsk: () => void };
}
