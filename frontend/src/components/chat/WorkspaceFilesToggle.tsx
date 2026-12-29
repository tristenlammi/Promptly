import { useState } from "react";
import { FolderCog } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { chatApi } from "@/api/chat";
import { IconButton } from "@/components/shared/IconButton";
import { Popover } from "@/components/shared/Popover";

interface WorkspaceFilesToggleProps {
  conversationId: string;
}

/** Header control (only meaningful inside a workspace) that lets the
 *  chat's owner pick which of the workspace's pinned files *this*
 *  conversation sees. Excluding a file drops it from both the full-dump
 *  attachment set and the retrieval candidates for this chat only —
 *  siblings are unaffected. Renders nothing when the workspace has no
 *  pinned files. */
export function WorkspaceFilesToggle({
  conversationId,
}: WorkspaceFilesToggleProps) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [button, setButton] = useState<HTMLButtonElement | null>(null);

  const key = ["conversation-workspace-files", conversationId];
  const { data: files } = useQuery({
    queryKey: key,
    queryFn: () => chatApi.listConversationWorkspaceFiles(conversationId),
  });

  const toggle = useMutation({
    mutationFn: ({ fileId, excluded }: { fileId: string; excluded: boolean }) =>
      chatApi.toggleConversationWorkspaceFile(conversationId, fileId, excluded),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  // Nothing pinned → no control. (Empty array means "in a workspace but no
  // files"; undefined while loading.)
  if (!files || files.length === 0) return null;

  const activeCount = files.filter((f) => !f.excluded).length;
  const label = "Workspace files in this chat";

  return (
    <>
      <IconButton ref={setButton} label={`${label}: ${activeCount} of ${files.length}`} icon={FolderCog} active={open || activeCount < files.length} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)} />
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} placement="bottom-end" role="dialog" aria-label={label} className="w-80 p-2">
        <p className="ui-small px-2 pb-1 pt-1.5">Which of the workspace's files this chat may read</p>
        {files.map((f) => (
          <label key={f.file_id} className="ui-menu-row cursor-pointer hover:bg-[var(--hover)]">
            <input type="checkbox" checked={!f.excluded} disabled={toggle.isPending} onChange={(e) => toggle.mutate({ fileId: f.file_id, excluded: !e.target.checked })} />
            <span className="min-w-0 flex-1 truncate">{f.filename}</span>
          </label>
        ))}
      </Popover>
    </>
  );
}
