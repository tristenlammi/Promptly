/**
 * Settings, This Promptly, Rooms: the server-wide settings for Rooms, in one place.
 *
 * Cards: GIF search (the library, its key, how strict), link previews,
 * custom emoji limits, then pointers to Rooms settings that live elsewhere
 * (Calls, storage) so nobody has to hunt for them.
 *
 * ── Adding a setting ────────────────────────────────────────────────────
 * 1. Backend: add its key to ``SETTINGS`` in ``backend/app/rooms/settings.py``
 *    (``Bool``, ``Int(lo, hi)`` or ``Choice(...)``). No migration, no API
 *    change: ``/api/admin/rooms/settings`` already reads and saves it.
 * 2. Here: add one entry to ``ROWS`` below with its ``key``, the ``card`` it
 *    belongs on, a ``label`` and ``help``. The control is drawn from the
 *    kind the server reports (a switch, a number box or a menu).
 *    A new group of settings? Add a card to ``CARDS`` and use its id.
 * ────────────────────────────────────────────────────────────────────────
 *
 * Nothing here shows an admin anyone's messages; these only change how
 * Rooms works for everyone.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { ROOMS_ADMIN_KEY, roomsAdminApi, type RoomsAdmin, type RoomsKind as Kind, type RoomsValue as Value } from "@/api/roomsAdmin";
import type { GifProvider, GifSearchConfig } from "@/api/rooms";
import { GifLibraryError, LIBRARY_NAMES, searchGifs } from "@/rooms/gifs";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { Button } from "@/components/shared/Button";
import { Callout } from "@/components/shared/Callout";
import { TextInput } from "@/components/shared/Field";
import { Go, More, Pick, Row, Rows, Switch, Words } from "@/settings/parts";
import { numberOf } from "@/settings/server/form";

const KEY = ROOMS_ADMIN_KEY;

// ------------------------------------------------------------------ rows

interface RowDef {
  /** The key in ``SETTINGS`` (backend/app/rooms/settings.py). */
  key: string;
  /** Which card it sits on (an id from ``CARDS``). */
  card: string;
  label: string;
  help?: string;
  /** For a menu: what each choice is called. */
  choiceLabels?: Record<string, string>;
  /** For a number: what it counts ("KB", "emoji"). */
  unit?: string;
}

/** The cards that are drawn from ``ROWS``, in order. (GIF search has its own
 *  card below: it has a key to enter and a test button.) */
const CARDS: { id: string; title: string; intro?: string }[] = [
  {
    id: "links",
    title: "Link previews",
    intro:
      "This server looks at the page once, so the site doesn't see who sent it or who reads it.",
  },
  {
    id: "emoji",
    title: "Own emoji",
    intro: "Each group adds its own. These limits are for every group.",
  },
  // Rows with ``card: "messages"`` appear here: voice messages, polls, read
  // receipts and the like. The card is hidden while it has no rows.
  { id: "messages", title: "Messages" },
  {
    id: "apps",
    title: "Other chat apps",
    intro: "Each person connects their own account, and only they see its chats. Messenger works through mautrix-meta, a separate program with its own licence (AGPL-3.0, github.com/mautrix/meta). Its container has to be running too: start this server with the profile \"bridges\".",
  },
];

const ROWS: RowDef[] = [
  { key: "link_previews", card: "links", label: "Show a picture and name for links", help: "Off, a link is only a link." },
  { key: "emoji_max_per_space", card: "emoji", label: "Most emoji a group can have", unit: "emoji" },
  { key: "emoji_max_kb", card: "emoji", label: "Largest emoji file", unit: "KB" },
  {
    key: "read_receipts",
    card: "messages",
    label: "Sent, delivered and seen",
    help: "Under your own messages, in every chat.",
  },
  {
    key: "default_notify",
    card: "messages",
    label: "Notifications in a new group",
    choiceLabels: { all: "Every message", mentions: "Only when they're mentioned", none: "Nothing" },
    help: "Where each person starts. They can change it.",
  },
  { key: "voice_messages", card: "messages", label: "Voice messages", help: "Off, none can be sent. Those already sent still play." },
  { key: "voice_max_seconds", card: "messages", label: "Longest voice message", unit: "seconds" },
  {
    key: "voice_transcripts",
    card: "messages",
    label: "Write out voice messages",
    choiceLabels: {
      local: "Only on this server",
      cloud: "Also by a cloud service",
      off: "Never",
    },
    help: "The words stand under the recording. With a cloud service, every voice message is sent to that company.",
  },
  { key: "polls", card: "messages", label: "Polls", help: "Off, nobody can ask a new one." },
  { key: "other_apps", card: "apps", label: "Chats from Messenger in Rooms", help: "Unofficial: Meta may limit an account that uses it. Off, chats already here are kept but not shown." },
  // ── Add new rows here (see the note at the top of this file). ──
];

