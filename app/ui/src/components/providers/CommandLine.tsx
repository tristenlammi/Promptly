import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { IconButton } from "@/components/ui";
import { copyText } from "@/lib/clipboard";

/** A button that copies `text` and shows a tick for a moment. */
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <IconButton
      size="sm"
      label={label}
      icon={done ? <Check /> : <Copy />}
      onClick={() => {
        void copyText(text).then((ok) => {
          if (!ok) return;
          setDone(true);
          timer.current = setTimeout(() => setDone(false), 1500);
        });
      }}
    />
  );
}

/** A command the person can run, in a box, with a copy button. */
export function CommandLine({ command }: { command: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1 rounded-md border border-border bg-subtle py-0.5 pl-2 pr-0.5">
      <code className="min-w-0 flex-1 truncate font-mono text-xs text-fg" title={command}>
        {command}
      </code>
      <CopyButton text={command} label={`Copy command: ${command}`} />
    </div>
  );
}
