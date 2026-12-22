import { useEffect, useState } from "react";
import { Spinner } from "@/components/ui";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import type { FileDiff, WorkspaceRef } from "@/protocol";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|ico|avif|svg)$/i;

export function isImagePath(path: string): boolean {
  return IMAGE_EXT.test(path);
}

/**
 * A picture that changed, as it is in the folder now. The earlier version cannot be read
 * (`files.read` reads only the folder as it is), so the panel says so instead of guessing.
 */
export function ImageView({ file, workspace, nowIsAfter }: { file: FileDiff; workspace: WorkspaceRef; nowIsAfter: boolean }) {
  const [state, setState] = useState<{ src: string | null; error: string | null; loading: boolean }>({ src: null, error: null, loading: true });
  const deleted = file.change === "deleted";

  useEffect(() => {
    if (deleted) return;
    let cancelled = false;
    call("files.read", { workspace, path: file.path })
      .then((r) => {
        if (cancelled) return;
        if (r.data_base64 && r.mime) setState({ src: `data:${r.mime};base64,${r.data_base64}`, error: null, loading: false });
        else setState({ src: null, error: "This picture can't be shown here.", loading: false });
      })
      .catch((e) => !cancelled && setState({ src: null, error: errorMessage(e), loading: false }));
    return () => {
      cancelled = true;
    };
  }, [deleted, workspace, file.path]);

  return (
    <div className="flex flex-col gap-2 px-3 py-2 font-sans text-xs text-fg-muted">
      {deleted ? (
        <p>The picture was deleted.</p>
      ) : state.loading ? (
        <Spinner />
      ) : state.src ? (
        <figure className="flex flex-col items-start gap-1">
          <figcaption>{nowIsAfter ? "After" : "As it is now (it may have changed since)"}</figcaption>
          <img
            src={state.src}
            alt={file.path}
            className="max-h-64 max-w-full rounded-md border border-border bg-[repeating-conic-gradient(var(--color-subtle)_0_25%,transparent_0_50%)] bg-[length:16px_16px] object-contain"
          />
        </figure>
      ) : (
        <p>{state.error}</p>
      )}
      {file.change !== "added" ? <p className="text-fg-subtle">The earlier version of a picture can't be shown yet.</p> : null}
    </div>
  );
}