type Save = (settings: Record<string, Value>) => void;

function SettingRow({ row, kind, value, save, busy }: { row: RowDef; kind: Kind | undefined; value: Value | undefined; save: Save; busy: boolean }) {
  if (!kind || value === undefined) return null; // an older server: it doesn't know this setting yet
  const at = `rooms-${row.key.replace(/_/g, "-")}`;
  const own = { at, title: row.label, detail: row.help, disabled: busy };
  if (kind.kind === "bool") return <Switch {...own} checked={value === true} onChange={(on) => save({ [row.key]: on })} />;
  if (kind.kind === "choice")
    return (
      <Pick {...own} value={String(value)} onChange={(v) => save({ [row.key]: v })}>
        {(kind.choices ?? []).map((c) => (
          <option key={c} value={c}>
            {row.choiceLabels?.[c] ?? c}
          </option>
        ))}
      </Pick>
    );
  const [min, max] = [kind.min ?? 0, kind.max ?? Infinity];
  return (
    <Words
      {...own}
      title={row.unit ? `${row.label} (${row.unit})` : row.label}
      detail={row.help ?? `From ${min} to ${max}`}
      inputMode="numeric"
      value={String(value)}
      onSave={(v) => {
        const n = numberOf(v, { min, max });
        if (n == null) {
          toast.error(`${row.label}: a whole number from ${min} to ${max}.`);
          return false;
        }
        save({ [row.key]: n });
      }}
    />
  );
}

// ------------------------------------------------------------------ the panel

export function RoomsPanel() {
  const qc = useQueryClient();
  const { data, isError, refetch } = useQuery({ queryKey: KEY, queryFn: roomsAdminApi.get });
  const patch = useMutation({
    mutationFn: roomsAdminApi.patch,
    onSuccess: (row) => {
      qc.setQueryData(KEY, row);
      // Open Rooms pages pick the change up the next time they load.
      void qc.invalidateQueries({ queryKey: ["rooms", "bootstrap"] });
    },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't save that. Try again.")),
  });
  if (isError) {
    return (
      <Callout>
        <span className="flex items-center justify-between gap-3">
          Couldn't load these settings.
          <Button size="sm" onClick={() => void refetch()}>
            Try again
          </Button>
        </span>
      </Callout>
    );
  }
  if (!data) return null;
  const save: Save = (settings) => patch.mutate({ settings });
  return (
    <div className="flex flex-col gap-7">
      <GifCard data={data} save={save} saveKey={(gif_key) =>
          // A first key with search still off: turn it on too, or saving the key appears to do nothing.
          patch.mutateAsync(gif_key && data.settings.gif_search !== true ? { gif_key, settings: { gif_search: true } } : { gif_key })
        } busy={patch.isPending} />
      {CARDS.map((card) => {
        const rows = ROWS.filter((r) => r.card === card.id && data.kinds[r.key]);
        if (rows.length === 0) return null;
        return (
          <Rows key={card.id} title={card.title} hint={card.intro}>
            {rows.map((r) => (
              <SettingRow key={r.key} row={r} kind={data.kinds[r.key]} value={data.settings[r.key]} save={save} busy={patch.isPending} />
            ))}
          </Rows>
        );
      })}
      <ElsewhereCard facts={data.facts} />
    </div>
  );
}

// ------------------------------------------------------------------ GIF search

const RATING_LABELS: Record<string, string> = {
  family: "Family (the strictest)",
  teen: "Teen (the usual choice)",
  all: "Everything",
};

