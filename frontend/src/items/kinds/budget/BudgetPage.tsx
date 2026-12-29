import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, CalendarClock, ChartNoAxesColumn, ChartPie, FileText, ListChecks, PiggyBank, Settings2, Sparkles, SlidersHorizontal, UsersRound } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { useAskPage } from "@/components/ask/context";
import { ActionCard } from "@/components/shared/ActionCard";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { IconButton } from "@/components/shared/IconButton";
import type { MenuItem } from "@/components/shared/Menu";
import { PageHeader } from "@/components/shared/PageHeader";
import { useBottomBarInset } from "@/components/shared/ToastViewport";
import { People } from "@/components/shared/People";
import { UserAvatar } from "@/components/shared/UserAvatar";
import type { ItemViewProps } from "@/items/types";
import { todayISO, useWidth } from "@/items/ui";
import { useAskedSettings } from "@/settings/asked";

import { budgetApi, type SumLine } from "./api";
import { askBudget } from "./ask";
import { BillSheet, Bills } from "./Bills";
import { Box } from "./Box";
import { Charts } from "./Charts";
import type { H } from "./common";
import { House } from "./House";
import { csvOf } from "./csv";
import { Months } from "./Months";
import { normalizeData } from "./normalize";
import { NudgeLine } from "./Nudges";
import "./page.css";
import { ArchiveSheet, PaySheet, Preferences, UpSheet } from "./Preferences";
import { Purchase, ReceiptSheet, Sorter } from "./Purchase";
import { Purchases } from "./Purchases";
import { GoalSheet, Savings } from "./Savings";
import { SettingsSheet } from "./Settings";
import { SetUp } from "./SetUp";
import { Spending } from "./Spending";
import { Statement } from "./Statement";
import { TheNumber } from "./TheNumber";
import { Tidy } from "./Tidy";
import { TxnSheet } from "./TxnSheet";
import type { BudgetData, Txn } from "./types";
import { sayIt, useBudget, useNow } from "./useBudget";
import { Went } from "./Went";

type Place = "bills" | "went" | "savings";
type Whole = "all" | "charts" | "months";
type Sheet = "house" | "settings" | "pays" | "up" | "tidy" | "old" | "archive" | "statement";
const PLACES: { id: Place; name: string; icon: typeof PiggyBank }[] = [
  { id: "bills", name: "Bills", icon: CalendarClock },
  { id: "went", name: "Where it went", icon: ChartPie },
  { id: "savings", name: "Savings", icon: PiggyBank },
];
/** Addresses from before there was one page. */
const OLD_TABS: Record<string, Place | Whole> = { transactions: "all", subscriptions: "bills", budget: "months", overview: "charts" };

/**
 * Budget: what's free to spend until payday, a box to say what you spent, and
 * what was spent. Bills, where it went and savings open beside it (or over it,
 * on a phone); everything else is behind the menu. The number and its sum come
 * from the server (`/now`), here and everywhere else.
 */
