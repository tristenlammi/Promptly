import { useQueryClient } from "@tanstack/react-query";
import { Mic, MicOff, MonitorUp, PhoneOff, RotateCcw, Video, Volume2, VolumeX } from "lucide-react";
import type { ComponentType } from "react";
import { useMatch, useNavigate } from "react-router-dom";

import type { Bootstrap } from "@/api/rooms";
import { Button } from "@/components/shared/Button";
import { findChannel } from "@/rtc/ui/directory";
import { useVoiceUi } from "@/rtc/ui/uiStore";
import { voice } from "@/rtc/voice/actions";
import { hasAndroidSoundPicker, openSoundPicker } from "@/rtc/voice/androidApp";
import { useVoice } from "@/rtc/voice/hooks";

import { BOOTSTRAP_KEY } from "../cache";

export const canShare = () => typeof navigator !== "undefined" && !!navigator.mediaDevices && "getDisplayMedia" in navigator.mediaDevices;

export function Round({ label, icon: Icon, onClick, on, danger, disabled, why }: { label: string; icon: ComponentType; onClick: () => void; on?: boolean; danger?: boolean; disabled?: boolean; why?: string }) {
  return (
    <button type="button" className="rm-round ui-reach" aria-label={label} title={why ?? label} aria-pressed={danger ? undefined : on} data-on={on || undefined} data-danger={danger || undefined} disabled={disabled} onClick={onClick}>
      <Icon aria-hidden />
    </button>
  );
}

/** Mute, sound, camera, screen, leave: small in the card, large in the room. */
export function VoiceButtons({ phone, sound, onLeave }: { phone: boolean; sound: boolean; onLeave?: () => void }) {
  const s = useVoice((v) => ({ status: v.status, muted: v.muted, deafened: v.deafened, serverMuted: v.serverMuted, serverDeafened: v.serverDeafened, canTalk: v.canTalk, canVideo: v.canVideo, camera: v.camera, live: v.live, remote: v.remote }));
  const openGoLive = useVoiceUi((v) => v.openGoLive);
  const on = s.status === "connected";
  const silent = s.muted || s.deafened || s.serverMuted || !s.canTalk;
  const picks = phone && s.remote && hasAndroidSoundPicker();
  return (
    <>
      <Round
        label={silent ? "Unmute" : "Mute"}
        icon={silent ? MicOff : Mic}
        on={silent}
        disabled={s.serverMuted || !s.canTalk}
        why={s.serverMuted ? "You were muted for everyone" : !s.canTalk ? "You can only listen here" : undefined}
        onClick={() => void (s.deafened ? voice.setDeafened(false) : voice.toggleMute())}
      />
      {/* With the phone's app holding the sound, the camera would need this page. */}
      {!s.remote && <Round label={s.camera ? "Turn the camera off" : "Turn the camera on"} icon={Video} on={s.camera} disabled={!on || !s.canVideo} why={s.canVideo || !on ? undefined : "Cameras are off in this room"} onClick={() => void voice.setCamera(!s.camera)} />}
      {!phone && canShare() && <Round label={s.live ? "Stop sharing the screen" : "Share the screen"} icon={MonitorUp} on={s.live} disabled={!on || !s.canVideo} why={s.canVideo || !on ? undefined : "Sharing is off in this room"} onClick={() => (s.live ? void voice.stopLive() : openGoLive())} />}
      {(sound || phone) && (picks ? <Round label="Where the sound goes" icon={Volume2} onClick={openSoundPicker} /> : <Round label={s.deafened ? "Turn the sound on" : "Turn the sound off"} icon={s.deafened || s.serverDeafened ? VolumeX : Volume2} on={s.deafened || s.serverDeafened} disabled={s.serverDeafened} why={s.serverDeafened ? "Your sound was turned off" : undefined} onClick={() => void voice.toggleDeafen()} />)}
      <Round
        label="Leave"
        icon={PhoneOff}
        danger
        onClick={() => {
          void voice.leave();
          onLeave?.();
        }}
      />
    </>
  );
}

/** The voice room you're in, while you look at something else in Rooms. */
export function VoiceCard({ b, phone }: { b: Bootstrap; phone: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const openId = useMatch("/rooms/r/:roomId")?.params.roomId ?? null;
  const s = useVoice((v) => ({ status: v.status, roomId: v.roomId ?? v.joiningRoomId, blocked: v.audioBlocked }));
  // Its own page has the same buttons, larger.
  if (s.status === "idle" || !s.roomId || openId === s.roomId) return null;
  const at = findChannel(b, s.roomId) ?? findChannel(qc.getQueryData<Bootstrap>(BOOTSTRAP_KEY), s.roomId);
  const name = at?.room.name ?? "the voice room";
  const lost = s.status === "lost";
  const words = lost ? `${name} lost its connection` : s.status === "joining" ? `Going into ${name}…` : s.status === "reconnecting" ? "Connecting again…" : `You're in ${name}`;
  return (
    <section className="rm-voicecard" aria-label="Your voice room" data-state={s.status}>
      <button type="button" className="rm-voicecard-name" onClick={() => navigate(`/rooms/r/${s.roomId}`)}>
        <span role="status">{words}</span>
      </button>
      {s.blocked && s.status === "connected" && (
        <Button size="sm" className="mb-2" leftIcon={<VolumeX className="h-4 w-4" />} onClick={() => void voice.resumeAudio()}>
          Turn the sound on
        </Button>
      )}
      <div className="rm-rounds">
        {lost ? (
          <>
            <Round label="Go in again" icon={RotateCcw} onClick={() => void voice.rejoin()} />
            <Round label="Leave" icon={PhoneOff} danger onClick={() => void voice.leave()} />
          </>
        ) : (
          <VoiceButtons phone={phone} sound={false} />
        )}
      </div>
    </section>
  );
}
