import { answerPreview } from "@/features/preview/agent";
import { getShell, shellError } from "@/lib/shell";
import type { PluginsAskedEvent } from "@/protocol";

/** Something for the person's own Promptly. Its page in the desktop app is signed in, so only
 *  the desktop app can; elsewhere another window may still answer. */
export async function onPluginsAsked({ request_id, tool, args, allowed }: PluginsAskedEvent) {
  const shell = getShell();
  if (!shell?.web) return;
  try {
    answerPreview(request_id, true, JSON.stringify(await shell.web("keep", { call: { kind: "apps", tool, args, allowed } })));
  } catch (e) {
    answerPreview(request_id, false, shellError(e));
  }
}
