import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";

import { ShareInvitesPanel } from "@/components/chat/ShareInvitesPanel";
import { FeedbackModal } from "@/components/feedback/FeedbackModal";
import { FolderEditModal } from "@/components/layout/FolderEditModal";

import { AppColourDialog } from "./AppColour";
import { useFrame, type FrameDialog } from "./dockState";
import { NewsDialog } from "./News";

const KNOWN: FrameDialog[] = ["inbox", "invites", "feedback", "newfolder"];

/**
 * What can be opened from anywhere: what's new, invites, feedback, a new chat
 * folder. A page that can't run this app's code (Passwords) and old links ask
 * for them, and for all apps, with ``?sidebar=…``.
 */
export function FrameDialogs() {
  const dialog = useFrame((s) => s.dialog);
  const show = useFrame((s) => s.show);
  const panel = useFrame((s) => s.open);
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    const what = params.get("sidebar");
    if (!what) return;
    const next = new URLSearchParams(params);
    next.delete("sidebar");
    setParams(next, { replace: true });
    if (what === "apps") panel("apps");
    else if (KNOWN.includes(what as FrameDialog)) show(what as FrameDialog);
  }, [params, setParams, show, panel]);

  const close = () => show(null);
  return (
    <>
      <NewsDialog open={dialog === "inbox"} onClose={close} />
      <ShareInvitesPanel open={dialog === "invites"} onClose={close} />
      <FolderEditModal open={dialog === "newfolder"} folder={null} onClose={close} />
      <AppColourDialog />
      {dialog === "feedback" && <FeedbackModal onClose={close} />}
    </>
  );
}
