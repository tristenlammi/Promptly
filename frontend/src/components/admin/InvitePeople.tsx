import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Baby, Check, Copy, DoorOpen, Share2, Smile } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { invitesApi, type FreshInvite, type Invite, type InviteKind } from "@/api/invites";
import { Button } from "@/components/shared/Button";
import { confirm } from "@/components/shared/ConfirmDialog";
import { Modal } from "@/components/shared/Modal";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { reachOf } from "@/join/plan";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

const INVITES_KEY = ["admin", "invites"] as const;

const KINDS: { kind: InviteKind; label: string; icon: typeof Smile; what: string }[] = [
  { kind: "adult", label: "An adult", icon: Smile, what: "Everything Promptly can do." },
  {
    kind: "child",
    label: "A child",
    icon: Baby,
    what: "The assistant within limits: so much a day, no making pictures. Study speaks to a child.",
  },
  {
    kind: "guest",
    label: "A guest",
    icon: DoorOpen,
    what: "Messages with everyone, and a little of the assistant. 5 GB of space. What the house shares stays closed to them.",
  },
];

/** The list of users below stays near. */
const FEW = 5;

const STEP_WORDS: Record<string, string> = {
  app: "the app",
  photos: "photos",
  notifications: "notifications",
  passwords: "passwords",
  calendar: "calendar",
  hi: "saying hi",
};

function dayOf(iso: string): string {
  return new Date(iso).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
}

/** Admin → Users: "Invite someone", and who has been asked. A link or a code
 *  to scan, no email needed; the person picks their own password. */
export function InvitePeople() {
  const qc = useQueryClient();
  const { data: invites = [] } = useQuery({
    queryKey: INVITES_KEY,
    queryFn: invitesApi.list,
    // Watching someone join is half the fun.
    refetchInterval: 15_000,
  });
  const [open, setOpen] = useState(false);
  const [fresh, setFresh] = useState<FreshInvite | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: INVITES_KEY });
    void qc.invalidateQueries({ queryKey: ["admin", "users"] });
  };

  const newLink = async (inv: Invite) => {
    try {
      setFresh(await invitesApi.renew(inv.id));
      setOpen(true);
      refresh();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't make a new link."));
    }
  };

  const takeBack = async (inv: Invite) => {
    if (inv.state === "waiting") {
      const ok = await confirm({
        title: `Take back ${inv.name}'s invite?`,
        message: "The link stops working. You can always invite them again.",
        confirmLabel: "Take it back",
        danger: true,
      });
      if (!ok) return;
    }
    try {
      await invitesApi.takeBack(inv.id);
    } catch (e) {
      toast.error(apiErrorMessage(e, "Couldn't take it back."));
    }
    refresh();
  };

  // Joined and all done: they're simply in the list of users below.
  const current = invites.filter((i) => i.state !== "joined" || i.steps.some((s) => s.state !== "done"));
  const [all, setAll] = useState(false);
  const shown = all ? current : current.slice(0, FEW);

  return (
    <>
      <section className="mb-5 rounded-card border border-[var(--border)] bg-[var(--surface)]" aria-label="Invites">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3.5">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold text-[var(--text)]">Invite someone</h2>
            <p className="text-xs text-[var(--text-muted)]">
              Send a link or let them scan a code. They choose their own password.
            </p>
          </div>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setFresh(null);
              setOpen(true);
            }}
          >
            Invite
          </Button>
        </div>
        {shown.length > 0 && (
          <ul className="divide-y divide-[var(--border)] border-t border-[var(--border)]" data-testid="invite-list">
            {shown.map((i) => (
              <InviteRow key={i.id} invite={i} onNewLink={() => void newLink(i)} onTakeBack={() => void takeBack(i)} />
            ))}
            {current.length > shown.length && (
              <li className="px-4 py-2">
                <button
                  type="button"
                  onClick={() => setAll(true)}
                  className="text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text)]"
                >
                  Show {current.length - shown.length} more
                </button>
              </li>
            )}
          </ul>
        )}
      </section>
      <InviteDialog
        open={open}
        fresh={fresh}
        joined={!!fresh && invites.some((i) => i.id === fresh.id && i.state === "joined")}
        onMade={(inv) => {
          setFresh(inv);
          refresh();
        }}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

