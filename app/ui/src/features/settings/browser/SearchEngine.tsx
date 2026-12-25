import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button, Input, Select } from "@/components/ui";
import { getShell, shellError, type PpSearch } from "@/lib/shell";
import { Row } from "../ui";

/** Where the browser looks for words. One choice for every profile, and for private windows. */
export function SearchEngine() {
  const [now, setNow] = useState<PpSearch | null>(null);
  const [own, setOwn] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const ask = useCallback(async (to?: string) => {
    try {
      const r = (await getShell()?.web?.("search", to === undefined ? undefined : { text: to })) as PpSearch | null | undefined;
      if (!r?.list) return;
      setNow(r);
      setText(r.own);
      setOwn(r.engine === "own");
      setError("");
    } catch (e) {
      setError(shellError(e));
    }
  }, []);
  useEffect(() => void ask(), [ask]);
  if (!now) return null;
  const choose = (id: string) => {
    setError("");
    if (id !== "own") return void ask(id);
    setOwn(true);
    // The one from before is used again at once.
    if (now.own) void ask(now.own);
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    void ask(text);
  };
  return (
    <>
      <Row label="Search engine" hint="For what you type in the address box or on the start page, and for Search on text you select. The same in every profile.">
        <Select aria-label="Search engine" value={own ? "own" : now.engine} onChange={choose} options={[...now.list.map((e) => ({ value: e.id, label: e.name })), { value: "own", label: "Another one" }]} className="w-40" />
      </Row>
      {own ? (
        <form onSubmit={save} className="border-b border-border-subtle py-3">
          <label htmlFor="own-search" className="block text-sm text-fg">
            Its address, with %s where the words go
          </label>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Input id="own-search" placeholder="https://search.example.org/search?q=%s" value={text} onChange={(e) => setText(e.target.value)} className="min-w-0 flex-1" />
            <Button type="submit" disabled={!text.trim() || (now.engine === "own" && text === now.own)}>
              Use it
            </Button>
          </div>
          {now.engine === "own" ? null : <p className="mt-2 text-xs text-fg-subtle">Until then, {now.list.find((e) => e.id === now.engine)?.name} is used.</p>}
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger-text">
          {error}
        </p>
      ) : null}
    </>
  );
}
