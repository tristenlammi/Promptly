import { useQueryClient } from "@tanstack/react-query";
import { Camera, Check, ImagePlus, Images, KeyRound, Bell as BellIcon, X } from "lucide-react";
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { authApi } from "@/api/auth";
import { JOIN_SETUP_KEY, joinApi, type OfferKey } from "@/api/invites";
import { roomsApi } from "@/api/rooms";
import { beginningApi, type TodayBeginning, type TodayData } from "@/api/today";
import { ask } from "@/components/ask/state";
import { toFinish } from "@/components/ask/words";
import type { BoardTile } from "@/components/board/Board";
import { askInChat } from "@/components/frame/box/ask";
import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";
import { Mark } from "@/components/shared/Mark";
import { Tile } from "@/components/shared/Tile";
import { UserAvatar } from "@/components/shared/UserAvatar";
import { APP_COLOURS } from "@/items/appColours";
import { useAllApps } from "@/items/navApps";
import { squarePicture } from "@/join/picture";
import { offerFor, thisDevice } from "@/join/plan";
import { openedByAndroidApp } from "@/lib/appLaunch";
import { isStandaloneDisplay } from "@/lib/installPrompt";
import { useAuthStore } from "@/store/authStore";
import { toast } from "@/store/toastStore";
import { useUploadStore } from "@/store/uploadStore";
import { apiErrorMessage } from "@/utils/apiError";

import { AppMark } from "./parts";

/** The first days here, and what's offered once they're over. */

type Def = Omit<BoardTile, "key" | "label">;
type Person = TodayBeginning["people"][number];

const HELLO = "Hi! 👋";

/** A few things worth asking, by the apps there are. One that ends in "…" is
 *  put in the box to finish; the others are asked at once. */
export function firstQuestions(has: (app: string) => boolean): string[] {
  return [
    ...(has("tasks") ? ["Remind me tomorrow to…"] : []),
    ...(has("recipes") ? ["Three easy dinners for this week"] : ["What can I cook with eggs and rice?"]),
    "Help me write a birthday message",
    "Ideas for a rainy afternoon",
  ].slice(0, 3);
}

export function beginningTile(data: TodayBeginning): Def {
  const extra = [data.photo, data.ask].filter(Boolean).length;
  return {
    w: 2,
    // At least; it grows with what's in it.
    h: (data.people.length ? 2 : 1) + (extra ? 2 : 0),
    full: true,
    fixed: true,
    hugs: true,
    body: () => <Beginning data={data} />,
  };
}

function Beginning({ data }: { data: TodayBeginning }) {
  const qc = useQueryClient();
  const close = async () => {
    qc.setQueryData<TodayData>(["today"], (d) => d && { ...d, beginning: null });
    try {
      await beginningApi.close();
    } catch {
      // Not saved: it comes back next time, which is the honest outcome.
      void qc.invalidateQueries({ queryKey: ["today"] });
    }
  };
  return (
    <div data-testid="today-beginning" className="grid">
      <Tile title="Make yourself at home" aside={<IconButton label="Close this for good" icon={X} onClick={() => void close()} className="!-my-2 !-mr-2" />}>
        {data.people.length > 0 && <People people={data.people} more={data.more} />}
        {(data.photo || data.ask) && (
          <div className="bg-more" data-two={(data.photo && data.ask) || undefined}>
            {data.photo && <FirstPhoto />}
            {data.ask && <FirstQuestion />}
          </div>
        )}
      </Tile>
    </div>
  );
}

// ------------------------------------------------------------- who's here

