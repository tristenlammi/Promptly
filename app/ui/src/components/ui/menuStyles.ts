/** Shared look of DropdownMenu and ContextMenu. Above everything a menu can be opened on, such as
 *  the browser's bookmark folders (62), and what is dragged (70) above them. */
export const menuContent =
  "z-[65] min-w-[180px] max-h-[80vh] overflow-x-hidden overflow-y-auto rounded-lg border border-border bg-overlay p-1 text-sm text-fg shadow-lg animate-pop-in";

export const menuItem =
  "relative flex h-7 cursor-default select-none items-center gap-2 rounded-sm px-2 outline-none " +
  "data-[highlighted]:bg-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-45 " +
  "[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-fg-subtle";

export const menuItemDanger = "text-danger-text [&_svg]:!text-danger-text";

export const menuSeparator = "-mx-1 my-1 h-px bg-border-subtle";

export const menuLabel = "px-2 pb-1 pt-1.5 text-2xs font-semibold uppercase tracking-wider text-fg-subtle";