function GifCard({ data, save, saveKey, busy }: { data: RoomsAdmin; save: Save; saveKey: (key: string) => Promise<unknown>; busy: boolean }) {
  const [key, setKey] = useState("");
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const provider = String(data.settings.gif_provider) as GifProvider;
  const name = LIBRARY_NAMES[provider] ?? provider;
  const on = data.settings.gif_search === true;
  const typed = key.trim();

  // The test runs in this browser, the same way everyone's searches will:
  // both libraries' terms say requests must come from people's own devices.
  const test = async () => {
    setTesting(true);
    setResult(null);
    try {
      const cfg: GifSearchConfig = { provider, key: typed, rating: (data.settings.gif_rating as GifSearchConfig["rating"]) ?? "teen" };
      const page = await searchGifs(cfg, "", 0);
      setResult({ ok: true, message: page.gifs.length ? `The key works: ${name} answered.` : `${name} accepted the key but sent nothing back.` });
    } catch (e) {
      setResult({ ok: false, message: e instanceof GifLibraryError ? e.message : `Couldn't reach ${name} from this browser.` });
    } finally {
      setTesting(false);
    }
  };

  const store = async (value: string) => {
    setResult(null);
    try {
      await saveKey(value);
      setKey("");
      toast.success(!value ? "Key removed." : on ? "Key saved." : "Key saved and GIF search turned on.");
    } catch {
      /* the mutation already said why */
    }
  };

  return (
    <Rows title="GIFs" hint="People can always send their own. This adds a library to search in.">
      <Switch
        at="rooms-gif-search"
        title="Search a GIF library"
        detail={on && data.gif_key_set ? `On, with ${name}.` : on ? "On, but it needs a key first." : "Off, people see only the GIFs they saved."}
        checked={on}
        disabled={busy}
        onChange={(v) => save({ gif_search: v })}
      />
      <Row title="What the library sees" detail="Phones and computers ask it directly: that is the library's rule. So it sees the internet address of whoever searches or looks at one of its GIFs, and the words. Not who they are, and not this server." />
      <Pick
        at="rooms-gif-library"
        title="Library"
        detail={
          provider === "giphy"
            ? "A free key from developers.giphy.com allows 100 searches an hour. GIPHY may charge for more."
            : "A free key from klipy.com allows 100 searches an hour. KLIPY lifts that when you ask."
        }
        value={provider}
        disabled={busy}
        onChange={(v) => save({ gif_provider: v })}
      >
        <option value="giphy">GIPHY</option>
        <option value="klipy">KLIPY</option>
      </Pick>
      <Pick at="rooms-gif-rating" title="For whom" value={String(data.settings.gif_rating)} disabled={busy} onChange={(v) => save({ gif_rating: v })}>
        {(data.kinds.gif_rating?.choices ?? ["family", "teen", "all"]).map((c) => (
          <option key={c} value={c}>
            {RATING_LABELS[c] ?? c}
          </option>
        ))}
      </Pick>
      <Row at="rooms-gif-key" title={`${name} key`} detail={result?.message ?? (data.gif_key_set ? "Kept, and never shown again. Another library needs another key." : "People's browsers get it, to search with.")} under>
        <span className="flex w-full flex-wrap items-center gap-2">
          <TextInput
            type="password"
            autoComplete="off"
            aria-label={`${name} key`}
            className="min-w-0 flex-1 basis-48"
            value={key}
            placeholder={data.gif_key_set ? "Type to put another in its place" : "Paste it here"}
            onChange={(e) => {
              setKey(e.target.value);
              setResult(null);
            }}
          />
          <Button size="sm" loading={testing} disabled={!typed} onClick={() => void test()}>
            Test
          </Button>
          <Button size="sm" variant="primary" disabled={!typed || busy} onClick={() => void store(typed)}>
            Save
          </Button>
          {data.gif_key_set && !typed && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void store("")}>
              Remove
            </Button>
          )}
        </span>
      </Row>
    </Rows>
  );
}

/** Rooms settings that live on another page, and what is fixed. */
function ElsewhereCard({ facts }: { facts: RoomsAdmin["facts"] }) {
  const fixed: [string, string][] = [
    ["Largest file in a message", `${facts.attachment_max_mb} MB`],
    ["Files in one message", String(facts.attachments_per_message)],
    ["GIFs one person can save", String(facts.saved_gifs_per_person)],
    ["Largest emoji", `${facts.emoji_max_edge} pixels on a side`],
    ["Who can start a group", "Anybody here"],
    ["Messages are kept", "Until someone deletes them"],
  ];
  return (
    <>
      <Rows>
        <Go to="/settings/server/calls" title="Calls" detail="Calls, and who can use them" />
        <Go to="/settings/server/storage" title="Storage" detail="Files sent in Rooms stay with the chat" />
      </Rows>
      <More label="What is fixed">
        <Rows>
          {fixed.map(([name, value]) => (
            <Row key={name} title={name}>
              <span className="ui-row-right">{value}</span>
            </Row>
          ))}
        </Rows>
      </More>
    </>
  );
}