function InviteRow({ invite, onNewLink, onTakeBack }: { invite: Invite; onNewLink: () => void; onTakeBack: () => void }) {
  const joined = invite.state === "joined";
  const done = invite.steps.filter((s) => s.state === "done").length;
  const left = invite.steps.filter((s) => s.state !== "done").map((s) => STEP_WORDS[s.key]);
  const words = joined
    ? done === 0
      ? "Joined. Nothing set up yet"
      : `Joined. Still to do: ${left.join(", ")}`
    : invite.state === "expired"
      ? "Not used, and the link is too old now"
      : `Hasn't joined yet. The link works until ${dayOf(invite.expires_at)}`;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3" data-testid="invite-row" data-state={invite.state}>
      <UserAvatar
        name={invite.user?.username ?? invite.name}
        userId={invite.user?.id ?? invite.id}
        avatarUrl={invite.user?.avatar_url}
        color={invite.user?.color}
        size={32}
        className={cn(!joined && "opacity-50")}
      />
      <div className="min-w-0 flex-1 basis-40">
        <div className="truncate text-sm font-medium text-[var(--text)]">
          {invite.user?.username ?? invite.name}
          {invite.kind !== "adult" && <span className="font-normal text-[var(--text-muted)]"> · {invite.kind}</span>}
          {invite.admin && <span className="font-normal text-[var(--text-muted)]"> · runs Promptly too</span>}
        </div>
        <div className="text-xs text-[var(--text-muted)]">{words}</div>
      </div>
      {joined ? (
        <div
          className="flex w-24 shrink-0 gap-1"
          role="img"
          aria-label={`${done} of ${invite.steps.length} done`}
          title={`${done} of ${invite.steps.length} done`}
        >
          {invite.steps.map((s) => (
            <span
              key={s.key}
              className={cn("h-1.5 flex-1 rounded-full", s.state === "done" ? "bg-[var(--accent)]" : "bg-[var(--surface-2)]")}
            />
          ))}
        </div>
      ) : (
        <div className="flex shrink-0 gap-1">
          <Button variant="ghost" size="sm" onClick={onNewLink}>
            New link
          </Button>
          <Button variant="ghost" size="sm" onClick={onTakeBack}>
            {invite.state === "expired" ? "Remove" : "Take back"}
          </Button>
        </div>
      )}
    </li>
  );
}

