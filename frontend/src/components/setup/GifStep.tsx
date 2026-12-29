/**
 * The setup wizard's GIF step: pick a GIF library, paste its key, done.
 *
 * It saves the same settings as Settings, This Promptly, Rooms (the library,
 * how strict, the key) and turns the search on in the same go. The key is
 * tried from this browser first, the way everyone's searches will run.
 */
import { useEffect, useState } from "react";
import { Clapperboard } from "lucide-react";

import type { GifProvider, GifSearchConfig } from "@/api/rooms";
import { roomsAdminApi, type RoomsAdmin } from "@/api/roomsAdmin";
import { Button } from "@/components/shared/Button";
import { GifLibraryError, LIBRARY_NAMES, searchGifs } from "@/rooms/gifs";
import { apiErrorMessage } from "@/utils/apiError";

type Rating = GifSearchConfig["rating"];

const WHERE: Record<GifProvider, { href: string; site: string; note: string }> = {
  giphy: {
    href: "https://developers.giphy.com/",
    site: "developers.giphy.com",
    note: "A new key allows 100 searches an hour for the whole server.",
  },
  klipy: {
    href: "https://klipy.com/",
    site: "klipy.com (the partner panel)",
    note: "A test key allows 100 searches an hour; KLIPY lifts that when you ask for production access.",
  },
};

const RATINGS: { id: Rating; label: string }[] = [
  { id: "family", label: "Family (the strictest)" },
  { id: "teen", label: "Teen (the usual choice)" },
  { id: "all", label: "Everything" },
];

const field =
  "w-full rounded-input border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--highlight)]";

