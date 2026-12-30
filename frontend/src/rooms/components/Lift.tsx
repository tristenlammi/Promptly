/**
 * A message, lifted out of the chat: everything else steps back, the message
 * glides to where there's room, faces to answer with above it, and under it
 * all you can do. It goes back to its place when you're done.
 */
import { ArrowLeft, Bookmark, CalendarPlus, Copy, CornerUpLeft, CornerUpRight, ImageDown, Link2Off, ListChecks, Pencil, Pin, PinOff, Plus, Smile, Sparkles, Undo2 } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";

import { gifOf, liveOf, pollOf, previewOf, REMIND_CHOICES, voiceOf, type Message } from "@/api/rooms";
import { isTopLayer, lockScroll, pushLayer, removeLayer, trapTab } from "@/components/shared/overlayStack";
import { Popover } from "@/components/shared/Popover";

import { copyText, deleteMessage, remindMe, togglePin, toggleReaction } from "../actions";
import { canEditIn, canUnsendIn, isOutside, rightsIn } from "../apps/model";
import { saidWords, whatOf } from "../chats";
import { EmojiGlyph } from "../customEmoji";
import { QUICK_REACTIONS } from "../emoji";
import { timeOf } from "../format";
import { calm, EASE } from "../motion";
import { planWords } from "../planWords";
import { dayWords } from "../when";
import { canChange, eventOf, noteOf } from "./Bubble";
import type { MessageCtx } from "./ctx";
import { isAnimated, saveGif } from "./GifViews";
import { removePreview } from "./LinkPreviewCard";
import { isImage, isVideo } from "./Pictures";
import { EmojiGrid } from "./ui";
import { savePhotos } from "./Viewer";

interface Item {
  label: string;
  icon: ComponentType<{ className?: string }>;
  run: () => void;
  danger?: boolean;
  /** Stays open: it shows something further. */
  stays?: boolean;
}

const EDGE = 12;
const BAR = 52;
const GAP = 10;

function day(at: string): string {
  const [y, m, d] = at.split("-").map(Number);
  const w = dayWords(new Date(y, m - 1, d));
  return w === "Today" || w === "Tomorrow" ? w.toLowerCase() : w;
}

