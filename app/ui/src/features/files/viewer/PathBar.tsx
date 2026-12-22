import { Copy, ExternalLink, FolderSearch, MoreHorizontal, Pencil, Search, TextCursorInput, WrapText, AppWindow } from "lucide-react";
import { Button, DropdownMenu, IconButton } from "@/components/ui";
import { baseName, parentOf } from "../paths";

interface Props {
  path: string;
  editing: boolean;
  dirty: boolean;
  saving: boolean;
  canEdit: boolean;
  /** Why editing is off, for its tooltip. */
  editHint: string;
  isText: boolean;
  wrap: boolean;
  findOpen: boolean;
  onEdit: () => void;
  onSave: () => void;
  onWrap: () => void;
  onFind: () => void;
  onGoto: () => void;
  onCopy: () => void;
  onOpen: (with_: "editor" | "file_manager" | "default") => void;
}

/** The file's path and what can be done with it. */
export function PathBar(p: Props) {
  const dir = parentOf(p.path);
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border-subtle px-2">
      <div className="flex min-w-0 flex-1 items-baseline font-mono text-xs" title={p.path}>
        {dir ? (
          <span className="min-w-0 truncate text-fg-subtle [direction:rtl] [text-align:left]">
            <bdi>{`${dir}/`}</bdi>
          </span>
        ) : null}
        <span className="shrink-0 font-medium text-fg">{baseName(p.path)}</span>
      </div>
      {p.editing ? (
        <Button size="sm" variant="primary" disabled={!p.dirty} loading={p.saving} onClick={p.onSave}>
          Save
        </Button>
      ) : null}
      <IconButton
        size="sm"
        label={p.editing ? "Stop editing" : p.canEdit ? "Edit this file" : p.editHint}
        icon={<Pencil />}
        active={p.editing}
        disabled={!p.canEdit && !p.editing}
        onClick={p.onEdit}
      />
      {p.isText && !p.editing ? (
        <>
          <IconButton size="sm" label={p.wrap ? "Don't wrap lines" : "Wrap lines"} icon={<WrapText />} active={p.wrap} onClick={p.onWrap} />
          <IconButton size="sm" label="Find in file" shortcut="files.find" icon={<Search />} active={p.findOpen} onClick={p.onFind} />
        </>
      ) : null}
      <IconButton size="sm" label="Copy path" icon={<Copy />} onClick={p.onCopy} />
      <IconButton size="sm" label="Open in editor" icon={<ExternalLink />} onClick={() => p.onOpen("editor")} />
      <DropdownMenu
        trigger={<IconButton size="sm" label="More actions" icon={<MoreHorizontal />} />}
        items={[
          ...(p.isText ? [{ label: "Go to line…", icon: <TextCursorInput />, chord: "mod+g", onSelect: p.onGoto }] : []),
          { label: "Reveal in file manager", icon: <FolderSearch />, onSelect: () => p.onOpen("file_manager") },
          { label: "Open with default program", icon: <AppWindow />, onSelect: () => p.onOpen("default") },
        ]}
      />
    </div>
  );
}
