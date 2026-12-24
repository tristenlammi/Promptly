import { setInAppOpener } from "@/lib/openLink";
import { openInPreview, registerPreviewCommands } from "./commands";

/*
 * FEATURE SLOT: preview. A frame for the app the agent is building, on a local address only.
 * See ./PreviewPanel.tsx; ./url.ts decides which addresses are allowed.
 */

registerPreviewCommands();
setInAppOpener(openInPreview);

export { BehindPreviews, PreviewPanel } from "./PreviewPanel";