function People({ people, more }: { people: Person[]; more: number }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<Record<string, boolean>>({});
  const look = () => qc.invalidateQueries({ queryKey: ["today"] });
  const greeted = (p: Person) => said[p.id] ?? p.hi;

  const hi = async (p: Person) => {
    setBusy(p.id);
    try {
      const room = await roomsApi.openDm([p.id]);
      const sent = await roomsApi.send(room.id, { body: HELLO });
      setSaid((s) => ({ ...s, [p.id]: true }));
      // The last one: a moment to see it land before this part goes.
      const t = window.setTimeout(() => void look(), 6000);
      toast.success(`Said hi to ${p.name}`, {
        action: {
          label: "Undo",
          onClick: () => {
            window.clearTimeout(t);
            setSaid((s) => ({ ...s, [p.id]: false }));
            void roomsApi.deleteMessage(sent.id).then(look, () => void toast.error("Couldn't take it back."));
          },
        },
      });
    } catch (e) {
      toast.error(apiErrorMessage(e, "That didn't go. Try again in a moment."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <p className="tl-second !whitespace-normal">Who's here. Tap somebody to say hi.</p>
      <ul className="bg-people" aria-label="Who's here">
        <MyPicture />
        {people.map((p) => {
          const done = greeted(p);
          return (
            <li key={p.id}>
              {done ? (
                <Link to="/rooms" className="bg-person" data-done aria-label={`You said hi to ${p.name}. Open Rooms`}>
                  <Face p={p} done />
                  <span className="bg-name">{p.name}</span>
                </Link>
              ) : (
                <button type="button" className="bg-person" disabled={busy === p.id} aria-busy={busy === p.id || undefined} aria-label={`Say hi to ${p.name}`} onClick={() => void hi(p)}>
                  <Face p={p} />
                  <span className="bg-name">{p.name}</span>
                </button>
              )}
            </li>
          );
        })}
        {more > 0 && (
          <li>
            <Link to="/rooms" className="bg-person" aria-label={`${more} more, in Rooms`}>
              <span className="bg-face bg-count">+{more}</span>
              <span className="bg-name">In Rooms</span>
            </Link>
          </li>
        )}
      </ul>
    </>
  );
}

function Face({ p, done }: { p: Person; done?: boolean }) {
  return (
    <span className="bg-face">
      <UserAvatar name={p.name} userId={p.id} avatarUrl={p.avatar_url} color={p.color} size={56} initialsCount={2} title="" />
      <span className="bg-badge" data-done={done || undefined} aria-hidden>
        {done ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : "👋"}
      </span>
    </span>
  );
}

/** Yourself first, until the others can see what you look like. */
function MyPicture() {
  const me = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  if (!me || me.avatar_url) return null;
  const pick = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    try {
      setUser(await authApi.uploadAvatar(await squarePicture(file)));
      toast.success("That's you now.");
    } catch (e) {
      toast.error(apiErrorMessage(e, "That picture didn't work. Try another one."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li>
      <button type="button" className="bg-person" disabled={busy} aria-label="Add a picture of you" onClick={() => input.current?.click()}>
        <span className="bg-face">
          <UserAvatar name={me.username} userId={me.id} color={me.avatar_color} size={56} initialsCount={2} title="" />
          <span className="bg-badge" aria-hidden>
            <Camera className="h-3.5 w-3.5" />
          </span>
        </span>
        <span className="bg-name">You</span>
      </button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        className="hidden"
        aria-hidden
        tabIndex={-1}
        onChange={(e) => {
          void pick(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </li>
  );
}

// ------------------------------------------------------------- a photo, a question

function FirstPhoto() {
  const input = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const start = useUploadStore((s) => s.startUploads);
  return (
    <section className="bg-part" aria-label="Add a photo">
      <p className="tl-second !whitespace-normal">Photos are only yours, until you share them.</p>
      <Button size="sm" className="self-start" leftIcon={<ImagePlus className="h-4 w-4" aria-hidden />} onClick={() => input.current?.click()}>
        Add a photo
      </Button>
      <input
        ref={input}
        type="file"
        multiple
        accept="image/*,video/*,.heic,.heif,.dng,.mov"
        className="hidden"
        aria-hidden
        tabIndex={-1}
        data-testid="beginning-photo"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (!files.length) return;
          start({ files, scope: "mine", folderId: null, route: "camera" });
          // Where they turn up, and how far they are.
          navigate("/photos");
        }}
      />
    </section>
  );
}

function FirstQuestion() {
  const navigate = useNavigate();
  const { all } = useAllApps();
  const questions = firstQuestions((id) => all.some((a) => a.id === id));
  return (
    <section className="bg-part" aria-label="Try asking Promptly something">
      <p className="tl-second !whitespace-normal">Ask Promptly anything. Something like:</p>
      <div className="flex flex-wrap gap-2">
        {questions.map((q) => (
          <button key={q} type="button" className="ui-chip" onClick={() => (toFinish(q) ? ask({ text: q.replace(/…$/, " "), send: false }) : askInChat(q, navigate))}>
            {q}
          </button>
        ))}
      </div>
    </section>
  );
}

// ------------------------------------------------------------- offered later

const OFFER: Record<OfferKey, { title: string; words: string; go: string; icon: typeof Images; app?: string }> = {
  photos: { title: "Keep your photos safe", words: "Every photo you take, copied here by itself. Only yours until you share them.", go: "Show me how", icon: Images, app: "photos" },
  passwords: { title: "Your password vault", words: "Your passwords in one safe place, filled in for you when you sign in somewhere. Nobody else can open them.", go: "Set it up", icon: KeyRound, app: "passwords" },
  notifications: { title: "Hear when it matters", words: "A message, a reminder, a plan that changed.", go: "Turn on", icon: BellIcon },
};

/** One quiet card, some days after joining: what takes a little longer. */
export function useOfferTile(offers: OfferKey[] | undefined): Def | undefined {
  const qc = useQueryClient();
  const [gone, setGone] = useState(false);
  const device = thisDevice();
  const what = offers?.length ? offerFor(offers, { device, inApp: device !== "computer" && (isStandaloneDisplay() || openedByAndroidApp()), secure: window.isSecureContext }) : undefined;
  if (!what || gone) return undefined;
  const o = OFFER[what];
  const say = async (said: "no" | "later") => {
    setGone(true);
    try {
      qc.setQueryData(JOIN_SETUP_KEY, await joinApi.offer(what, said));
      await qc.invalidateQueries({ queryKey: ["today"] });
    } catch {
      toast.error("Couldn't save that. Try again in a moment.");
    }
    setGone(false);
  };
  return {
    w: 1,
    h: 2,
    full: true,
    fixed: true,
    body: () => (
      <div data-testid="today-offer" data-offer={what} className="grid">
        <Tile
          mark={o.app ? <AppMark app={o.app} /> : <Mark icon={o.icon} colour={APP_COLOURS.settings} size={22} />}
          title={o.title}
          aside={<IconButton label="No thanks. Don't offer this again" icon={X} onClick={() => void say("no")} className="!-my-2 !-mr-2" />}
          actions={
            <>
              <Link to={`/welcome?for=${what}`} className="ui-btn ui-reach" data-variant="secondary" data-size="sm">
                {o.go}
              </Link>
              <Button size="sm" variant="ghost" onClick={() => void say("later")}>
                Later
              </Button>
            </>
          }
        >
          <p className="tl-second !whitespace-normal">{o.words}</p>
        </Tile>
      </div>
    ),
  };
}
