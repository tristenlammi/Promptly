import { useState } from "react";
import { importing, openImport } from "@/features/browser/importing";
import { Button, toast } from "@/components/ui";
import { Row } from "../ui";

/** Bookmarks, history and passwords coming in, and the bookmarks going out. */
export function ImportRows() {
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    if ((await importing({ do: "save" })) === true) toast.success("Your bookmarks are saved in the file");
    setSaving(false);
  };
  return (
    <>
      <Row label="Import from another browser" hint="Bookmarks, history and passwords from Chrome, Edge, Brave or Firefox, or a bookmarks file.">
        <Button onClick={openImport}>Import</Button>
      </Row>
      <Row label="Save your bookmarks to a file" hint="A file every browser can read. Anyone who has it can see your bookmarks.">
        <Button loading={saving} onClick={() => void save()}>
          Save
        </Button>
      </Row>
    </>
  );
}
