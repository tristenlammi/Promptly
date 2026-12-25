import { useState } from "react";
import { Button, Checkbox, Dialog, Select, toast } from "@/components/ui";
import { shellError } from "@/lib/shell";
import { useWebStore } from "../store";
import { history } from "./api";
import { useHistory } from "./open";

const HOUR = 3_600_000;
const RANGES = [
  { value: "1", label: "The last hour" },
  { value: "24", label: "The last 24 hours" },
  { value: "168", label: "The last 7 days" },
  { value: "672", label: "The last 4 weeks" },
  { value: "all", label: "All time" },
];

/** "Clear browsing data". What each line says will happen is what `web/history/clear.rs` does. */
export function ClearData() {
  const open = useHistory((s) => s.clearing);
  return open ? <Ask /> : null;
}

function Ask() {
  const [range, setRange] = useState("1");
  const [what, setWhat] = useState({ history: true, cookies: false, cache: true, downloads: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const all = range === "all";
  const profile = useWebStore((s) => s.state?.profile);
  const here = profile?.list.find((p) => p.no === profile.now)?.name;
  const close = () => useHistory.setState({ clearing: false });
  const clear = async () => {
    setBusy(true);
    setError("");
    try {
      await history({ do: "clear", since: all ? 0 : Date.now() - Number(range) * HOUR, ...what });
      useHistory.setState((s) => ({ clearing: false, cleared: s.cleared + 1 }));
      toast.success("Cleared");
    } catch (e) {
      setError(shellError(e));
      setBusy(false);
    }
  };
  const box = (key: keyof typeof what, label: string, description: string) => <Checkbox checked={what[key]} onChange={(on) => setWhat({ ...what, [key]: on })} label={label} description={description} />;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && close()}
      title="Clear browsing data"
      description={`${here ? `Only in "${here}", the profile you are in. ` : ""}This cannot be undone. Your bookmarks, your passwords and your Promptly are not touched.`}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button variant="danger" loading={busy} disabled={!Object.values(what).some(Boolean)} onClick={() => void clear()}>
            Clear
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 pb-2">
        <Select aria-label="From when" value={range} onChange={setRange} options={RANGES} className="w-full" />
        {box("history", "History", "The pages you visited, and closed tabs you could open again.")}
        {box("cookies", "Cookies and site data", all ? "Signs you out of the websites you are signed in to." : "Can sign you out of websites you used in that time.")}
        {box("cache", "Saved copies of pages and pictures", "Pages can be a little slower the next time you open them.")}
        {box("downloads", "List of downloads", "The whole list. The files stay where they are.")}
        {error ? (
          <p role="alert" className="text-sm text-danger-text">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
