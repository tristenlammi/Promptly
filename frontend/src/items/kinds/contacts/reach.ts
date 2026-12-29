import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useNavigate } from "react-router-dom";

import { roomsApi } from "@/api/rooms";
import { mailApi } from "@/mail/api";
import { BOOTSTRAP_KEY } from "@/rooms/cache";
import { calls } from "@/rtc/call/actions";
import { toast } from "@/store/toastStore";
import { apiErrorMessage } from "@/utils/apiError";

import { smsHref, telHref } from "./model";
import type { Contact } from "./types";

/*
 * One Message, one Call: the best way there is. On Promptly when they are
 * here, else a text or a phone call, else an email from your own Mail. It
 * is said beforehand which, and the other ways are one hold away.
 */

export type Way = { how: "promptly" | "text" | "email"; to: string };

/** The ways to write to someone, the best first. */
export function waysToWrite(c: Pick<Contact, "phones" | "emails"> | null | undefined, account: string | null, touch: boolean): Way[] {
  const texts = (c?.phones ?? []).filter((p) => p.value.trim() && !/fax|pager/i.test(p.label)).map((p): Way => ({ how: "text", to: p.value }));
  // A mobile takes texts; a landline may not.
  const mobile = c?.phones.find((p) => /mob|cell|iphone/i.test(p.label))?.value;
  texts.sort((a, b) => Number(b.to === mobile) - Number(a.to === mobile));
  const emails = (c?.emails ?? []).filter((e) => e.value.trim()).map((e): Way => ({ how: "email", to: e.value }));
  return [...(account ? [{ how: "promptly", to: account } as Way] : []), ...(touch ? [...texts, ...emails] : [...emails, ...texts])];
}

export function wayLabel(w: Way): string {
  if (w.how === "promptly") return "Chat on Promptly";
  return w.how === "text" ? `Text ${w.to}` : `Email ${w.to}`;
}

/** What Message does, said before it does it. */
export function waySentence(w: Way): string {
  // A number stays on one line.
  const to = w.to.replace(/ /g, "\u00a0");
  if (w.how === "promptly") return "Goes to your chat on Promptly.";
  return w.how === "text" ? `Not on Promptly, so this opens as a text to ${to}.` : `Not on Promptly, so this opens as an email to ${to}.`;
}

export const isTouch = () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;

export function useReach() {
  const navigate = useNavigate();
  const qc = useQueryClient();

  /** The conversation with one or several people on Promptly. */
  const openChat = useCallback(
    async (ids: string[]) => {
      try {
        const room = await roomsApi.openDm(ids);
        await qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
        navigate(`/rooms/r/${room.id}`);
      } catch (e) {
        toast.error(apiErrorMessage(e, "Couldn't open the conversation."));
      }
    },
    [navigate, qc],
  );

  /** A new email in your own Mail, or in the computer's when you have none here. Nothing is sent. */
  const email = useCallback(
    async (to: string[], body = "", subject = "") => {
      const has = await mailApi.overview().then((o) => o.accounts.length > 0, () => false);
      const q = new URLSearchParams({ to: to.join(","), ...(subject ? { subject } : {}), ...(body ? { body } : {}) });
      if (has) navigate(`/mail?compose=1#${q}`);
      else window.location.href = `mailto:${to.map(encodeURIComponent).join(",")}${subject || body ? `?${new URLSearchParams({ ...(subject ? { subject } : {}), ...(body ? { body } : {}) }).toString().replace(/\+/g, "%20")}` : ""}`;
    },
    [navigate],
  );

  const write = useCallback(
    (w: Way, body = "") => {
      if (w.how === "promptly") return void openChat([w.to]);
      if (w.how === "text") window.location.href = `${smsHref(w.to)}${body ? `?&body=${encodeURIComponent(body)}` : ""}`;
      else void email([w.to], body);
    },
    [email, openChat],
  );

  /** Send words now, into your chat. Only ever from a button that says so. */
  const send = useCallback(
    async (user: string, body: string) => {
      const room = await roomsApi.openDm([user]);
      await roomsApi.send(room.id, { body });
      void qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
      return room.id;
    },
    [qc],
  );

  const call = useCallback((account: string | null, phone: string | null, country: string, video = false) => {
    if (account) return void calls.startWith([account], video ? "video" : "audio");
    if (phone) window.location.href = telHref(phone, country);
  }, []);

  return { openChat, email, write, send, call };
}
