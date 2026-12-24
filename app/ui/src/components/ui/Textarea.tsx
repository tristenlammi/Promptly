import { useLayoutEffect, useRef, type ComponentProps, type Ref } from "react";
import { cn } from "@/lib/cn";
import { fieldClasses } from "./Input";

export interface TextareaProps extends ComponentProps<"textarea"> {
  /** Grow with the text, between `minRows` and `maxRows` (then scroll). Default on. */
  autoGrow?: boolean;
  minRows?: number;
  maxRows?: number;
  /** Drop the border and background (for a composer that draws its own box). */
  bare?: boolean;
}

function setRef<T>(ref: Ref<T> | undefined, value: T) {
  if (typeof ref === "function") ref(value);
  else if (ref) (ref as { current: T }).current = value;
}

/** A multi-line text field that grows as it fills. */
export function Textarea({
  autoGrow = true,
  minRows = 2,
  maxRows = 12,
  bare = false,
  className,
  ref,
  value,
  onInput,
  ...rest
}: TextareaProps) {
  const inner = useRef<HTMLTextAreaElement | null>(null);

  const resize = () => {
    const el = inner.current;
    if (!el || !autoGrow) return;
    const cs = getComputedStyle(el);
    const line = parseFloat(cs.lineHeight) || 20;
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const border = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    // It is made small for a moment to see how high the text is. What it is in keeps its height
    // meanwhile: otherwise a list above gets longer and slips, by a pixel, at every key.
    const around = el.parentElement;
    const kept = around?.style.height ?? "";
    if (around) around.style.height = getComputedStyle(around).height;
    el.style.height = "auto";
    const min = minRows * line + pad + border;
    const max = maxRows * line + pad + border;
    const want = el.scrollHeight + border;
    if (around) around.style.height = kept;
    el.style.height = `${Math.min(max, Math.max(min, want))}px`;
    el.style.overflowY = want > max ? "auto" : "hidden";
  };

  useLayoutEffect(resize, [value, autoGrow, minRows, maxRows]);

  return (
    <textarea
      ref={(el) => {
        inner.current = el;
        setRef(ref, el);
      }}
      rows={minRows}
      value={value}
      onInput={(e) => {
        resize();
        onInput?.(e);
      }}
      className={cn(
        bare
          ? "w-full resize-none bg-transparent text-fg placeholder:text-fg-subtle focus-visible:outline-none"
          : cn(fieldClasses, "resize-none px-2 py-1.5"),
        "text-base leading-5",
        className,
      )}
      {...rest}
    />
  );
}