function InviteDialog({
  open,
  fresh,
  joined,
  onMade,
  onClose,
}: {
  open: boolean;
  fresh: FreshInvite | null;
  joined: boolean;
  onMade: (inv: FreshInvite) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<InviteKind>("adult");
  const [family, setFamily] = useState<string | null>(null);
  const [calendars, setCalendars] = useState<Set<string> | null>(null);
  const [admin, setAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { data: start } = useQuery({ queryKey: [...INVITES_KEY, "new"], queryFn: invitesApi.start, enabled: open && !fresh });

  useEffect(() => {
    if (!open) return;
    setName("");
    setKind("adult");
    setFamily(null);
    setCalendars(null);
    setAdmin(false);
    setError(null);
  }, [open]);

  const picked = calendars ?? new Set(kind === "guest" ? [] : start?.calendars.filter((c) => c.suggested).map((c) => c.id));

  const make = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!name.trim() || busy) return;
    const asAdmin = admin && kind === "adult";
    if (
      asAdmin &&
      !(await confirm({
        title: `Let ${name.trim()} run Promptly with you?`,
        message:
          "Whoever opens this link can add and remove people, change every setting and see what everyone spends. Only send it to them yourself.",
        confirmLabel: "Yes, let them",
      }))
    )
      return;
    setBusy(true);
    setError(null);
    try {
      onMade(
        await invitesApi.make({
          name: name.trim(),
          kind,
          family: family?.trim() || undefined,
          calendar_ids: [...picked],
          admin: asAdmin,
          confirm_admin: asAdmin,
        })
      );
    } catch (err) {
      setError(apiErrorMessage(err, "Couldn't make the invite."));
    } finally {
      setBusy(false);
    }
  };

  if (fresh) {
    return (
      <Modal
        open={open}
        onClose={onClose}
        dismissible={false}
        title={joined ? `${fresh.name} is in` : `For ${fresh.name}`}
        widthClass="max-w-md"
        footer={
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        }
      >
        <SendInvite invite={fresh} joined={joined} />
      </Modal>
    );
  }

  const field =
    "h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 text-base text-[var(--text)] outline-none transition focus:border-[var(--highlight)] sm:text-sm";
  const about = KINDS.find((k) => k.kind === kind) ?? KINDS[0];

  return (
    <Modal
      open={open}
      onClose={() => !busy && onClose()}
      dismissible={!name}
      title="Invite someone"
      widthClass="max-w-md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void make()} loading={busy} disabled={!name.trim()}>
            Make the invite
          </Button>
        </>
      }
    >
      <form onSubmit={(e) => void make(e)} className="flex flex-col gap-5">
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-[var(--text)]">Their name</span>
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={64}
            autoComplete="off"
            placeholder="Sam"
            className={field}
          />
        </label>

        <div>
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="What they are">
            {KINDS.map(({ kind: k, label, icon: Icon }) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                onClick={() => setKind(k)}
                className={cn(
                  "flex flex-col items-center gap-1.5 rounded-xl border px-2 py-3 text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                  kind === k
                    ? "border-[var(--highlight)] bg-[var(--highlight-soft)] text-[var(--text)]"
                    : "border-[var(--border)] text-[var(--text-muted)] hover:bg-[var(--hover)]"
                )}
              >
                <Icon className="h-5 w-5" aria-hidden />
                {label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-[var(--text-muted)]" aria-live="polite">
            {about.what}
            {kind !== "adult" && start && (start.one_model ? " Only your default model." : " Any of your models, because no default is set.")}{" "}
            You can change all of it later under Edit.
          </p>
        </div>

        {!!start?.calendars.length && (
          <fieldset>
            <legend className="mb-1.5 text-sm font-medium text-[var(--text)]">Put them on your calendars</legend>
            <div className="flex flex-wrap gap-2">
              {start.calendars.map((c) => {
                const on = picked.has(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    onClick={() => {
                      const next = new Set(picked);
                      if (on) next.delete(c.id);
                      else next.add(c.id);
                      setCalendars(next);
                    }}
                    className={cn(
                      "inline-flex h-9 max-w-full items-center gap-2 rounded-full border px-3 text-sm transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                      on
                        ? "border-[var(--highlight)] bg-[var(--highlight-soft)] text-[var(--text)]"
                        : "border-[var(--border)] text-[var(--text-muted)] hover:bg-[var(--hover)]"
                    )}
                  >
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: c.color }} aria-hidden />
                    <span className="truncate">{c.name}</span>
                    {on && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                  </button>
                );
              })}
            </div>
          </fieldset>
        )}

        <details className="group text-sm">
          <summary className="cursor-pointer list-none text-[var(--text-muted)] hover:text-[var(--text)] [&::-webkit-details-marker]:hidden">
            {name.trim() || "Sam"} will read “{(family ?? start?.family ?? "").trim() || start?.family} is on Promptly”.{" "}
            <span className="font-medium text-[var(--accent-text)]">Change</span>
          </summary>
          <div className="mt-3 flex flex-col gap-3">
            <label className="block">
              <span className="mb-1.5 block text-xs text-[var(--text-muted)]">What to call this place</span>
              <input
                value={family ?? start?.family ?? ""}
                onChange={(e) => setFamily(e.target.value)}
                maxLength={80}
                className={field}
              />
            </label>
            {kind === "adult" && (
              <label className="flex items-start gap-2.5 text-sm text-[var(--text)]">
                <input
                  type="checkbox"
                  checked={admin}
                  onChange={(e) => setAdmin(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
                />
                <span>
                  They run Promptly with me
                  <span className="block text-xs text-[var(--text-muted)]">
                    An admin, like you: people, settings and what it costs.
                  </span>
                </span>
              </label>
            )}
          </div>
        </details>
        {error && (
          <p role="alert" className="text-sm text-[var(--danger)]">
            {error}
          </p>
        )}
        {/* Enter in the name field makes it. */}
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Modal>
  );
}

function SendInvite({ invite, joined }: { invite: FreshInvite; joined: boolean }) {
  const box = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const [byHand, setByHand] = useState(false);
  const canShare = typeof navigator.share === "function";
  const reach = reachOf(invite.url);
  const text = `Hi ${invite.name}! Come and join us on Promptly. This link is only for you and works once, until ${dayOf(invite.expires_at)}:`;

  const copy = async () => {
    // The clipboard isn't there on a plain http address; the old way still is.
    let ok = false;
    try {
      await navigator.clipboard.writeText(invite.url);
      ok = true;
    } catch {
      box.current?.focus();
      box.current?.select();
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
    }
    setByHand(!ok);
    setCopied(ok);
    if (ok) window.setTimeout(() => setCopied(false), 2000);
  };

  const share = async () => {
    try {
      await navigator.share({ title: "Join us on Promptly", text, url: invite.url });
    } catch (e) {
      if ((e as DOMException)?.name !== "AbortError") void copy();
    }
  };

  if (joined) {
    return (
      <div className="motion-rise-in py-6 text-center" data-testid="invite-joined">
        <p className="text-base font-medium text-[var(--text)]">{invite.name} has joined.</p>
        <p className="mt-1 text-sm text-[var(--text-muted)]">You’ll see here how far they are with their phone.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-5" data-testid="invite-send">
      <p className="text-center text-sm text-[var(--text-muted)]">
        Let {invite.name} scan this with their phone, or send the link.
      </p>
      <div className="rounded-3xl bg-white p-4 shadow-[var(--shadow-md)]">
        <img src={invite.qr} alt={`Code for ${invite.name} to scan`} className="h-52 w-52" />
      </div>
      <div className="flex w-full items-center gap-2">
        <input
          ref={box}
          readOnly
          value={invite.url}
          onFocus={(e) => e.target.select()}
          aria-label="The link"
          data-testid="invite-url"
          className="h-10 min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-xs text-[var(--text-muted)] outline-none focus:border-[var(--highlight)]"
        />
        <Button
          size="md"
          onClick={() => void copy()}
          leftIcon={copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
        {canShare && (
          <Button size="md" onClick={() => void share()} leftIcon={<Share2 className="h-4 w-4" aria-hidden />}>
            Send
          </Button>
        )}
      </div>
      <div className="text-center text-xs leading-relaxed text-[var(--text-muted)]" aria-live="polite">
        {byHand && <p className="mb-1 text-[var(--text)]">Couldn’t copy it by itself. It’s selected: copy it by hand.</p>}
        <p>
          Works once, until {dayOf(invite.expires_at)}. Whoever opens it first joins as {invite.name}, so send it only to
          them. You won’t see it again, but you can always make a new one.
        </p>
        {reach === "home" && <p className="mt-1.5">This address opens only at home, on your own Wi-Fi.</p>}
        {reach === "here" && (
          <p className="mt-1.5 text-[var(--warning-text)] dark:text-[var(--warning)]">
            This address opens only on this computer. Open Promptly at the address your phone uses, and make a new link
            there.
          </p>
        )}
      </div>
    </div>
  );
}
