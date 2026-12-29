import { Dialog, type DialogProps } from "./Dialog";

/** The older name of ``Dialog``, for the screens that lay menus of their own
 *  over it. New screens use ``Dialog``. */
export function Modal({ layer = "normal", ...props }: Omit<DialogProps, "layer"> & { layer?: "normal" | "top" }) {
  return <Dialog {...props} layer={layer === "top" ? "top" : "low"} />;
}