export function GifStep({ onDone, doneLabel = "Continue" }: { onDone: () => void; doneLabel?: string }) {
  const [data, setData] = useState<RoomsAdmin | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [provider, setProvider] = useState<GifProvider>("giphy");
  const [rating, setRating] = useState<Rating>("teen");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    roomsAdminApi
      .get()
      .then((d) => {
        setData(d);
        setProvider((d.settings.gif_provider as GifProvider) ?? "giphy");
        setRating((d.settings.gif_rating as Rating) ?? "teen");
      })
      .catch(() => setLoadFailed(true));
  }, []);

  if (loadFailed) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-[var(--text-muted)]">Couldn't load the GIF settings just now. They're also under Settings, This Promptly, Rooms.</p>
        <Button type="button" variant="primary" className="w-full" onClick={onDone}>
          {doneLabel}
        </Button>
      </div>
    );
  }
  if (!data) return <div className="py-6 text-center text-xs text-[var(--text-muted)]">Loading…</div>;

  const name = LIBRARY_NAMES[provider];
  const typed = key.trim();
  const stored = data.gif_key_set && data.settings.gif_provider === provider;
  const on = data.settings.gif_search === true && data.gif_key_set;
  const where = WHERE[provider];

  const save = async () => {
    setError(null);
    setNote(null);
    setBusy(true);
    try {
      let unsure = false;
      if (typed) {
        // Tried from this browser, as everyone's searches will be. A key
        // the library refuses isn't saved; a library this browser can't
        // reach (an ad blocker, say) doesn't stop the save.
        try {
          await searchGifs({ provider, key: typed, rating }, "", 0);
        } catch (e) {
          if (e instanceof GifLibraryError && e.kind === "key") {
            setError(`${name} refused that key. Check it was copied whole, and that it's a ${name} key.`);
            return;
          }
          unsure = true;
        }
      }
      const saved = await roomsAdminApi.patch({
        settings: { gif_search: true, gif_provider: provider, gif_rating: rating },
        ...(typed ? { gif_key: typed } : {}),
      });
      setData(saved);
      setKey("");
      setNote(
        unsure
          ? `Saved and turned on, but this browser couldn't reach ${name} to try the key. Open the GIF picker in Rooms to check it.`
          : `GIF search is on. The GIF picker in Rooms now has a ${name} tab.`,
      );
    } catch (e) {
      setError(apiErrorMessage(e, "Couldn't save that. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    setError(null);
    setNote(null);
    setBusy(true);
    try {
      setData(await roomsAdminApi.patch({ settings: { gif_search: false } }));
      setNote("GIF search is off. The key is kept in case you turn it back on.");
    } catch (e) {
      setError(apiErrorMessage(e, "Couldn't save that. Try again."));
    } finally {
      setBusy(false);
    }
  };

  // Something to save: a new key, or a stored key for this library with
  // search off or a setting changed.
  const changed = provider !== data.settings.gif_provider || rating !== data.settings.gif_rating;
  const canSave = !!typed || (stored && (!on || changed));

  return (
    <div className="space-y-3" data-testid="setup-gifs">
      <div className="flex items-start gap-2.5 rounded-card border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-xs text-[var(--text-muted)]">
        <Clapperboard className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden />
        <div className="space-y-1.5 leading-relaxed">
          <p>
            People can already send their own GIFs in Rooms and keep favourites. This adds a{" "}
            <span className="text-[var(--text)]">search</span> of a GIF library to the picker. It needs a free key from the
            library. Optional: you can skip it and do it later in Settings, This Promptly, Rooms.
          </p>
          <p>
            <span className="text-[var(--text)]">What it shares.</span> Searches and GIFs go straight from each person's device
            to the library, so it sees their internet address and the words they search for. It isn't told who they are.
          </p>
        </div>
      </div>

      {on && (
        <div className="rounded-card border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-400" data-testid="setup-gifs-on">
          GIF search is on, using {LIBRARY_NAMES[data.settings.gif_provider as GifProvider] ?? "a GIF library"}.
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-[var(--text-muted)]">Library</span>
          <select
            className={field}
            value={provider}
            disabled={busy}
            onChange={(e) => {
              setProvider(e.target.value as GifProvider);
              setError(null);
            }}
          >
            <option value="giphy">GIPHY</option>
            <option value="klipy">KLIPY</option>
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-[var(--text-muted)]">How strict</span>
          <select className={field} value={rating} disabled={busy} onChange={(e) => setRating(e.target.value as Rating)}>
            {RATINGS.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <ol className="list-decimal space-y-1 pl-5 text-xs leading-relaxed text-[var(--text-muted)]">
        <li>
          Make a free key at{" "}
          <a href={where.href} target="_blank" rel="noopener noreferrer" className="font-medium underline decoration-[var(--border-strong)] underline-offset-2">
            {where.site}
          </a>
          . {where.note}
        </li>
        <li>Paste it below and save.</li>
      </ol>

      <label className="block">
        <span className="mb-1 block text-xs font-medium text-[var(--text-muted)]">{name} key</span>
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          className={field}
          value={key}
          disabled={busy}
          placeholder={stored ? "A key is stored. Type a new one to replace it." : "Paste the key here"}
          onChange={(e) => {
            setKey(e.target.value);
            setError(null);
          }}
        />
        <span className="mt-1 block text-xs text-[var(--text-muted)]">
          Stored encrypted on this server and given to signed-in people's browsers so they can search.
        </span>
      </label>

      {error && (
        <div role="alert" className="rounded-card border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
          {error}
        </div>
      )}
      {note && (
        <div role="status" className="rounded-card border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text-muted)]">
          {note}
        </div>
      )}

      <div className="flex gap-2 pt-1">
        <Button type="button" variant="secondary" className="flex-1" onClick={onDone} disabled={busy}>
          {on ? doneLabel : "Skip for now"}
        </Button>
        <Button type="button" variant="primary" className="flex-1" onClick={() => void save()} disabled={!canSave} loading={busy}>
          {on ? "Save" : "Save and turn on"}
        </Button>
      </div>
      {on && (
        <button
          type="button"
          onClick={() => void turnOff()}
          disabled={busy}
          className="w-full text-center text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
        >
          Turn GIF search off
        </button>
      )}
    </div>
  );
}