export function BudgetPage({ item: raw, isPhone, ask, doc, shell }: ItemViewProps<BudgetData>) {
  // Purchases are stored slim; the page reads them with every field there.
  const data = useMemo(() => normalizeData(raw.data), [raw.data]);
  const item = useMemo<H>(() => (data === raw.data ? raw : { ...raw, data }), [data, raw]);
  const now = useNow(item);
  const tools = useBudget(item);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [ref, width] = useWidth();
  const today = now?.number.today ?? todayISO();
  const n = now?.number;

  const [setting, setSetting] = useState(() => item.canEdit && !data.settings.onboarded && !data.transactions.length && !data.pays.length);
  const [first] = useState(setting);
  const [place, setPlace] = useState<Place | null>(null);
  const [whole, setWhole] = useState<Whole | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  useAskedSettings(() => setSheet("settings"));
  const [bill, setBill] = useState<string | null>(null);
  const [goal, setGoal] = useState<string | null>(null);
  const [sorting, setSorting] = useState<string[] | null>(null);
  const [photo, setPhoto] = useState<File | null>(null);
  const [helping, setHelping] = useState(false);
  const box = useRef<{ focus: () => void }>(null);

  // ``txn`` stays in the address, so a purchase can be linked to and Back closes it.
  const openId = params.get("txn");
  const [more, setMore] = useState<string | null>(null);
  const openTxn = useCallback(
    (id: string | null) =>
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          if (id) next.set("txn", id);
          else next.delete("txn");
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  const onOpen = useCallback((t: Txn) => openTxn(t.id), [openTxn]);
  const opened = useMemo(() => (openId ? (data.transactions.find((t) => t.id === openId) ?? null) : null), [data.transactions, openId]);
  const moreOf = useMemo(() => (more ? (data.transactions.find((t) => t.id === more) ?? null) : null), [data.transactions, more]);

  const tab = params.get("tab");
  const wants = params.get("do");
  useEffect(() => {
    const to = tab ? OLD_TABS[tab] : undefined;
    if (!to && wants !== "add") return;
    if (to === "all" || to === "charts" || to === "months") {
      // A link to one purchase opens that one, on the page itself.
      if (!(to === "all" && params.get("txn"))) setWhole(to);
    } else if (to) setPlace(to);
    if (wants === "add") window.setTimeout(() => box.current?.focus(), 60);
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (to) next.delete("tab");
        next.delete("do");
        return next;
      },
      { replace: true },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, wants]);

  const invited = useQuery({ queryKey: ["budget", "invites"], queryFn: budgetApi.invites, enabled: doc.is_owner, staleTime: 60_000 }).data?.invites ?? [];
  useAskPage(useMemo(() => askBudget(item.fileId), [item.fileId]));

  const people = useMemo(() => (now?.people ?? []).filter((p) => p.joined), [now?.people]);
  const inHouse = people.some((p) => p.you);
  const bills = useMemo(() => new Set(now?.where?.bill_ids ?? []), [now?.where?.bill_ids]);
  const envelope = data.settings.style === "envelope" || data.settings.zero_based;
  const hasMonths = envelope || data.months.length > 0 || data.categories.some((c) => c.budget_cents > 0);

  const lineTap = (l: SumLine, x?: NonNullable<SumLine["items"]>[number]) => {
    if (l.key === "pay") setSheet("pays");
    else if (l.key === "bills" && x) setBill(data.subscriptions.some((s) => s.id === x.id) ? x.id : null);
    else if (l.key === "spent") setPlace("went");
    else if (l.key === "before") setSetting(true);
    return true;
  };
  const help = async () => {
    const h = n?.help;
    if (!h?.id) return;
    setHelping(true);
    await tools.act("put_in_goal", { id: h.id, amount: -h.cents / 100 }, { undo: () => void tools.act("put_in_goal", { id: h.id, amount: h.cents / 100 }, { said: null }) });
    setHelping(false);
  };
  const bring = async () => {
    const r = await tools.away(() => budgetApi.bring(item.fileId));
    if (r) sayIt(`${r.added.toLocaleString()} brought in`);
  };
  const join = async (fileId: string) => {
    if ((await tools.away(() => budgetApi.join(fileId))) === null) return;
    sayIt("You're in. This is the one budget for all of you now.");
    navigate("/apps/budget");
  };
  const saveCsv = () => {
    const url = URL.createObjectURL(new Blob([csvOf(data, tools.cats)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `Budget ${today}.csv`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // One way to share: who's in it. Letting somebody only look is there too.
  const share = shell?.menu.find((m) => m && "label" in m && m.label === "Share");
  const rest = (shell?.menu ?? []).filter((m) => m !== share);
  const menu: MenuItem[] = [
    { label: "Who's in this budget", icon: UsersRound, onSelect: () => setSheet("house") },
    item.canEdit && { label: "Add a bank statement", icon: FileText, onSelect: () => setSheet("statement") },
    data.transactions.length > 0 && { label: "All purchases", icon: ListChecks, onSelect: () => setWhole("all") },
    { label: "In, out and accounts", icon: ChartNoAxesColumn, onSelect: () => setWhole("charts") },
    hasMonths && { label: envelope ? "Budget by month" : "Limits by month", icon: SlidersHorizontal, onSelect: () => setWhole("months") },
    { label: "Settings", icon: Settings2, onSelect: () => setSheet("settings") },
    ...(rest.length ? [{ type: "divider" } as MenuItem, ...rest] : []),
  ];

  const wide = !isPhone && width >= 780;
  useBottomBarInset(72, !wide && item.canEdit && !whole && !setting);
  const size = wide ? (width < 1000 ? "s" : "") : undefined;

  const placeOf = (p: Place): ReactNode =>
    p === "bills" ? (
      <Bills item={item} now={now} tools={tools} today={today} onOpen={setBill} onAdd={() => setBill("new")} />
    ) : p === "went" ? (
      <Went item={item} now={now} tools={tools} today={today} people={people} onOpen={onOpen} />
    ) : (
      <Savings item={item} now={now} tools={tools} onOpen={setGoal} onAdd={() => setGoal("new")} />
    );
  const spending = <Spending data={data} cats={tools.cats} people={people} bills={bills} today={today} born={tools.born} title={wide} onOpen={onOpen} onAll={() => setWhole("all")} />;
  const named = PLACES.find((p) => p.id === place);

  const cards = invited.length > 0 && (
    <div className="mb-6 flex flex-col gap-3">
      {invited.map((x) => (
        <ActionCard
          key={x.file_id}
          icon={<UserAvatar name={x.from?.name ?? "?"} userId={x.from?.id} avatarUrl={x.from?.avatar_url} color={x.from?.color} size={24} />}
          title={`${x.from?.name ?? "Someone"} asks if you'd like to share one budget`}
          detail="Budget then opens theirs for both of you, and you both see everything in it. Yours stays as it is, for if you leave."
          actions={[
            { label: "Yes, share it", main: true, onClick: () => void join(x.file_id) },
            { label: "Not now", onClick: () => void tools.away(() => budgetApi.sayNo(x.file_id)) },
          ]}
        />
      ))}
    </div>
  );

  const number = n ? (
    n.ok ? (
      <TheNumber n={n} onLine={lineTap} onHelp={() => void help()} busy={helping} />
    ) : (
      <section aria-label="Free to spend">
        <p className="bu-lab">Free to spend</p>
        <p className="bu-big my-3">{n.say}</p>
        {item.canEdit && (
          <Button variant="primary" onClick={() => (n.needs === "pay" ? setSetting(true) : setSheet("pays"))}>
            {n.needs === "pay" ? "Set it up" : "Say when"}
          </Button>
        )}
      </section>
    )
  ) : (
    <div className="bu-wait" aria-hidden>
      <p className="bu-lab">Free to spend</p>
      <p className="bu-num">&nbsp;</p>
    </div>
  );
  const left = (
    <>
      {cards}
      {number}
      {!item.connected && now && <p className="bu-say mt-3">No connection. The number is from before; what you add now counts once it's back.</p>}
    </>
  );
  const boxed = item.canEdit && (
    <div className="bu-foot">
      <Box ref={box} item={item} today={today} onAdd={tools.add} onPhoto={setPhoto} />
    </div>
  );
  const places = (
    <div className="bu-places">
      {PLACES.map((p) => (
        <button key={p.id} type="button" aria-pressed={wide ? place === p.id : undefined} onClick={() => setPlace(wide && place === p.id ? null : p.id)}>
          <p.icon aria-hidden />
          {p.name}
        </button>
      ))}
    </div>
  );
  const nudge = now && (
    <NudgeLine
      now={now}
      dismissed={data.money.dismissed ?? []}
      pays={data.pays}
      canEdit={item.canEdit}
      tools={tools}
      go={{
        sort: () => setSorting(now.number.unsorted_ids),
        bill: setBill,
        pays: () => setSheet("pays"),
        up: () => setSheet("up"),
        archive: () => setSheet("archive"),
        tidy: () => setSheet("tidy"),
        bring: () => void bring(),
      }}
    />
  );

  const wholeName = whole === "all" ? "All purchases" : whole === "charts" ? "In, out and accounts" : whole === "months" ? (envelope ? "Budget by month" : "Limits by month") : "";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title={whole ? wholeName : doc.is_owner || inHouse ? "Budget" : doc.title}
        onBack={whole ? () => setWhole(null) : undefined}
        people={!whole && people.length > 1 ? <button type="button" className="rounded-full" aria-label="Who's in this budget" onClick={() => setSheet("house")}><People people={people.map((p) => ({ id: p.id, name: p.name, avatarUrl: p.avatar_url, color: p.color }))} /></button> : undefined}
        end={shell && <IconButton label="Ask about your money" icon={Sparkles} active={shell.asking} onClick={shell.toggleAsk} />}
        more={whole ? undefined : menu}
      />
      <div className="flex min-h-0 flex-1 flex-col" ref={ref}>
        {whole ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            {whole === "all" ? <Purchases item={item} isPhone={isPhone} ask={ask} /> : whole === "charts" ? <Charts item={item} today={today} isPhone={isPhone} ask={ask} onAccounts={() => setSheet("old")} /> : <Months item={item} isPhone={isPhone} ask={ask} />}
          </div>
        ) : setting ? (
          <SetUp
            item={item}
            now={now}
            tools={tools}
            today={today}
            first={first}
            onDone={() => setSetting(false)}
            onStatement={() => setSheet("statement")}
            onUp={() => setSheet("up")}
          />
        ) : wide ? (
          <div className="bu" data-wide={size}>
            <div className="bu-left">
              <div>
                {left}
                {nudge}
                {boxed}
                {places}
              </div>
            </div>
            <div className="bu-right">
              {place && named ? (
                <section aria-label={named.name}>
                  <div className="bu-head -ml-2.5 mb-2 !justify-start">
                    <IconButton label="Back to spending" icon={ArrowLeft} onClick={() => setPlace(null)} />
                    <h2>{named.name}</h2>
                  </div>
                  {placeOf(place)}
                </section>
              ) : (
                spending
              )}
            </div>
          </div>
        ) : (
          <div className="bu">
            <div className="bu-scroll">
              {left}
              {places}
              {nudge}
              {spending}
            </div>
            {boxed}
          </div>
        )}
      </div>

      <Dialog open={!wide && !!place && !whole && !setting} onClose={() => setPlace(null)} title={named?.name ?? ""} widthClass="max-w-[520px]">
        {place && placeOf(place)}
      </Dialog>
      <BillSheet id={bill} onClose={() => setBill(null)} item={item} tools={tools} today={today} next={now?.bills} />
      <GoalSheet id={goal} onClose={() => setGoal(null)} onOpen={setGoal} item={item} tools={tools} savings={now?.savings} />
      <Purchase t={more ? null : opened} onClose={() => openTxn(null)} onMore={(t) => setMore(t.id)} item={item} tools={tools} people={people} today={today} />
      {moreOf && (
        <TxnSheet
          item={item}
          txn={moreOf}
          open
          onClose={() => {
            setMore(null);
            openTxn(null);
          }}
        />
      )}
      <Sorter ids={sorting} onClose={() => setSorting(null)} item={item} tools={tools} today={today} />
      <ReceiptSheet photo={photo} onClose={() => setPhoto(null)} onAdd={tools.add} item={item} today={today} />
      <Statement open={sheet === "statement"} onClose={() => setSheet(null)} item={item} today={today} />
      <House open={sheet === "house"} onClose={() => setSheet(null)} people={now?.people ?? []} mine={now?.mine ?? doc.is_owner} fileId={item.fileId} tools={tools} onLook={share && "onSelect" in share ? share.onSelect : undefined} onLeft={() => navigate("/apps/budget")} />
      <Preferences open={sheet === "settings"} onClose={() => setSheet(null)} item={item} tools={tools} today={today} tidy={!!now?.tidy} hasLimits={hasMonths} onAgain={() => { setSheet(null); setSetting(true); }} onPays={() => setSheet("pays")} onUp={() => setSheet("up")} onTidy={() => setSheet("tidy")} onOld={() => setSheet("old")} onArchive={() => setSheet("archive")} onCsv={saveCsv} />
      <PaySheet open={sheet === "pays"} onClose={() => setSheet(null)} item={item} tools={tools} today={today} />
      <UpSheet open={sheet === "up"} onClose={() => setSheet(null)} item={item} />
      <Tidy open={sheet === "tidy"} onClose={() => setSheet(null)} item={item} tools={tools} />
      <ArchiveSheet open={sheet === "archive"} onClose={() => setSheet(null)} item={item} />
      <SettingsSheet item={item} open={sheet === "old"} onClose={() => setSheet(null)} />
    </div>
  );
}