export function Lift({ m, el, ctx, onClose }: { m: Message; el: HTMLElement; ctx: MessageCtx; onClose: () => void }) {
  const navigate = useNavigate();
  const root = useRef<HTMLDivElement>(null);
  const clone = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const plus = useRef<HTMLButtonElement>(null);
  const [page, setPage] = useState<"main" | "task">("main");
  const [more, setMore] = useState(false);
  const leaving = useRef(false);
  const back = useRef("none");
  const own = m.kind === "user" && m.author_id === ctx.meId;
  const room = ctx.roomOf(m);
  const rights = rightsIn(room);

  const close = useCallback(
    (then?: () => void) => {
      if (leaving.current) return;
      leaving.current = true;
      const done = () => {
        el.style.visibility = "";
        onClose();
        then?.();
      };
      if (calm()) return done();
      const quick: KeyframeAnimationOptions = { duration: 200, easing: EASE, fill: "forwards" };
      root.current?.animate([{ backgroundColor: getComputedStyle(root.current).backgroundColor }, { backgroundColor: "transparent" }], quick);
      for (const x of [bar.current, menu.current]) x?.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(.94)" }], quick);
      const c = clone.current;
      if (!c) return done();
      c.animate([{ transform: back.current }, { transform: "none" }], quick).finished.then(done, done);
    },
    [el, onClose],
  );
  const closeRef = useRef(close);
  closeRef.current = close;

  // Where it stands now, a copy of it there, and the glide to where it fits.
  useLayoutEffect(() => {
    const at = el.getBoundingClientRect();
    const box = clone.current!;
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll(".rm-act").forEach((x) => x.remove());
    copy.querySelectorAll<HTMLElement>("[id]").forEach((x) => x.removeAttribute("id"));
    copy.removeAttribute("tabindex");
    box.replaceChildren(copy);
    // The copy sits in a row like the real one, so it's dressed the same.
    const row = el.closest<HTMLElement>("[data-id]");
    box.className = `rm-lift-m ${row?.className.replace("rm-in", "") ?? ""}`;
    if (row?.dataset.first) box.dataset.first = "";
    if (row?.dataset.last) box.dataset.last = "";
    Object.assign(box.style, { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, height: `${at.height}px` });
    el.style.visibility = "hidden";

    const vw = window.innerWidth;
    const vh = window.visualViewport?.height ?? window.innerHeight;
    const menuH = Math.min(menu.current!.scrollHeight + 2, vh * 0.62);
    const below = m.reactions.length ? GAP + 14 : GAP;
    const room = vh - EDGE * 2 - BAR - GAP - below - menuH;
    // One that's too tall is drawn smaller, never under a third.
    const k = Math.max(0.34, Math.min(1, room / at.height, (vw - EDGE * 2) / at.width));
    const h = Math.min(at.height * k, Math.max(room, 80));
    const total = BAR + GAP + h + below + menuH;
    const top = Math.max(EDGE, Math.min(at.top - BAR - GAP, vh - EDGE - total));
    const shownLeft = own ? at.right - at.width * k : at.left;
    const y = top + BAR + GAP;
    box.style.transformOrigin = "0 0";
    back.current = `translate(${shownLeft - at.left}px, ${y - at.top}px) scale(${k})`;
    box.style.transform = back.current;
    const place = (x: HTMLElement, t: number) => {
      const w = x.offsetWidth;
      const left = own ? at.right - w : at.left;
      x.style.left = `${Math.max(EDGE, Math.min(left, vw - EDGE - w))}px`;
      x.style.top = `${t}px`;
      x.style.transformOrigin = `${own ? "100%" : "0"} ${x === bar.current ? "100%" : "0"}`;
    };
    place(bar.current!, top);
    menu.current!.style.maxHeight = `${menuH}px`;
    place(menu.current!, y + h + below);
    if (!calm()) {
      box.animate([{ transform: "none" }, { transform: back.current }], { duration: 300, easing: EASE });
      root.current!.animate([{ backgroundColor: "transparent" }, {}], { duration: 220 });
      const pop = [{ opacity: 0, transform: "scale(.86)" }, { opacity: 1, transform: "none" }];
      bar.current!.animate(pop, { duration: 280, easing: EASE });
      menu.current!.animate(pop, { duration: 260, easing: EASE });
      bar.current!.querySelectorAll("button").forEach((b, i) => b.animate([{ transform: "translateY(10px) scale(.4)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 260, delay: 30 + i * 22, easing: "cubic-bezier(.2,1.3,.4,1)", fill: "backwards" }));
    }
    return () => {
      el.style.visibility = "";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as it opens
  }, []);

  useEffect(() => {
    const layer = pushLayer();
    const free = lockScroll();
    // Under a finger the message itself, without a ring round the first choice.
    const first = window.matchMedia("(pointer: coarse)").matches ? root.current : menu.current?.querySelector<HTMLElement>("button");
    first?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (!isTopLayer(layer)) return;
      const here = document.activeElement as HTMLElement | null;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
      } else if (e.key === "Tab") trapTab(e, root.current);
      else {
        const inMenu = here === root.current || menu.current?.contains(here);
        const step = inMenu ? { ArrowDown: 1, ArrowUp: -1 }[e.key] : { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const all = [...(inMenu ? menu.current! : bar.current!).querySelectorAll<HTMLElement>("button")];
        const at = all.indexOf(here!);
        if (inMenu && at === 0 && step < 0) bar.current?.querySelector("button")?.focus();
        else all[(at + step + all.length) % all.length]?.focus();
      }
    };
    // The page underneath turning or the keyboard coming: back it goes.
    const onSize = () => closeRef.current();
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onSize);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onSize);
      removeLayer(layer);
      free();
      if (!document.activeElement || document.activeElement === document.body) el.focus({ preventScroll: true });
    };
  }, [el]);
  useEffect(() => {
    if (page === "task") menu.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, [page]);

  const items = useMemo<Item[]>(() => {
    if (page === "task")
      return [
        { label: "Back", icon: ArrowLeft, run: () => setPage("main"), stays: true },
        ...REMIND_CHOICES.map((c) => ({ label: c.when === "none" ? "No set time" : c.label, icon: ListChecks, run: () => void remindMe(m, c.when) })),
      ];
    const out: Item[] = [];
    const add = (when: unknown, label: string, icon: Item["icon"], run: () => void, rest: Partial<Item> = {}) => when && out.push({ label, icon, run, ...rest });
    const words = noteOf(m);
    const photos = m.attachments.filter((a) => (isImage(a) && !isAnimated(a)) || isVideo(a));
    const moving = m.attachments.find((a) => isAnimated(a));
    const gif = gifOf(m);
    const plan = words && ctx.onPlan && rights.own ? planWords(m.body) : null;
    const said = !!words || !!pollOf(m) || !!eventOf(m);
    add(!ctx.readOnly && rights.reply, "Reply", CornerUpLeft, () => ctx.onReply(m));
    add(!pollOf(m) && !liveOf(m) && !eventOf(m), "Forward", CornerUpRight, () => ctx.onForward(m));
    add(plan, plan ? `Plan it for ${day(plan.day)}` : "", CalendarPlus, () => ctx.onPlan?.({ words: m.body }));
    add(said, "Make it a task", ListChecks, () => setPage("task"), { stays: true });
    add(photos.length, photos.length > 1 ? "Save them to my Photos" : "Save to my Photos", ImageDown, () => void savePhotos(photos.map((a) => a.id), () => navigate("/photos/")));
    add(gif || moving, "Save to my GIFs", Bookmark, () => void saveGif(gif ? { gif } : { attachment_id: moving!.id }));
    add(canChange(m, ctx.meId) && !ctx.readOnly && canEditIn(room, m), "Change", Pencil, () => ctx.onEdit(m));
    add(!ctx.readOnly && !liveOf(m), m.pinned ? "Don't keep any more" : rights.own ? "Keep for everyone" : "Keep", m.pinned ? PinOff : Pin, () => void togglePin(m));
    add(words, "Copy", Copy, () => void copyText({ ...m, body: words }));
    // It never sees a picture, so there has to be something to read.
    add(rights.own && !ctx.readOnly && (words || pollOf(m)) && !liveOf(m), "Ask Promptly", Sparkles, () => ctx.onAsk(m));
    add(m.reactions.length, "Who reacted", Smile, () => ctx.onReacted(m, m.reactions[0].emoji));
    add(own && previewOf(m), "Take the link's card off", Link2Off, () => void removePreview(m.id));
    add((own || ctx.canModerate) && !m.deleted && canUnsendIn(room, m), own ? "Take it back" : "Remove for everyone", Undo2, () => deleteMessage(m, isOutside(room)), { danger: true });
    return out;
  }, [page, m, ctx, own, navigate, room, rights]);

  const react = (emoji: string) => close(() => toggleReaction(m, emoji, ctx.meId));
  const mine = (e: string) => m.reactions.some((r) => r.emoji === e && r.user_ids.includes(ctx.meId));
  const voice = voiceOf(m);

  // Whether a finger went down here, not only came up.
  const pressed = useRef(false);

  return createPortal(
    <div
      ref={root}
      className="rm-lift"
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`${own ? "Your message" : "Message"}: ${voice ? "Voice message" : saidWords({ body: m.body, what: whatOf(m) }, own, 80)}`}
      onPointerDownCapture={() => void (pressed.current = true)}
      onPointerDown={(e) => e.target === e.currentTarget && close()}
      onMouseDownCapture={(e) => !pressed.current && e.preventDefault()}
      onClickCapture={(e) => {
        // The finger that lifted it lets go over a button: that isn't a choice.
        if (pressed.current || (e.nativeEvent as PointerEvent).pointerType !== "touch") return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div ref={clone} aria-hidden {...({ inert: "" } as object)} />
      <div ref={bar} className="rm-lift-bar" role="group" aria-label="React" hidden={ctx.readOnly || !rights.react}>
        {["❤️", ...QUICK_REACTIONS.filter((e) => e !== "❤️")].map((e) => (
          <button key={e} type="button" aria-label={`React with ${e}`} aria-pressed={mine(e)} onClick={() => react(e)}>
            <EmojiGlyph e={e} />
          </button>
        ))}
        <button ref={plus} type="button" aria-label="Another one" aria-expanded={more} onClick={() => setMore((v) => !v)}>
          <Plus aria-hidden className="h-5 w-5 text-[var(--text-muted)]" />
        </button>
      </div>
      <div ref={menu} className="rm-lift-menu promptly-scroll" role="group" aria-label="What to do with it">
        {items.map((it) => (
          <button key={it.label} type="button" data-danger={it.danger || undefined} onClick={() => (it.stays ? it.run() : close(it.run))}>
            <span>{it.label}</span>
            <it.icon className="h-[19px] w-[19px]" />
          </button>
        ))}
        {page === "main" && (
          <small>
            {own ? "Sent" : "Came"} at {timeOf(m.created_at)}
            {m.edited_at && `, changed at ${timeOf(m.edited_at)}`}
          </small>
        )}
      </div>
      <Popover open={more} onClose={() => setMore(false)} anchor={plus.current} placement="bottom-end" className="w-[312px]" aria-label="More to react with">
        <EmojiGrid onPick={react} />
      </Popover>
    </div>,
    document.body,
  );
}
