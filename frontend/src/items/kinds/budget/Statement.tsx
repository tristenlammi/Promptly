import { useQuery } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { Field, Select, TextInput } from "@/components/shared/Field";
import { ToggleRow } from "@/components/shared/Toggle";

import { budgetApi } from "./api";
import type { H } from "./common";
import { guess, parseCsv, readRows, sure, type DateFmt, type Mapping } from "./csv";
import { money } from "./logic";
import { sayDay } from "./Spending";
import { failed, sayIt } from "./useBudget";

const NEW = "__new";

/** Choose the file, see what's new, add it. It asks which column is what
 *  only when it can't tell. */
export function Statement({ open, onClose, item, today }: { open: boolean; onClose: () => void; item: H; today: string }) {
  const cur = item.data.settings.currency;
  const file = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [rows, setRows] = useState<string[][]>([]);
  const [header, setHeader] = useState(true);
  const [map, setMap] = useState<Mapping | null>(null);
  const [fmt, setFmt] = useState<DateFmt>("dmy");
  const [flip, setFlip] = useState(false);
  const [asks, setAsks] = useState(false);
  const [allPlus, setAllPlus] = useState(false);
  const [account, setAccount] = useState(NEW);
  const [accountName, setAccountName] = useState("");
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState("");
  const accounts = item.data.accounts.filter((a) => !a.archived && a.source !== "up");

  useEffect(() => {
    if (!open) return;
    setRows([]);
    setMap(null);
    setWhy("");
    setFlip(false);
  }, [open]);

  const load = async (f: File) => {
    setWhy("");
    if (f.size > 15 * 1024 * 1024) return setWhy("That file is too big for a statement.");
    if (/\.(pdf|xlsx?|numbers)$/i.test(f.name)) return setWhy("It needs the kind of file called CSV. Your bank's website offers it where you download a statement.");
    const got = parseCsv(await f.text());
    if (got.length < 1) return setWhy("There's nothing in that file.");
    const g = guess(got);
    const read = readRows(g.header ? got.slice(1) : got, g.map, g.fmt, false);
    // A card statement often has what you spent without a minus.
    const plus = g.map.amount >= 0 && read.ok.length > 2 && read.ok.every((r) => r.amount > 0);
    setRows(got);
    setHeader(g.header);
    setMap(g.map);
    setFmt(g.fmt);
    setFlip(plus);
    setAllPlus(plus);
    setAsks(!sure(g.map, read));
    setName(f.name);
    setAccount(accounts[0]?.id ?? NEW);
    setAccountName(f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 60) || "My bank");
  };

  const body = useMemo(() => (header ? rows.slice(1) : rows), [header, rows]);
  const got = useMemo(() => (map ? readRows(body, map, fmt, flip) : { ok: [], bad: 0 }), [body, flip, fmt, map]);
  const fresh = account === NEW;
  const { data: look } = useQuery({
    queryKey: ["budget", item.fileId, "statement", name, rows.length, account, map, fmt, flip, header, item.revision],
    queryFn: async () => {
      let n = 0;
      let here = 0;
      for (let i = 0; i < got.ok.length; i += 5000) {
        const r = await budgetApi.statement(item.fileId, account, got.ok.slice(i, i + 5000));
        n += r.new;
        here += r.here;
      }
      return { new: n, here };
    },
    enabled: open && got.ok.length > 0 && !fresh,
  });
  const count = fresh ? { new: got.ok.length, here: 0 } : look;

  const add = async () => {
    setBusy(true);
    try {
      let id = account;
      if (fresh) id = (await item.runAction<{ id: string }>("add_account", { name: accountName.trim() || "My bank", type: "transactional" })).result.id;
      let added = 0;
      for (let i = 0; i < got.ok.length; i += 5000) added += (await item.runAction<{ imported: number }>("import_transactions", { account_id: id, rows: got.ok.slice(i, i + 5000) })).result.imported;
      sayIt(added ? `${added.toLocaleString()} added` : "Nothing new in it");
      onClose();
    } catch (e) {
      failed(e, "That didn't work. Nothing was added twice, so you can try again.");
    } finally {
      setBusy(false);
    }
  };

  const names = header ? (rows[0] ?? []) : (rows[0] ?? []).map((_, i) => `Column ${i + 1}`);
  const col = (key: keyof Mapping, label: string) =>
    map && (
      <Field label={label}>
        <Select value={map[key]} onChange={(e) => setMap({ ...map, [key]: Number(e.target.value) })}>
          <option value={-1}>None</option>
          {names.map((h, i) => (
            <option key={i} value={i}>
              {h || `Column ${i + 1}`}
              {body[0]?.[i] ? ` (${body[0][i].slice(0, 18)})` : ""}
            </option>
          ))}
        </Select>
      </Field>
    );

  return (
    <Dialog
      open={open}
      onClose={() => !busy && onClose()}
      title="Add a bank statement"
      widthClass="max-w-[460px]"
      footer={
        rows.length > 0 && (
          <>
            <Button variant="ghost" className="mr-auto" disabled={busy} onClick={() => setRows([])}>
              Another file
            </Button>
            <Button variant="primary" loading={busy} disabled={!got.ok.length || !count || (count.new === 0 && !fresh)} onClick={() => void add()}>
              Add them
            </Button>
          </>
        )
      }
    >
      <input
        ref={file}
        type="file"
        accept=".csv,.tsv,.txt,text/csv"
        hidden
        aria-label="Bank statement"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void load(f);
        }}
      />
      {!rows.length ? (
        <div className="flex flex-col items-center gap-4 py-5 text-center">
          <FileText aria-hidden className="h-9 w-9 text-[var(--text-muted)]" strokeWidth={1.5} />
          <p className="bu-say max-w-[320px]">Download it from your bank's website, then choose it here. It stays on your own server.</p>
          {why && (
            <p role="alert" className="max-w-[320px] text-[15px]">
              {why}
            </p>
          )}
          <Button variant="primary" onClick={() => file.current?.click()}>
            Choose the file
          </Button>
        </div>
      ) : (
        <div className="motion-rise-in flex flex-col gap-4">
          <div>
            <p className="bu-big">{count ? `${count.new.toLocaleString()} new` : "Looking"}</p>
            <p className="bu-say">
              {count && count.here > 0 ? `${count.here.toLocaleString()} ${count.here === 1 ? "was" : "were"} already here` : name}
              {got.bad > 0 && !asks && `. ${got.bad} ${got.bad === 1 ? "line" : "lines"} couldn't be read`}
            </p>
          </div>
          {asks && (
            <div className="flex flex-col gap-3">
              <p className="text-[15px]">I can't quite tell which part is what. Can you help?</p>
              <div className="grid grid-cols-2 gap-3">
                {col("date", "The day")}
                {col("description", "The shop")}
                {col("amount", "The amount")}
                {map && map.amount < 0 && col("debit", "Money out")}
                {map && map.amount < 0 && col("credit", "Money in")}
                <Field label="Days look like">
                  <Select value={fmt} onChange={(e) => setFmt(e.target.value as DateFmt)}>
                    <option value="dmy">31/12/2026</option>
                    <option value="mdy">12/31/2026</option>
                    <option value="ymd">2026-12-31</option>
                  </Select>
                </Field>
              </div>
              <ToggleRow title="The first line is the names" checked={header} onChange={setHeader} />
            </div>
          )}
          {(allPlus || asks) && (
            <div className="ui-list">
              <ToggleRow title="These are things you spent" detail="Off when it's money that came in" checked={flip} onChange={setFlip} />
            </div>
          )}
          <div>
            {got.ok.slice(0, 5).map((r, i) => (
              <p key={i} className="flex min-h-[44px] items-center justify-between gap-3 text-[15px]">
                <span className="min-w-0">
                  <span className="block truncate">{r.payee || r.description || "Purchase"}</span>
                  <span className="block text-[13.5px] text-[var(--text-muted)]">{sayDay(r.date, today)}</span>
                </span>
                <span className={r.amount > 0 ? "text-[var(--success-ink)]" : undefined}>{money(Math.abs(Math.round(r.amount * 100)), cur, { sign: r.amount > 0 })}</span>
              </p>
            ))}
            {got.ok.length > 5 && <p className="bu-say">and {(got.ok.length - 5).toLocaleString()} more</p>}
          </div>
          <Field label="Which account is it?" hint="The same one each time, so nothing is added twice.">
            <Select value={account} onChange={(e) => setAccount(e.target.value)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
              <option value={NEW}>A new one</option>
            </Select>
          </Field>
          {fresh && <TextInput aria-label="The account's name" value={accountName} maxLength={80} onChange={(e) => setAccountName(e.target.value)} />}
        </div>
      )}
    </Dialog>
  );
}
