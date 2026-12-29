/** Shared look of DropdownMenu and ContextMenu. Above everything a menu can be opened on, such as
 *  the browser's bookmark folders (62), and what is dragged (70) above them. */
export const menuContent = "ui-pop z-[65] min-w-[190px] max-h-[80vh] overflow-x-hidden overflow-y-auto p-1 text-base animate-pop-in";

export const menuItem =
  "relative flex min-h-[32px] cursor-default select-none items-center gap-2.5 rounded-btn px-2.5 py-1 text-base leading-5 outline-none " +
  "data-[highlighted]:bg-hover data-[state=open]:bg-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-40 " +
  "[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-fg-muted";

export const menuItemDanger = "text-danger-text [&_svg]:!text-danger-text";

export const menuSeparator = "mx-2.5 my-1 h-px bg-border-subtle";

export const menuLabel = "px-2.5 pb-1 pt-2 text-xs font-semibold text-fg-muted";
