import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import type { Bootstrap, Room } from "@/api/rooms";
import { voiceApi, type VoiceChannelSettings, type VoiceQuality } from "@/api/voiceChannels";
import { Dialog } from "@/components/shared/Dialog";
import { Field, Select } from "@/components/shared/Field";
import { ToggleRow } from "@/components/shared/Toggle";
import { QUALITY_WORDS } from "@/rtc/ui/words";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { patchRoom } from "../cache";

const DEFAULTS: VoiceChannelSettings = { user_limit: 0, quality: "good", bitrate: 64, join_role: "member", talk_role: "member", video: true, alone_minutes: 15 };
const ALONE = [5, 15, 30, 60];

/** Who may go into a voice room and how it sounds, for those who look after
 *  the group. What you change is kept at once. */
export function VoiceRoomSettings({ b, room, onClose }: { b: Bootstrap; room: Room | null; onClose: () => void }) {
  const qc = useQueryClient();
  // While it closes it still shows what it was about.
  const last = useRef(room);
  if (room) last.current = room;
  const shown = last.current;
  if (!shown) return null;
  const v = shown.voice ?? DEFAULTS;
  const most = b.voice_limits?.max_participants ?? 30;

  const save = async (patch: Parameters<typeof voiceApi.patchSettings>[1]) => {
    const before = shown.voice;
    patchRoom(qc, shown.id, (r) => ({ ...r, voice: { ...(r.voice ?? DEFAULTS), ...patch } as VoiceChannelSettings }));
    try {
      const got = await voiceApi.patchSettings(shown.id, patch);
      patchRoom(qc, shown.id, (r) => ({ ...r, voice: got }));
    } catch (err) {
      patchRoom(qc, shown.id, (r) => ({ ...r, voice: before }));
      toast.error(apiErrorMessage(err, "That couldn't be kept. Try again."));
    }
  };

  return (
    <Dialog open={!!room} onClose={onClose} title={shown.name} size="sm">
      <div className="flex flex-col gap-4 pb-2">
        <Field label="How many people">
          <Select value={String(v.user_limit)} onChange={(e) => void save({ user_limit: Number(e.target.value) })}>
            <option value="0">As many as like</option>
            {Array.from({ length: Math.max(0, most - 1) }, (_, i) => i + 2).map((n) => (
              <option key={n} value={n}>
                {n} people
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Who can go in">
          <Select value={v.join_role} onChange={(e) => void save({ join_role: e.target.value as "member" | "admin" })}>
            <option value="member">Everyone in the group</option>
            <option value="admin">Only who looks after the group</option>
          </Select>
        </Field>
        <Field label="Who can talk" hint={v.talk_role === "admin" ? "Everyone else can go in and listen." : undefined}>
          <Select value={v.talk_role} onChange={(e) => void save({ talk_role: e.target.value as "member" | "admin" })}>
            <option value="member">Everyone in it</option>
            <option value="admin">Only who looks after the group</option>
          </Select>
        </Field>
        <Field label="Sound" hint={QUALITY_WORDS[v.quality].detail}>
          <Select value={v.quality} onChange={(e) => void save({ quality: e.target.value as VoiceQuality })}>
            {(Object.keys(QUALITY_WORDS) as VoiceQuality[]).map((q) => (
              <option key={q} value={q}>
                {QUALITY_WORDS[q].label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Somebody left on their own" hint={v.alone_minutes === null ? undefined : "They're asked first, and it saves a phone's battery."}>
          <Select value={v.alone_minutes === null ? "never" : String(v.alone_minutes)} onChange={(e) => void save({ alone_minutes: e.target.value === "never" ? null : Number(e.target.value) })}>
            {ALONE.map((m) => (
              <option key={m} value={m}>
                Leaves after {m} minutes
              </option>
            ))}
            <option value="never">Stays</option>
          </Select>
        </Field>
        <ToggleRow title="Cameras and screens" detail="People can show themselves and share their screen" checked={v.video} onChange={(on) => void save({ video: on })} className="-mx-3" />
      </div>
    </Dialog>
  );
}
