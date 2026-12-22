import { toast } from "@/components/ui/Toast";

/**
 * Puts text on the clipboard, or throws. The browser's own way first; where that is refused
 * (a window without the permission, an older web view), the way that worked before it: a
 * hidden box of the text, selected and copied.
 */
export async function writeClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Fall through to the older way.
  }
  const box = document.createElement("textarea");
  box.value = text;
  box.setAttribute("readonly", "");
  box.setAttribute("aria-hidden", "true");
  box.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  document.body.appendChild(box);
  try {
    box.select();
    box.setSelectionRange(0, text.length);
    if (typeof document.execCommand !== "function" || !document.execCommand("copy")) throw new Error("The clipboard is not available.");
  } finally {
    box.remove();
    before?.focus({ preventScroll: true });
  }
}

/** Copies text to the clipboard and says so (or says it could not). Resolves true on success. */
export async function copyText(text: string, done = "Copied"): Promise<boolean> {
  try {
    await writeClipboard(text);
    toast.success(done);
    return true;
  } catch {
    toast.error("Couldn't copy", { description: "The clipboard is not available here. Select the text and copy it by hand." });
    return false;
  }
}
