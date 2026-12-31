/**
 * In a voice room: everybody as a tile, whoever talks with a green edge,
 * cameras and shared screens, and the buttons you need. Before you go in it
 * says who's there. There's nothing to write here: the group's chat is beside
 * it, or one step back on a phone.
 */
import { ChevronDown, Eye, Hand, Maximize2, Mic, Minimize2, MonitorUp, PictureInPicture2, RectangleHorizontal, UserPlus, Volume2, X } from "lucide-react";
import { useCallback, useContext, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";

import type { Bootstrap, Room } from "@/api/rooms";
import type { VoiceMember } from "@/api/voiceChannels";
import { Button } from "@/components/shared/Button";
import { IconButton } from "@/components/shared/IconButton";
import { BackContext, PageHeader } from "@/components/shared/PageHeader";
import { inCallHere, useCallStore } from "@/rtc/call/store";
import { MemberIcons, SignalIcon, signalLevel, VoiceAvatar } from "@/rtc/ui/bits";
import { useChannelMembers, useSpeaking } from "@/rtc/ui/directory";
import { useVoiceUi } from "@/rtc/ui/uiStore";
import { voice } from "@/rtc/voice/actions";
import { useVoice, useVoiceSettings } from "@/rtc/voice/hooks";
import { VideoTrackView } from "@/rtc/voice/VideoTrackView";
import { cn } from "@/utils/cn";

import { shortName, userName } from "../cache";
import { isManager, type Chat } from "../chats";
import { goIn, shutWords, usePlaceMenu } from "../placeActions";
import { tilesAcross } from "../places";
import { AddPeople } from "./Info";
import { UserAvatar } from "./ui";
import { VoiceButtons } from "./VoiceCard";

const PHONE_WARNED_KEY = "promptly.voice.phoneWarned";
const APP_NOTED_KEY = "promptly.voice.appNoted";

type Focus = { kind: "screen" | "camera"; userId: string } | null;

/** Something said once on this device, until it's put away. */
function useOnce(key: string): [boolean, () => void] {
  const [seen, setSeen] = useState(() => {
    try {
      return window.localStorage.getItem(key) === "1";
    } catch {
      return true;
    }
  });
  return [
    seen,
    () => {
      setSeen(true);
      try {
        window.localStorage.setItem(key, "1");
      } catch {
        /* said again next time */
      }
    },
  ];
}

/** On a phone: what happens when the screen locks. */
function PhoneNote({ app, joining }: { app: boolean; joining: boolean }) {
  const [seen, done] = useOnce(app ? APP_NOTED_KEY : PHONE_WARNED_KEY);
  const handing = app && joining;
  if (seen && !handing) return null;
  return (
    <div className="rm-hint mx-3 mt-1" role="status">
      <p>
        {handing
          ? "The Promptly app takes over, so you stay in with the screen off…"
          : app
            ? "You can lock your phone or use another app. Mute and Leave are in the notification too."
            : "This may stop when you lock your phone or leave this page. With the Promptly app for Android it keeps going."}
      </p>
      {!handing && <IconButton label="Put this away" icon={X} onClick={done} />}
    </div>
  );
}

/** The screen stays on while you're in it on this page. */
function useScreenOn(on: boolean) {
  useEffect(() => {
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
    if (!on || !nav.wakeLock) return;
    let lock: { release: () => Promise<void> } | null = null;
    let gone = false;
    const take = () => {
      if (document.visibilityState !== "visible") return;
      nav.wakeLock!.request("screen").then(
        (l) => {
          if (gone) void l.release();
          else lock = l;
        },
        () => undefined,
      );
    };
    take();
    document.addEventListener("visibilitychange", take);
    return () => {
      gone = true;
      document.removeEventListener("visibilitychange", take);
      void lock?.release().catch(() => undefined);
    };
  }, [on]);
}

export function VoiceRoom({ b, chat, room, phone }: { b: Bootstrap; chat: Chat; room: Room; phone: boolean }) {
  const navigate = useNavigate();
  const back = useContext(BackContext);
  const group = chat.group!;
  const may = isManager(chat);
  const meId = b.me.id;
  const { items, shown } = usePlaceMenu(b, chat);
  const [adding, setAdding] = useState(false);
  const s = useVoice((v) => ({ status: v.status, roomId: v.roomId, joiningRoomId: v.joiningRoomId, connection: v.connection, watching: v.watching, remote: v.remote, blocked: v.audioBlocked }));
  const here = s.roomId === room.id && s.status !== "idle";
  const members = useChannelMembers(room.id);
  const theatre = useVoiceUi((v) => v.theatre);
  const setTheatre = useVoiceUi((v) => v.setTheatre);
  const openSettings = useVoiceUi((v) => v.openSettings);
  const openMenu = useVoiceUi((v) => v.openPersonMenu);
  const onCall = useCallStore(inCallHere);
  const { prefs } = useVoiceSettings();
  const [focus, setFocus] = useState<Focus>(null);
  const joining = s.joiningRoomId === room.id;
  const shut = here ? null : shutWords(room, members.length, may);

  // The screen you watch is the large one, until it stops.
  useEffect(() => {
    if (s.watching) setFocus({ kind: "screen", userId: s.watching });
    else setFocus((f) => (f?.kind === "screen" ? null : f));
  }, [s.watching]);
  useEffect(() => {
    if (here) return;
    setFocus(null);
    setTheatre(false);
  }, [here, setTheatre]);
  useEffect(() => {
    if (!theatre) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.fullscreenElement) setTheatre(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [theatre, setTheatre]);
  useEffect(() => () => setTheatre(false), [setTheatre]);
  useScreenOn(phone && here && s.status === "connected" && !s.remote);

  const onPerson = useCallback(
    (e: MouseEvent<HTMLElement>, userId: string) => {
      e.preventDefault();
      openMenu({ userId, roomId: room.id, anchor: e.currentTarget, point: e.type === "contextmenu" && e.clientX ? { x: e.clientX, y: e.clientY } : null });
    },
    [openMenu, room.id],
  );
  const viewers = (id: string) => members.filter((m) => m.watching === id).length;

  const manage = items(room);
  const header = (
    <PageHeader
      className="rm-head"
      backIcon={phone ? ChevronDown : undefined}
      onBack={back ?? undefined}
      title={
        <div className="rm-title" data-plain>
          <span>
            <b>{room.name}</b>
            <small>{chat.title}</small>
          </span>
        </div>
      }
      end={
        <>
          {here && s.status === "connected" && signalLevel(s.connection) === "poor" && (
            <span className="ui-small inline-flex items-center gap-1.5 px-2">
              <SignalIcon level="poor" /> Weak connection
            </span>
          )}
          {may && <IconButton label={`Add someone to ${chat.title}`} icon={UserPlus} onClick={() => setAdding(true)} />}
        </>
      }
      more={[{ label: "Microphone and sound", icon: Mic, onSelect: openSettings }, ...(manage.length ? [{ type: "divider" as const }, ...manage] : [])]}
    />
  );

  const names = members.map((m) => shortName(b.users, m.user_id));
  const lobby = (
    <div className="rm-lobby">
      {members.length > 0 ? (
        <ul aria-label={`In ${room.name}`}>
          {members.map((m) => (
            <Waiting key={m.user_id} b={b} roomId={room.id} m={m} />
          ))}
        </ul>
      ) : (
        <span className="rm-lobby-mark" aria-hidden>
          <Volume2 />
        </span>
      )}
      <p className="rm-lobby-words">{members.length === 0 ? "Nobody is here yet" : members.length === 1 ? `${names[0]} is here` : `${members.length} people are here`}</p>
      {shut ? (
        <p className="ui-small">{shut}</p>
      ) : (
        <>
          <Button variant="primary" onClick={() => goIn(room, may)} loading={joining} className="min-w-[132px]">
            Go in
          </Button>
          <p className="ui-small">{onCall ? "Going in ends the call you're in." : s.status !== "idle" && s.roomId !== room.id ? "You leave the voice room you're in now." : "You can look at other things while you talk."}</p>
        </>
      )}
    </div>
  );

  const tiles: { key: string; node: ReactNode }[] = [];
  for (const m of members) {
    if (focus?.kind !== "camera" || focus.userId !== m.user_id) tiles.push({ key: `p-${m.user_id}`, node: <PersonTile b={b} roomId={room.id} m={m} me={m.user_id === meId} onMenu={onPerson} onFocus={() => setFocus({ kind: "camera", userId: m.user_id })} /> });
  }
  for (const m of members) {
    if (m.live && !(focus?.kind === "screen" && focus.userId === m.user_id)) tiles.push({ key: `s-${m.user_id}`, node: <StreamTile b={b} m={m} me={m.user_id === meId} viewers={viewers(m.user_id)} /> });
  }

  const stage = (
    <div className="rm-stage" data-testid="voice-stage">
      {phone && <PhoneNote key={String(s.remote)} app={s.remote} joining={s.status === "joining"} />}
      {s.blocked && s.status === "connected" && (
        <div className="rm-hint mx-3 mt-1" role="status">
          <p>Your browser paused the sound.</p>
          <Button size="sm" onClick={() => void voice.resumeAudio()}>
            Turn it on
          </Button>
        </div>
      )}
      {(s.status === "reconnecting" || s.status === "lost") && (
        <div className="rm-hint mx-3 mt-1" role="status">
          <p>{s.status === "lost" ? "The connection was lost." : "Connecting again…"}</p>
          {s.status === "lost" && (
            <Button size="sm" onClick={() => void voice.rejoin()}>
              Go in again
            </Button>
          )}
        </div>
      )}
      {focus ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2.5 px-3 pb-1">
          <div className="min-h-0 flex-1">
            <FocusView b={b} roomId={room.id} focus={focus} meId={meId} viewers={focus.kind === "screen" ? viewers(focus.userId) : 0} phone={phone} onClose={() => (focus.kind === "screen" ? void voice.watch(null) : setFocus(null))} />
          </div>
          {tiles.length > 0 && !theatre && (
            <div className="rm-tiles-row promptly-scroll">
              {tiles.map((t) => (
                <div key={t.key}>{t.node}</div>
              ))}
            </div>
          )}
        </div>
      ) : phone ? (
        <div className="rm-tiles promptly-scroll" data-across={tilesAcross(tiles.length)} data-testid="voice-grid">
          {tiles.map((t) => (
            <div key={t.key}>{t.node}</div>
          ))}
        </div>
      ) : (
        <TileGrid tiles={tiles} />
      )}
      <div className="rm-rounds rm-rounds-large">
        <VoiceButtons phone={phone} sound onLeave={phone ? () => navigate(`/rooms/g/${chat.id}`, { replace: true }) : undefined} />
        {phone && prefs.input_mode === "ptt" && !s.remote && <HoldToTalk />}
      </div>
    </div>
  );

  const view = (
    <section className={cn("rm-voice", theatre && "fixed inset-0 z-[70]")} aria-label={`Voice room ${room.name}`} data-testid="voice-room" data-theatre={theatre || undefined}>
      {header}
      {here ? stage : lobby}
      <AddPeople b={b} open={adding} group={group} title={chat.title} onClose={() => setAdding(false)} />
      {shown}
    </section>
  );
  // Theatre covers the whole window: drawn above every layout.
  return theatre ? createPortal(<div className="rm">{view}</div>, document.body) : view;
}

function Waiting({ b, roomId, m }: { b: Bootstrap; roomId: string; m: VoiceMember }) {
  const speaking = useSpeaking(roomId, m.user_id);
  return (
    <li>
      <VoiceAvatar user={b.users[m.user_id]} size={56} speaking={speaking} className="[--voice-ring-gap:var(--bg)]" />
      <span>{m.user_id === b.me.id ? "You" : shortName(b.users, m.user_id)}</span>
      <MemberIcons m={m} />
    </li>
  );
}

function PersonTile({ b, roomId, m, me, onMenu, onFocus }: { b: Bootstrap; roomId: string; m: VoiceMember; me: boolean; onMenu: (e: MouseEvent<HTMLElement>, userId: string) => void; onFocus: () => void }) {
  const speaking = useSpeaking(roomId, m.user_id);
  const track = useVoice((v) => ({ of: me ? v.cameraTrack : (v.peers[m.user_id]?.camera ?? null) })).of;
  const name = me ? "You" : userName(b.users, m.user_id);
  return (
    <div className="rm-tile" data-speaking={speaking || undefined} data-camera={track ? "" : undefined} data-testid="voice-tile" onContextMenu={(e) => onMenu(e, m.user_id)} onDoubleClick={track ? onFocus : undefined}>
      {track ? <VideoTrackView track={track} label={me ? "Your camera" : `${name}'s camera`} fit="cover" mirror={me} className="absolute inset-0 h-full w-full bg-black" /> : <UserAvatar user={b.users[m.user_id]} size={74} />}
      <button type="button" className="rm-tile-name" aria-haspopup="dialog" onClick={(e) => onMenu(e, m.user_id)}>
        <MemberIcons m={m} className="!text-current" />
        <span>{name}</span>
        {speaking && <span className="sr-only">, talking</span>}
      </button>
      {track && (
        <button type="button" className="rm-tile-large" aria-label={me ? "Make your camera large" : `Make ${name}'s camera large`} title="Make it large" onClick={onFocus}>
          <Maximize2 aria-hidden />
        </button>
      )}
    </div>
  );
}

function StreamTile({ b, m, me, viewers }: { b: Bootstrap; m: VoiceMember; me: boolean; viewers: number }) {
  const { track, audio } = useVoice((v) => ({ track: me ? v.liveTrack : null, audio: me ? v.liveAudio : null }));
  const name = shortName(b.users, m.user_id);
  return (
    <div className="rm-tile rm-tile-screen" data-testid="voice-screen">
      {track && <VideoTrackView track={track} label="Your screen" className="absolute inset-0 h-full w-full opacity-50" />}
      <div className="relative flex flex-col items-center gap-2.5 px-3 text-center">
        <MonitorUp aria-hidden className="h-6 w-6" />
        <p className="text-[15px] font-semibold leading-snug">{me ? "You're sharing your screen" : `${name} is sharing a screen`}</p>
        {me && audio === false && <p className="text-[13px]">Without its sound</p>}
        <Button size="sm" onClick={() => void (me ? voice.stopLive() : voice.watch(m.user_id))} aria-label={me ? undefined : `Watch ${name}'s screen`}>
          {me ? "Stop sharing" : "Watch"}
        </Button>
        {viewers > 0 && <p className="text-[13px]">{viewers} watching</p>}
      </div>
    </div>
  );
}

/** One camera or screen, large. */
function FocusView({ b, roomId, focus, meId, viewers, phone, onClose }: { b: Bootstrap; roomId: string; focus: NonNullable<Focus>; meId: string; viewers: number; phone: boolean; onClose: () => void }) {
  const me = focus.userId === meId;
  const track = useVoice((v) => ({ of: focus.kind === "screen" ? (me ? v.liveTrack : (v.peers[focus.userId]?.screen ?? null)) : me ? v.cameraTrack : (v.peers[focus.userId]?.camera ?? null) })).of;
  const { volume, sound } = useVoice((v) => ({ volume: v.streamVolume, sound: !!v.peers[focus.userId]?.streamAudio }));
  const theatre = useVoiceUi((v) => v.theatre);
  const setTheatre = useVoiceUi((v) => v.setTheatre);
  const speaking = useSpeaking(roomId, focus.userId);
  const box = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const name = shortName(b.users, focus.userId);
  const pip = typeof document !== "undefined" && "pictureInPictureEnabled" in document && document.pictureInPictureEnabled;
  useEffect(() => {
    const on = () => setFull(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void box.current?.requestFullscreen?.().catch(() => undefined);
  };
  const popOut = () => {
    const v = box.current?.querySelector("video");
    if (!v) return;
    if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => undefined);
    else void v.requestPictureInPicture().catch(() => undefined);
  };
  const label = focus.kind === "screen" ? (me ? "Your screen" : `${name}'s screen`) : me ? "Your camera" : `${name}'s camera`;
  const theirs = focus.kind === "screen" && !me;
  return (
    <div ref={box} className="rm-large" data-speaking={(focus.kind === "camera" && speaking) || undefined} onDoubleClick={toggleFull} data-testid="voice-focus">
      {track ? <VideoTrackView track={track} label={label} fit="contain" mirror={focus.kind === "camera" && me} className="h-full w-full" /> : <p className="text-[14px]">One moment…</p>}
      <div className="rm-large-bar" data-top="">
        <span className="min-w-0 truncate font-semibold">{label}</span>
        {viewers > 0 && (
          <span className="inline-flex shrink-0 items-center gap-1.5">
            <Eye aria-hidden className="h-4 w-4" /> {viewers} watching
          </span>
        )}
        <Tool className="ml-auto" icon={X} label={theirs ? "Stop watching" : "Make it small again"} onClick={onClose} />
      </div>
      <div className="rm-large-bar">
        {theirs && sound && (
          <label className="flex items-center gap-2">
            <Volume2 aria-hidden className="h-4 w-4" />
            <input type="range" min={0} max={200} step={5} value={volume} aria-label="Loudness of the screen" aria-valuetext={`${volume}%`} onChange={(e) => void voice.setStreamVolume(Number(e.target.value))} className="w-28 accent-white" />
          </label>
        )}
        {theirs && !sound && <span>Without sound</span>}
        <span className="ml-auto flex items-center gap-1.5">
          {!phone && <Tool icon={RectangleHorizontal} label={theatre ? "Back to the room" : "Fill the window"} on={theatre} onClick={() => setTheatre(!theatre)} />}
          {pip && track && <Tool icon={PictureInPicture2} label="In a small window" onClick={popOut} />}
          <Tool icon={full ? Minimize2 : Maximize2} label={full ? "Leave full screen" : "Full screen"} onClick={toggleFull} />
        </span>
      </div>
    </div>
  );
}

function Tool({ icon: Icon, label, onClick, on, className }: { icon: typeof X; label: string; onClick: () => void; on?: boolean; className?: string }) {
  return (
    <button type="button" className={cn("rm-tool ui-reach", className)} aria-label={label} title={label} aria-pressed={on} onClick={onClick}>
      <Icon aria-hidden />
    </button>
  );
}

function HoldToTalk() {
  const [down, setDown] = useState(false);
  const press = (on: boolean) => {
    setDown(on);
    void voice.pushToTalk(on);
  };
  return (
    <button
      type="button"
      aria-label="Hold to talk"
      aria-pressed={down}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        press(true);
      }}
      onPointerUp={() => press(false)}
      onPointerCancel={() => press(false)}
      onKeyDown={(e) => (e.key === " " || e.key === "Enter") && !e.repeat && press(true)}
      onKeyUp={(e) => (e.key === " " || e.key === "Enter") && press(false)}
      className={cn(
        "inline-flex h-14 basis-full items-center justify-center gap-2 rounded-full text-[15px] font-semibold",
        down ? "bg-[#15803d] text-white" : "bg-[var(--surface-2)] text-[var(--text)]",
      )}
    >
      <Hand className="h-5 w-5" /> {down ? "Talking…" : "Hold to talk"}
    </button>
  );
}

/** Tiles at 16:9, as big as the stage allows: picks the number of columns
 *  that gives the largest tiles, then centres them. */
function TileGrid({ tiles }: { tiles: { key: string; node: ReactNode }[] }) {
  const count = tiles.length;
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 450 });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const gap = 12;
  let best = { cols: 1, tileW: 0 };
  for (let cols = 1; cols <= Math.max(1, count); cols++) {
    const rows = Math.ceil(count / cols);
    const byW = (size.w - gap * (cols - 1)) / cols;
    const byH = ((size.h - gap * (rows - 1)) / rows) * (16 / 9);
    const tileW = Math.min(byW, byH);
    if (tileW > best.tileW) best = { cols, tileW };
  }
  // Many people on a small stage: a scrolling grid of a sensible minimum.
  const tileW = Math.max(best.tileW, Math.min(220, size.w));
  return (
    <div ref={box} className="promptly-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-1" data-testid="voice-grid">
      <div className="flex min-h-full flex-wrap content-center items-center justify-center" style={{ gap }}>
        {tiles.map((t) => (
          <div key={t.key} className="aspect-video" style={{ width: Math.floor(tileW) }}>
            {t.node}
          </div>
        ))}
      </div>
    </div>
  );
}
