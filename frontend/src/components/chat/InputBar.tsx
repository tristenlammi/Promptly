import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import {
  ArrowUp,
  AudioLines,
  MessagesSquare,
  Brain,
  Check,
  CornerDownLeft,
  Eye,
  File as FileIcon,
  FileText,
  FlaskConical,
  Globe,
  GlobeLock,
  Image as ImageIcon,
  Layers,
  ListPlus,
  Loader2,
  Mic,
  Paperclip,
  Plus,
  RotateCw,
  SlidersHorizontal,
  Sparkles,
  Square,
  Upload,
  Wrench,
  X,
} from "lucide-react";

import { chatApi } from "@/api/chat";
import type { Command as SlashCommand } from "@/api/commands";
import { useRunCommandWithConfirm } from "@/hooks/useCommands";
import { filesApi } from "@/api/files";
import type { ReasoningEffort, WebSearchMode } from "@/api/types";
import { useInvalidateFiles } from "@/hooks/useFiles";
import { useIsMobile } from "@/hooks/useIsMobile";
import { VoiceWaveform } from "@/components/voice/VoiceWaveform";
import { ChatConnectorsSection } from "@/components/chat/ChatConnectorsSection";
import { useDictation } from "@/hooks/useDictation";
import { EMPTY_QUEUE, useComposerStore } from "@/store/composerStore";
import type { QueuedPrompt } from "@/store/composerStore";
import { useModelStore } from "@/store/modelStore";
import { apiErrorMessage } from "@/utils/apiError";
import { cn } from "@/utils/cn";

import {
  AttachmentPickerModal,
  type AttachedFile,
} from "./AttachmentPickerModal";
import {
  MentionAutocomplete,
  type MentionPickState,
} from "./MentionAutocomplete";
import { useThingMentions } from "@/components/links/useThingMentions";
import {
  SlashCommandAutocomplete,
  type SlashPickState,
} from "./SlashCommandAutocomplete";
import {
  EFFORT_META,
  EFFORT_ORDER,
} from "./ReasoningEffortToggle";

interface InputBarProps {
  disabled?: boolean;
  streaming?: boolean;
  onSend: (
    text: string,
    attachments: AttachedFile[],
    opts?: { indexAttachments?: boolean }
  ) => void;
  onCancel?: () => void;
  placeholder?: string;
  /** Three-mode web-search picker (Phase D1). When omitted the picker
   *  stays hidden — used by surfaces that don't expose web search at all. */
  webSearchMode?: WebSearchMode;
  onWebSearchModeChange?: (mode: WebSearchMode) => void;
  /** DeepSeek-only reasoning picker. Both props must be present for the
   *  picker to render — surfaces hide it for non-DeepSeek models so it
   *  doesn't take up composer real estate where it would no-op. */
  reasoningEffort?: ReasoningEffort | null;
  onReasoningEffortChange?: (effort: ReasoningEffort) => void;
  toolsEnabled?: boolean;
  onToolsChange?: (enabled: boolean) => void;
  footer?: React.ReactNode;
  /**
   * Set to false to hide the paperclip button (used by surfaces where
   * attachments don't apply).
   */
  allowAttachments?: boolean;
  /** Phase 11 — open the deep-research confirmation dialog. Only provided
   *  on the main chat surface; task views omit it. */
  onResearch?: () => void;
  /** Voice mode (Phase 2) — open the hands-free voice conversation
   *  overlay. Only provided on the main chat surface. */
  onVoiceMode?: () => void;
  /** False when Talk is off for this account (Settings, This Promptly, Talk): no Talk orb,
   *  and the + menu offers the tap-to-talk voice mode instead (WP-T6). */
  talkAvailable?: boolean;
  /** Open a Subchat — a floating, throwaway side-conversation that
   *  inherits this thread's context. Only provided on the main chat
   *  surface once the conversation has at least one message. */
  onSubchat?: () => void;
  /**
   * Focus the textarea on mount. Use on surfaces where the user's
   * primary intent is to type — chat pages — so the user can
   * start typing immediately without having to click into the field.
   * Uses ``preventScroll`` so we don't jerk the page when focus lands
   * on a long chat history.
   */
  autoFocus?: boolean;
  /** Phase C — enable ``@`` references. Required for the picker to
   *  filter out the current chat and prioritise workspace siblings.
   *  Pass ``null`` for a not-yet-persisted chat; mentions still work
   *  but the "exclude self" step is a no-op. */
  currentConversationId?: string | null;
  workspaceId?: string | null;
  /** When true, Enter inserts a newline instead of sending. The send
   *  button is the only submission path. Used by surfaces where users
   *  write multi-line answers. */
  newlineOnEnter?: boolean;
  /** Hide the Enhance prompt button. */
  showEnhance?: boolean;
}

/** Pending in-flight upload tracked alongside finished attachments. */
interface PendingUpload {
  /** Local-only id so React has something stable to key on while uploading. */
  tempId: string;
  filename: string;
  size_bytes: number;
  mime_type: string;
  error?: string;
  /** The original browser File — kept so a failed upload can be retried
   *  without making the user re-pick/re-drop it. */
  file?: File;
}

export function InputBar({
  disabled,
  streaming,
  onSend,
  onCancel,
  placeholder = "Message Promptly...",
  webSearchMode = "off",
  onWebSearchModeChange,
  reasoningEffort = null,
  onReasoningEffortChange,
  toolsEnabled = false,
  onToolsChange,
  footer,
  allowAttachments = true,
  autoFocus = false,
  currentConversationId = null,
  workspaceId = null,
  onResearch,
  onVoiceMode,
  talkAvailable = true,
  onSubchat,
  newlineOnEnter = false,
  showEnhance = true,
}: InputBarProps) {
  // Persist the draft (text + attachments) in a module-level store so a
  // mobile rotation that flips the AppLayout tree (crossing the 768px
  // breakpoint) and remounts this component doesn't wipe what the user
  // was composing. Keyed per conversation; "__new__" for unsaved chats.
  const draftKey = currentConversationId ?? "__new__";
  // Read once on mount via the lazy initialiser so a remount restores
  // the persisted draft instead of starting blank.
  const [value, setValue] = useState(
    () => useComposerStore.getState().getDraft(draftKey)?.text ?? ""
  );
  const [attachments, setAttachments] = useState<AttachedFile[]>(
    () => useComposerStore.getState().getDraft(draftKey)?.attachments ?? []
  );
  const [pending, setPending] = useState<PendingUpload[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  // Caret position inside ``value``. Refreshed on every key / click
  // so the mention popover can detect when the user is mid-``@``.
  const [caret, setCaret] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  // ``[[`` mentions a task, event, file, contact… (recorded when it's sent).
  const thingMention = useThingMentions({ ref: textareaRef, value, onChange: setValue });
  // Registered by ``MentionAutocomplete`` so we can forward key
  // events to the popover before applying our own (Enter = send)
  // logic. Stored in a ref so re-registers don't cause re-renders.
  const mentionKeyHandler = useRef<
    ((e: { key: string }) => boolean) | null
  >(null);
  const registerMentionKeys = useCallback(
    (handler: (e: { key: string }) => boolean) => {
      mentionKeyHandler.current = handler;
    },
    []
  );
  // Same forwarding mechanism for the ``/`` slash-command popover.
  const slashKeyHandler = useRef<((e: { key: string }) => boolean) | null>(
    null
  );
  const registerSlashKeys = useCallback(
    (handler: (e: { key: string }) => boolean) => {
      slashKeyHandler.current = handler;
    },
    []
  );

  // Which conversation the current ``value`` / ``attachments`` belong
  // to. Tracked in a ref (not just ``draftKey``) because the route can
  // change the key *in place* — both ``/chat`` and ``/chat/:id`` render
  // the same ``ChatPage``, so switching conversations may update the
  // prop without remounting us. Saving under the *loaded* key rather
  // than the latest ``draftKey`` prevents one chat's draft bleeding
  // into another during that transition.
  const loadedDraftKeyRef = useRef(draftKey);

  // Mirror the live draft into the composer store on every change so a
  // remount (e.g. mobile rotation crossing the AppLayout breakpoint)
  // can restore it. Empty drafts are cleared rather than stored so we
  // don't leak blank per-conversation entries.
  useEffect(() => {
    const key = loadedDraftKeyRef.current;
    if (value.trim() === "" && attachments.length === 0) {
      useComposerStore.getState().clearDraft(key);
    } else {
      useComposerStore.getState().saveDraft(key, { text: value, attachments });
    }
  }, [value, attachments]);

  // Conversation switched without a remount: the outgoing draft is
  // already persisted under its old key by the effect above, so just
  // load the new key's draft (if any) and re-point the tracking ref.
  useEffect(() => {
    if (loadedDraftKeyRef.current === draftKey) return;
    loadedDraftKeyRef.current = draftKey;
    const draft = useComposerStore.getState().getDraft(draftKey);
    setValue(draft?.text ?? "");
    setAttachments(draft?.attachments ?? []);
  }, [draftKey]);

  // Replace the in-progress ``@query`` with a resolved token and
  // advance the caret to sit right after the inserted token. Wrapped
  // in ``setTimeout(0)`` to reassign the textarea's selectionStart
  // only after React has applied the new value — otherwise we'd be
  // writing to a stale DOM node.
  const handleMentionInsert = useCallback(
    (token: string, pick: MentionPickState) => {
      const before = value.slice(0, pick.startIndex);
      const after = value.slice(pick.endIndex);
      const next = `${before}${token} ${after}`;
      setValue(next);
      const newCaret = pick.startIndex + token.length + 1;
      setCaret(newCaret);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        try {
          el.setSelectionRange(newCaret, newCaret);
        } catch {
          // older browsers
        }
      });
    },
    [value]
  );

  // Phase 3.1 — replace the leading ``/query`` with a saved prompt's
  // body and drop the caret at the end so the user can keep typing.
  const handleSlashApply = useCallback(
    (body: string, pick: SlashPickState) => {
      const after = value.slice(pick.endIndex);
      const next = `${body}${after}`;
      setValue(next);
      const newCaret = body.length;
      setCaret(newCaret);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        try {
          el.setSelectionRange(newCaret, newCaret);
        } catch {
          // older browsers
        }
      });
    },
    [value]
  );
  // Picking a *command* from the ``/`` menu runs it rather than
  // inserting text. The confirm-and-report sequence lives in
  // ``useRunCommandWithConfirm`` so the menu, the library's Run button
  // and (later) voice can't drift into confirming differently.
  const { runCommand } = useRunCommandWithConfirm();
  const runCommandFromSlash = useCallback(
    async (command: SlashCommand, pick: SlashPickState) => {
      // Drop the "/query" first: the menu closes and the composer
      // shouldn't be left holding text the user never meant to send.
      const rest = value.slice(pick.endIndex);
      setValue(rest);
      setCaret(0);
      // Pass the open chat so the run lands in its transcript as a
      // Tool Activity Card rather than only a toast that vanishes.
      const ran = await runCommand(command, {
        conversationId: currentConversationId,
        source: "menu",
      });
      if (!ran) {
        // Backed out at the confirm — put their typing back rather than
        // silently eating it.
        setValue(value);
        setCaret(pick.endIndex);
      }
    },
    [value, runCommand, currentConversationId]
  );

  const invalidateFiles = useInvalidateFiles();
  const isMobile = useIsMobile();
  // Mobile-only: the secondary composer actions (attach, enhance, voice
  // mode, subchat, more-menu) collapse behind a "+" so the composer is a
  // single row by default instead of eating a third of the screen.
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  // Desktop "+" menu: attach, talk, subchat — the things you add to or
  // start from a message, out of the way until wanted (V5).
  const [plusOpen, setPlusOpen] = useState(false);
  const plusRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!plusOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!plusRef.current?.contains(e.target as Node)) setPlusOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setPlusOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    plusRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [plusOpen]);
  const selectedModel = useModelStore((s) =>
    s.available.find(
      (m) =>
        m.provider_id === s.selectedProviderId &&
        m.model_id === s.selectedModelId
    ) ?? null
  );
  const visionRelayProviderId = useModelStore((s) => s.visionRelayProviderId);
  const visionRelayModelId = useModelStore((s) => s.visionRelayModelId);
  const relayConfigured = !!visionRelayProviderId && !!visionRelayModelId;
  // Resolve the relay's *display* name from the catalog so the chip
  // can say something like "described by GPT-4o" instead of leaking
  // the raw model slug. Catalog lookup falls through gracefully — if
  // the model isn't in the user's list (e.g. an admin pointed the
  // relay at a custom-models entry the user can't see), we show the
  // bare id rather than nothing.
  const relayModel = useModelStore((s) =>
    s.available.find(
      (m) =>
        m.provider_id === visionRelayProviderId &&
        m.model_id === visionRelayModelId,
    ) ?? null,
  );
  const relayLabel = relayConfigured
    ? relayModel?.display_name || visionRelayModelId
    : null;

  const dropAllowed = allowAttachments && !disabled && !streaming;

  // Surface a heads-up *before* send when an image is queued and the
  // currently-selected model can't read images. The backend will also
  // emit a vision_warning post-send, but catching it client-side avoids
  // a wasted round-trip and lets the user pick a different model first.
  //
  // Two flavours of chip:
  //
  // 1. **Relay configured** — informational indigo chip explaining
  //    that the image will be captioned by the relay model before
  //    the chat model sees it. This is the "everything's fine, just
  //    so you know" case — no action needed, and the user can still
  //    pick a native-vision model if they want a higher-fidelity
  //    response.
  // 2. **Relay NOT configured** — amber warning explaining that the
  //    image will be silently dropped. Original behaviour, preserved
  //    so installs that haven't opted into the relay still see the
  //    accurate "your image is going nowhere" message.
  const hasImageAttachment = attachments.some((a) =>
    (a.mime_type || "").toLowerCase().startsWith("image/")
  );

  // Attachment-overflow estimate (Phase 9). Text/PDF attachments get
  // inlined into the prompt (each capped at 64 KB ≈ 16k tokens). Roughly
  // estimate the inlined token cost of the non-image attachments and warn
  // when it would fill a big slice of the model's context window — at which
  // point the user can index them for this chat (RAG) instead of inlining.
  const INLINE_CAP_BYTES = 64 * 1024;
  const attachmentOverflow = useMemo(() => {
    const textFiles = attachments.filter(
      (a) => !(a.mime_type || "").toLowerCase().startsWith("image/")
    );
    if (textFiles.length === 0) return null;
    // Two distinct failure modes, one warning surface:
    //  * truncation — any single file past the 64 KB inline cap loses
    //    everything beyond it, silently, regardless of context size;
    //  * crowding — the inlined total eats >40% of the model's window,
    //    squeezing the conversation + reply.
    const truncated = textFiles.filter((a) => a.size_bytes > INLINE_CAP_BYTES);
    const ctx = selectedModel?.context_window ?? 0;
    const estTokens = Math.round(
      textFiles.reduce(
        (sum, a) => sum + Math.min(a.size_bytes, INLINE_CAP_BYTES),
        0
      ) / 4
    );
    const crowded = ctx > 0 && estTokens / ctx >= 0.4;
    if (truncated.length === 0 && !crowded) return null;
    return {
      estTokens,
      pct: ctx > 0 ? Math.round((estTokens / ctx) * 100) : 0,
      truncated,
      crowded,
    };
  }, [attachments, selectedModel?.context_window]);

  // Whether to RAG-index the attachments on send (vs inline them). Defaults
  // on — when overflow is detected, indexing is the recommended path.
  const [indexAttachments, setIndexAttachments] = useState(true);
  const visionMismatch =
    hasImageAttachment && selectedModel !== null && !selectedModel.supports_vision;
  // Edge case: the admin pointed the relay at the *same* model the
  // user happens to be chatting with. Don't show a chip at all —
  // it'd be confusing ("X can't read images, but X will translate
  // for X") and the relay code path would no-op anyway.
  const relayIsSelectedModel =
    relayConfigured &&
    selectedModel !== null &&
    visionRelayProviderId === selectedModel.provider_id &&
    visionRelayModelId === selectedModel.model_id;
  const showVisionDrop = visionMismatch && !relayConfigured;
  const showVisionRelay =
    visionMismatch && relayConfigured && !relayIsSelectedModel;

  // Auto-grow the textarea up to ~8 lines.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [value]);

  // One-shot focus on mount so new chats land the
  // cursor in the composer without the user having to click first.
  // ``preventScroll`` keeps long chat histories from jumping to the
  // bottom when focus lands.
  useEffect(() => {
    if (!autoFocus) return;
    if (disabled) return;
    const el = textareaRef.current;
    if (!el) return;
    try {
      el.focus({ preventScroll: true });
    } catch {
      el.focus();
    }
    // Only run on mount — re-focusing on every render would steal
    // focus away from other inputs (model picker, settings popovers)
    // as soon as the user opens them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Phase 3.3 — focus on demand from a global shortcut (new chat /
  // "/"). The store bumps ``focusNonce``; we focus on every change
  // *after* the initial mount (nonce starts at 0, so the first render
  // is a no-op and doesn't double up with the autoFocus effect above).
  const focusNonce = useComposerStore((s) => s.focusNonce);
  useEffect(() => {
    if (focusNonce === 0) return;
    if (disabled) return;
    const el = textareaRef.current;
    if (!el) return;
    try {
      el.focus({ preventScroll: true });
    } catch {
      el.focus();
    }
  }, [focusNonce, disabled]);

  // Subchat → "Insert into chat": append the chosen answer to the current
  // draft (blank line separator when there's already text), then focus.
  // Mirrors the focus-nonce pattern so the textarea stays uncontrolled.
  const insertNonce = useComposerStore((s) => s.insertNonce);
  useEffect(() => {
    if (insertNonce === 0) return;
    const text = useComposerStore.getState().insertText;
    if (!text) return;
    setValue((prev) => (prev.trim() ? `${prev}\n\n${text}` : text));
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      try {
        el.focus({ preventScroll: true });
        const end = el.value.length;
        el.setSelectionRange(end, end);
      } catch {
        el.focus();
      }
    });
  }, [insertNonce]);

  // ----------------------------------------------------------------
  // Prompt queue — stash the current message (text + attachments) to
  // fire later in this same chat, then clear the composer so the user
  // can carry on the current conversation. Injecting one loads it back
  // into the composer (never auto-sends). Kept per-chat in the composer
  // store; in-memory only, so it survives switching chats but not a
  // full reload. The strip stays invisible until something is queued.
  // ----------------------------------------------------------------
  const queue = useComposerStore((s) => s.queues[draftKey]) ?? EMPTY_QUEUE;

  const handleQueue = () => {
    if (disabled || value.trim().length === 0) return;
    // Don't stash a message whose attachments are still uploading.
    if (pending.some((p) => !p.error)) return;
    const item: QueuedPrompt = {
      id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      text: value,
      attachments,
    };
    useComposerStore.getState().enqueuePrompt(loadedDraftKeyRef.current, item);
    setValue("");
    setAttachments([]);
    setPending([]);
    // Mirror submit(): clear synchronously so a remount doesn't restore
    // the just-queued draft.
    useComposerStore.getState().clearDraft(loadedDraftKeyRef.current);
    requestAnimationFrame(() => {
      try {
        textareaRef.current?.focus({ preventScroll: true });
      } catch {
        textareaRef.current?.focus();
      }
    });
  };

  const injectQueued = (item: QueuedPrompt) => {
    // Consume it from the queue and load it into the composer. If the
    // user already has a draft going, append below it (blank-line
    // separated) rather than clobbering their work; merge attachments,
    // de-duped and within the 10-per-message cap.
    useComposerStore.getState().dequeuePrompt(loadedDraftKeyRef.current, item.id);
    setValue((prev) => (prev.trim() ? `${prev}\n\n${item.text}` : item.text));
    setAttachments((prev) => {
      const ids = new Set(prev.map((a) => a.id));
      const merged = [...prev];
      for (const a of item.attachments) {
        if (!ids.has(a.id) && merged.length < 10) merged.push(a);
      }
      return merged;
    });
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      try {
        el.focus({ preventScroll: true });
        const end = el.value.length;
        el.setSelectionRange(end, end);
      } catch {
        el.focus();
      }
    });
  };

  const discardQueued = (id: string) => {
    useComposerStore.getState().dequeuePrompt(loadedDraftKeyRef.current, id);
  };

  // ----------------------------------------------------------------
  // Upload helper — dropped files & paste-uploads share this path so the
  // chip lifecycle stays consistent.
  // ----------------------------------------------------------------
  const uploadDroppedFile = useCallback(
    async (file: File) => {
      const tempId = `pending-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 7)}`;
      setPending((prev) => [
        ...prev,
        {
          tempId,
          filename: file.name,
          size_bytes: file.size,
          mime_type: file.type || "application/octet-stream",
          file,
        },
      ]);
      try {
        // ``route: "chat"`` tells the backend to drop the file into
        // the user's "Chat Uploads" system folder so the Files page
        // doesn't get cluttered with one-off attachments.
        const result = await filesApi.upload("mine", file, null, "chat");
        setPending((prev) => prev.filter((p) => p.tempId !== tempId));
        setAttachments((prev) => {
          if (prev.some((a) => a.id === result.id)) return prev;
          // Cap at 10 attachments per message (matches the picker). A
          // dropped file past the cap still lands in Drive; it just isn't
          // auto-attached here.
          if (prev.length >= 10) return prev;
          return [
            ...prev,
            {
              id: result.id,
              filename: result.filename,
              mime_type: result.mime_type,
              size_bytes: result.size_bytes,
            },
          ];
        });
        // Keep the Files page in sync so the user sees the new upload there.
        invalidateFiles("mine");
      } catch (e) {
        const msg = extractError(e);
        setPending((prev) =>
          prev.map((p) =>
            p.tempId === tempId ? { ...p, error: msg } : p
          )
        );
      }
    },
    [invalidateFiles]
  );
  // ``uploadDroppedFile`` gets a fresh identity every render (its
  // ``invalidateFiles`` dep is an un-memoised closure from
  // ``useInvalidateFiles``). Hold the latest version in a ref so the
  // window-level drag effect below can depend only on ``dropAllowed`` and
  // stay mounted across renders — otherwise it tore down and re-added its
  // listeners (resetting ``dragDepth`` to 0) on the very ``setIsDragging``
  // re-render a drag triggers, so the overlay flashed and vanished.
  const uploadDroppedFileRef = useRef(uploadDroppedFile);
  uploadDroppedFileRef.current = uploadDroppedFile;

  // ----------------------------------------------------------------
  // Clipboard paste — lets the user Ctrl/Cmd+V a screenshot (or any
  // image they copied from a browser / editor) straight into the
  // composer. We reuse ``uploadDroppedFile`` so pasted images flow
  // through the exact same pending → attached chip lifecycle as
  // drag-drop and the file picker.
  //
  // Plain text pastes are left untouched: we only call
  // ``preventDefault`` when at least one image was actually handled,
  // otherwise the browser's default paste behaviour (inserting the
  // clipboard text into the textarea) still works.
  // ----------------------------------------------------------------
  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      if (!allowAttachments || disabled || streaming) return;
      const data = event.clipboardData;
      if (!data) return;

      const images: File[] = [];
      // ``items`` is the richer API (gives us screenshots that
      // browsers expose as ``image/png`` entries with no filename);
      // fall back to ``files`` for older surfaces.
      if (data.items && data.items.length > 0) {
        for (let i = 0; i < data.items.length; i++) {
          const item = data.items[i];
          if (item.kind === "file" && item.type.startsWith("image/")) {
            const file = item.getAsFile();
            if (file) images.push(file);
          }
        }
      }
      if (images.length === 0 && data.files && data.files.length > 0) {
        for (let i = 0; i < data.files.length; i++) {
          const file = data.files[i];
          if (file.type.startsWith("image/")) images.push(file);
        }
      }

      if (images.length === 0) return;
      event.preventDefault();
      for (const file of images) {
        // Screenshots often come through with a generic ``image.png``
        // name (or none at all). Stamp them with a timestamp so the
        // chip label and the Files page entry are distinguishable.
        const named =
          file.name && file.name !== "image.png"
            ? file
            : new File(
                [file],
                `pasted-${new Date()
                  .toISOString()
                  .replace(/[:.]/g, "-")}.${
                  (file.type.split("/")[1] || "png").toLowerCase()
                }`,
                { type: file.type || "image/png" }
              );
        void uploadDroppedFile(named);
      }
    },
    [allowAttachments, disabled, streaming, uploadDroppedFile]
  );

  // ----------------------------------------------------------------
  // Window-level drag listeners. We use a counter to track nested
  // dragenter/dragleave events so the overlay doesn't flicker as the
  // pointer moves over child elements.
  // ----------------------------------------------------------------
  useEffect(() => {
    if (!dropAllowed) {
      setIsDragging(false);
      return;
    }

    let dragDepth = 0;

    const hasFiles = (e: DragEvent) => {
      const types = e.dataTransfer?.types;
      if (!types) return false;
      // Different browsers report this differently; check both shapes.
      if (Array.isArray(types)) return types.includes("Files");
      // DOMStringList in older specs
      for (let i = 0; i < types.length; i++) {
        if ((types as unknown as { [k: number]: string })[i] === "Files") {
          return true;
        }
      }
      return false;
    };

    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth += 1;
      setIsDragging(true);
    };

    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) setIsDragging(false);
    };

    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      // Required to allow a drop on this element.
      e.preventDefault();
    };

    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      setIsDragging(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      for (const f of files) {
        void uploadDroppedFileRef.current(f);
      }
    };

    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("dragover", onOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("drop", onDrop);
    };
    // Depends only on ``dropAllowed`` — see ``uploadDroppedFileRef`` above
    // for why the upload callback is read through a ref instead.
  }, [dropAllowed]);

  const submit = () => {
    const trimmed = value.trim();
    // Same rule as before: a non-empty text body is required even when files
    // are attached — the model needs an actual question.
    if (!trimmed || disabled || streaming) return;
    // Don't send while a drop is still uploading. Cheaper UX than dropping
    // the file silently.
    if (pending.some((p) => !p.error)) return;
    // Discard any in-progress recording on send — we don't want a
    // half-spoken clip transcribing into the next, already-sent turn.
    if (dictation.busy) dictation.cancel();
    onSend(trimmed, attachments, {
      indexAttachments: !!attachmentOverflow && indexAttachments,
    });
    setValue("");
    setAttachments([]);
    setPending([]);
    // Clear synchronously too: ``onSend`` may navigate (new chat → its
    // saved id), unmounting us before the sync effect's cleared write
    // lands, which would otherwise leave a stale draft behind.
    useComposerStore.getState().clearDraft(loadedDraftKeyRef.current);
  };

  const handleKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Mid-IME composition (Chinese, Japanese, Korean…) Enter picks a
    // candidate — it must not send, or pick a mention / command (R-071).
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (thingMention.onKeyDown(e)) return;
    // Give the @-mention popover first crack at navigation keys.
    // If it consumes (Up/Down/Enter/Tab while open, Esc), we stop
    // here and don't fall through to Enter-to-send.
    if (mentionKeyHandler.current) {
      const consumed = mentionKeyHandler.current({ key: e.key });
      if (consumed) {
        e.preventDefault();
        return;
      }
    }
    // Then the ``/`` slash-command popover (mutually exclusive with
    // the mention popover, so order is harmless).
    if (slashKeyHandler.current) {
      const consumed = slashKeyHandler.current({ key: e.key });
      if (consumed) {
        e.preventDefault();
        return;
      }
    }
    // On mobile, or when newlineOnEnter is set,
    // Enter inserts a newline. Submit only via the send button.
    if (isMobile || newlineOnEnter) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  // Keep the caret ref in sync with whatever the textarea's browser-
  // managed selection is at any given moment. ``onSelect`` covers
  // the mouse/keyboard/IME paths; combined with the setValue path
  // below we always know where the caret is when we render the
  // autocomplete.
  const syncCaret = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    setCaret(el.selectionStart ?? 0);
  }, []);

  // Voice dictation (Voice Phase 1). Records a clip with MediaRecorder and
  // transcribes it server-side via Whisper — works in every browser and
  // keeps audio on the user's own server (unlike the old Web Speech API).
  // The hook delivers the full transcript via ``onFinal``; we append it
  // to the composer with sensible spacing.
  // ``onLevel`` feeds the live waveform in the recording chip via a ref —
  // no React state per frame.
  const dictationLevelRef = useRef(0);
  const dictation = useDictation({
    onFinal: (chunk) => {
      const piece = chunk.trim();
      if (!piece) return;
      setValue((prev) => {
        const needsSpace =
          prev.length > 0 && !/\s$/.test(prev);
        return `${prev}${needsSpace ? " " : ""}${piece}`;
      });
    },
    onLevel: (level) => {
      dictationLevelRef.current = level;
    },
  });

  // Phase 3.2 — Enhance prompt. ``preview`` holds the model's rewrite
  // until the user accepts or discards it, so we never silently overwrite
  // what they typed.
  const [enhanceStatus, setEnhanceStatus] = useState<
    "idle" | "loading" | "preview" | "error"
  >("idle");
  const [enhancePreview, setEnhancePreview] = useState("");
  const [enhanceError, setEnhanceError] = useState<string | null>(null);

  const handleEnhance = useCallback(async () => {
    const draft = value.trim();
    if (!draft || enhanceStatus === "loading") return;
    if (!selectedModel) {
      setEnhanceStatus("error");
      setEnhanceError("Pick a model first.");
      return;
    }
    setEnhanceStatus("loading");
    setEnhanceError(null);
    try {
      const improved = await chatApi.enhancePrompt(
        draft,
        selectedModel.provider_id,
        selectedModel.model_id
      );
      const cleaned = improved.trim();
      if (!cleaned || cleaned === draft) {
        // Nothing meaningfully changed — don't make the user diff two
        // identical blocks. Quietly reset.
        setEnhanceStatus("idle");
        return;
      }
      setEnhancePreview(cleaned);
      setEnhanceStatus("preview");
    } catch (e) {
      setEnhanceStatus("error");
      setEnhanceError(extractError(e));
    }
  }, [value, enhanceStatus, selectedModel]);

  const acceptEnhance = useCallback(() => {
    setValue(enhancePreview);
    setEnhanceStatus("idle");
    setEnhancePreview("");
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const end = enhancePreview.length;
      try {
        el.setSelectionRange(end, end);
      } catch {
        // older browsers
      }
    });
  }, [enhancePreview]);

  const dismissEnhance = useCallback(() => {
    setEnhanceStatus("idle");
    setEnhancePreview("");
    setEnhanceError(null);
  }, []);

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  const removePending = (tempId: string) => {
    setPending((prev) => prev.filter((p) => p.tempId !== tempId));
  };

  const uploadingCount = pending.filter((p) => !p.error).length;
  const sendDisabled =
    disabled ||
    streaming ||
    value.trim().length === 0 ||
    uploadingCount > 0;

  // Shared between the mobile input row and the desktop action row, so
  // the two layouts can't drift apart.
  const sendOrStop = streaming ? (
    <button
      onClick={onCancel}
      className={cn(
        "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full",
        "bg-[var(--text)] text-[var(--bg)] transition hover:opacity-90"
      )}
      aria-label="Stop generating"
      title="Stop generating"
    >
      <Square className="h-4 w-4 fill-current" />
    </button>
  ) : (
    <button
      onClick={() => {
        setMobileActionsOpen(false);
        submit();
      }}
      disabled={sendDisabled}
      className={cn(
        "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition",
        // Not ready: a neutral chip, not a washed-out accent (V14).
        "bg-[var(--accent-strong)] text-white hover:opacity-90",
        "disabled:cursor-not-allowed disabled:bg-[var(--surface-2)] disabled:text-[var(--text-muted)] disabled:hover:opacity-100"
      )}
      aria-label="Send message"
      title={
        uploadingCount > 0
          ? "Waiting for uploads to finish..."
          : newlineOnEnter
          ? "Send"
          : "Send (Enter)"
      }
    >
      <ArrowUp className="h-4 w-4" />
    </button>
  );

  // The Talk orb, the one obvious way to start talking (WP-T4). On the
  // phone it takes the send slot while the input is empty (send is disabled
  // without text); typing swaps it back to send, streaming shows stop. On a
  // desktop it sits beside Send.
  const talkOrb = onVoiceMode && talkAvailable ? (
    <button
      type="button"
      onClick={onVoiceMode}
      disabled={disabled || streaming}
      className={cn(
        "promptly-voice-orb inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white",
        "transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
      )}
      aria-label="Talk to Promptly"
      title="Talk to Promptly"
    >
      <AudioLines className="h-4 w-4" />
    </button>
  ) : null;
  // Talk off for this account (WP-T6): on the phone, where there's no +
  // menu, the empty send slot opens the tap-to-talk voice mode instead.
  const voiceModeButton =
    onVoiceMode && !talkAvailable ? (
      <button
        type="button"
        onClick={onVoiceMode}
        disabled={disabled || streaming}
        className={cn(
          "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-[var(--text-muted)]",
          "transition hover:text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-40"
        )}
        aria-label="Voice mode (tap to talk)"
        title="Voice mode (tap to talk)"
      >
        <AudioLines className="h-4 w-4" />
      </button>
    ) : null;

  const dictateButton = dictation.supported ? (
    <button
      type="button"
      onClick={() => dictation.toggle()}
      // Disabled while sending or mid-transcription (nothing to
      // toggle then). Recording stays tappable so the user can
      // stop it.
      disabled={disabled || streaming || dictation.status === "transcribing"}
      className={cn(
        "inline-flex items-center rounded-full border transition",
        "disabled:cursor-not-allowed disabled:opacity-50",
        dictation.isRecording
          ? "border-[var(--highlight)] bg-[var(--highlight-soft)] text-[var(--accent-text)]"
          : "border-[var(--border)] text-[var(--text-muted)] hover:border-[var(--highlight)] hover:text-[var(--text)]",
        isMobile
          ? "h-9 w-9 shrink-0 justify-center"
          : dictation.isRecording || dictation.status === "transcribing"
            ? "h-8 gap-1.5 px-2.5 text-xs"
            : "h-8 w-8 shrink-0 justify-center"
      )}
      aria-label={dictation.isRecording ? "Stop dictation" : "Dictate message"}
      aria-pressed={dictation.isRecording}
      title={
        dictation.isRecording
          ? "Stop & transcribe"
          : dictation.status === "transcribing"
            ? "Transcribing…"
            : "Dictate — speak to type"
      }
    >
      {dictation.status === "transcribing" ? (
        <Loader2
          className={cn(isMobile ? "h-4 w-4" : "h-3.5 w-3.5", "animate-spin")}
        />
      ) : dictation.isRecording ? (
        // Live mini-waveform — "it can hear you" beats a blinking mic icon.
        <VoiceWaveform
          mode="live"
          levelRef={dictationLevelRef}
          bars={3}
          className={cn(isMobile ? "h-4 w-4" : "h-3.5 w-3.5", "gap-[2px]")}
          barClassName="w-[2.5px] rounded-full bg-current"
        />
      ) : (
        <Mic className={isMobile ? "h-4 w-4" : "h-3.5 w-3.5"} />
      )}
      {!isMobile &&
        (dictation.isRecording || dictation.status === "transcribing") && (
          <span className="font-medium">
            {dictation.isRecording ? "Stop" : "Transcribing…"}
          </span>
        )}
    </button>
  ) : null;

  return (
    <div
      className={cn(
        "relative bg-[var(--bg)] pb-safe-toolbar pl-[calc(12px+env(safe-area-inset-left,0px))] pr-[calc(12px+env(safe-area-inset-right,0px))]",
        // On a phone it stands where the bar does on other pages.
        isMobile ? "pt-2" : "border-t border-[var(--border)] pt-4"
      )}
    >
      {dropAllowed && isDragging && <DropOverlay />}

      <MentionAutocomplete
        textareaRef={textareaRef}
        value={value}
        caret={caret}
        onInsert={handleMentionInsert}
        currentConversationId={currentConversationId}
        workspaceId={workspaceId}
        onKeyRegister={registerMentionKeys}
      />
      {thingMention.popup}

      <SlashCommandAutocomplete
        textareaRef={textareaRef}
        value={value}
        caret={caret}
        onApply={handleSlashApply}
        onRun={(command, pick) => void runCommandFromSlash(command, pick)}
        onKeyRegister={registerSlashKeys}
      />

      <div
        className={cn(
          "mx-auto w-full",
          // The single-row mobile composer stretched edge-to-edge looks
          // ridiculous in the 580-768px zone (landscape phones, split
          // screen) — cap it so it centres as a pill instead. Desktop
          // keeps the wider column that matches the message list.
          isMobile ? "max-w-xl" : "max-w-3xl"
        )}
      >
        <div
          className={cn(
            "flex flex-col gap-2 border px-3 py-2 transition",
            isMobile ? "rounded-[28px] shadow-[var(--shadow-lg)]" : "rounded-card shadow-sm",
            "border-[var(--border)] bg-[var(--surface)]",
            "focus-within:border-[var(--highlight)]",
            isDragging && dropAllowed && "border-[var(--highlight)]"
          )}
        >
          {(attachments.length > 0 || pending.length > 0) && (
            <div className="flex flex-wrap gap-1.5 pb-1">
              {attachments.map((a) => (
                <AttachmentChip
                  key={a.id}
                  file={a}
                  onRemove={() => removeAttachment(a.id)}
                />
              ))}
              {pending.map((p) => (
                <PendingChip
                  key={p.tempId}
                  pending={p}
                  onRemove={() => removePending(p.tempId)}
                  onRetry={
                    p.file
                      ? () => {
                          removePending(p.tempId);
                          void uploadDroppedFile(p.file!);
                        }
                      : undefined
                  }
                />
              ))}
            </div>
          )}
          {showVisionDrop && (
            <div
              className={cn(
                "flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px]",
                "bg-amber-500/10 text-amber-700 dark:text-amber-300"
              )}
              role="status"
            >
              <Eye className="h-3 w-3 shrink-0" />
              <span className="leading-snug">
                {selectedModel?.display_name ?? "This model"} can't read
                images. Pick a vision-capable model to have it actually
                see your attachment.
              </span>
            </div>
          )}
          {attachmentOverflow && (
            <div
              className={cn(
                "flex flex-col gap-1.5 rounded-md px-2.5 py-1.5 text-[11px]",
                "bg-amber-500/10 text-amber-700 dark:text-amber-300"
              )}
              role="status"
            >
              <div className="flex items-start gap-1.5">
                <Layers className="mt-0.5 h-3 w-3 shrink-0" />
                <span className="leading-snug">
                  {attachmentOverflow.truncated.length > 0 ? (
                    <>
                      {attachmentOverflow.truncated.length === 1 ? (
                        <>
                          <span className="font-medium">
                            {attachmentOverflow.truncated[0].filename}
                          </span>{" "}
                          is bigger than the 64 KB inline limit
                        </>
                      ) : (
                        <>
                          {attachmentOverflow.truncated.length} attachments are
                          bigger than the 64 KB inline limit
                        </>
                      )}{" "}
                      — everything past that is cut off before the model sees
                      it.
                      {attachmentOverflow.crowded &&
                        ` They also fill ~${attachmentOverflow.pct}% of ${selectedModel?.display_name ?? "the model"}'s context.`}
                    </>
                  ) : (
                    <>
                      These attachments are large (~
                      {Math.round(attachmentOverflow.estTokens / 1000)}k tokens
                      — about {attachmentOverflow.pct}% of{" "}
                      {selectedModel?.display_name ?? "the model"}'s context).
                      Inlining them all would crowd out the conversation.
                    </>
                  )}
                </span>
              </div>
              <label className="ml-4 flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={indexAttachments}
                  onChange={(e) => setIndexAttachments(e.target.checked)}
                  className="h-3 w-3 accent-[var(--accent)]"
                />
                <span className="font-medium text-[var(--text)]">
                  Index for this chat
                </span>
                <span className="text-[var(--text-muted)]">
                  — search them instead of pasting everything (recommended), or
                  remove some above.
                </span>
              </label>
            </div>
          )}
          {showVisionRelay && (
            <div
              className={cn(
                "flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px]",
                // Indigo + Eye glyph mirrors the in-stream relay chip
                // so users can visually link the pre-send heads-up
                // with the chip that lights up during the turn.
                "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300"
              )}
              role="status"
              title={`Image will be described by ${relayLabel} before ${selectedModel?.display_name ?? "the model"} responds.`}
            >
              <Eye className="h-3 w-3 shrink-0" />
              <span className="leading-snug">
                {selectedModel?.display_name ?? "This model"} can't see
                images natively, so they'll be described by{" "}
                <span className="font-medium">{relayLabel}</span> first.
              </span>
            </div>
          )}
          {dictation.isRecording && (
            <div
              className={cn(
                "flex items-center gap-2 rounded-md px-2 py-1 text-[11px]",
                "bg-[color-mix(in_srgb,var(--text)_7%,transparent)] text-[var(--accent-text)]"
              )}
              role="status"
            >
              <VoiceWaveform
                mode="live"
                levelRef={dictationLevelRef}
                bars={5}
                className="h-3.5 w-6 shrink-0"
                barClassName="w-[2.5px] rounded-full bg-current"
              />
              <span className="leading-snug">
                Recording… tap the mic to finish.
              </span>
            </div>
          )}
          {dictation.status === "transcribing" && (
            <div
              className={cn(
                "flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px]",
                "bg-[color-mix(in_srgb,var(--text)_7%,transparent)] text-[var(--accent-text)]"
              )}
              role="status"
            >
              <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
              <span className="leading-snug">Transcribing…</span>
            </div>
          )}
          {dictation.error && !dictation.busy && (
            <div
              className={cn(
                "flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px]",
                "bg-red-500/10 text-red-600 dark:text-red-400"
              )}
              role="status"
            >
              <Mic className="h-3 w-3 shrink-0" />
              <span className="leading-snug">{dictation.error}</span>
            </div>
          )}
          {enhanceStatus === "loading" && (
            <div
              className={cn(
                "flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px]",
                "bg-[color-mix(in_srgb,var(--text)_7%,transparent)] text-[var(--accent-text)]"
              )}
              role="status"
            >
              <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
              <span className="leading-snug">Enhancing your prompt…</span>
            </div>
          )}
          {enhanceStatus === "error" && enhanceError && (
            <div
              className={cn(
                "flex items-center justify-between gap-2 rounded-md px-2 py-1 text-[11px]",
                "bg-amber-500/10 text-amber-700 dark:text-amber-300"
              )}
              role="alert"
            >
              <span className="leading-snug">
                Couldn't enhance: {enhanceError}
              </span>
              <button
                onClick={dismissEnhance}
                className="shrink-0 rounded p-0.5 hover:bg-[var(--hover-strong)]"
                aria-label="Dismiss"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
          {enhanceStatus === "preview" && (
            <div
              className={cn(
                "rounded-md border px-2.5 py-2 text-xs",
                "border-[var(--highlight)] bg-[var(--highlight-soft)]"
              )}
            >
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-[var(--accent-text)]">
                <Sparkles className="h-3 w-3" />
                Enhanced prompt
              </div>
              <p className="promptly-scroll max-h-40 overflow-y-auto whitespace-pre-wrap leading-snug text-[var(--text)]">
                {enhancePreview}
              </p>
              <div className="mt-2 flex items-center gap-2">
                <button
                  onClick={acceptEnhance}
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--accent-strong)] px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90"
                >
                  <Check className="h-3 w-3" /> Use this
                </button>
                <button
                  onClick={dismissEnhance}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] px-2.5 py-1 text-[11px] hover:bg-[var(--hover)]"
                >
                  Keep mine
                </button>
              </div>
            </div>
          )}
          {/* Queued prompts — invisible until the user stashes one. Click a
              row to load it back into the composer; ✕ discards it. */}
          {queue.length > 0 && (
            <div className="flex flex-col gap-1 pb-1">
              <div className="flex items-center gap-1.5 px-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                <ListPlus className="h-3 w-3" />
                Queued · {queue.length}
              </div>
              {queue.map((q) => (
                <QueuedPromptRow
                  key={q.id}
                  item={q}
                  onInject={() => injectQueued(q)}
                  onDiscard={() => discardQueued(q.id)}
                />
              ))}
            </div>
          )}
          {/* Mobile: single WhatsApp-style row — [+] [input] [mic] [send].
              Desktop: full-width textarea with the action row below. */}
          <div className={cn(isMobile && "flex items-end gap-1.5")}>
            {isMobile && (
              <button
                type="button"
                onClick={() => setMobileActionsOpen((o) => !o)}
                className={cn(
                  "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition",
                  mobileActionsOpen
                    ? "border-[var(--highlight)] bg-[var(--highlight-soft)] text-[var(--accent-text)]"
                    : "border-[var(--border)] text-[var(--text-muted)]"
                )}
                aria-label={
                  mobileActionsOpen
                    ? "Hide composer actions"
                    : "More composer actions"
                }
                aria-expanded={mobileActionsOpen}
              >
                <Plus
                  className={cn(
                    "h-4 w-4 transition-transform duration-200",
                    mobileActionsOpen && "rotate-45"
                  )}
                />
              </button>
            )}
            <textarea
              ref={textareaRef}
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                // Caret moves implicitly after typing; read it from
                // the DOM after React flushes the new value.
                requestAnimationFrame(syncCaret);
              }}
              onKeyDown={handleKey}
              onKeyUp={syncCaret}
              onSelect={() => {
                syncCaret();
                thingMention.onSelect();
              }}
              onClick={syncCaret}
              onPaste={handlePaste}
              placeholder={placeholder}
              rows={1}
              disabled={disabled}
              className={cn(
                "promptly-scroll max-h-[220px] min-h-[28px] w-full resize-none bg-transparent px-1 py-1",
                "text-sm text-[var(--text)] placeholder:text-[var(--text-muted)]",
                "focus:outline-none disabled:opacity-60",
                // Centre single-line text against the 36px buttons.
                isMobile && "min-h-[36px] min-w-0 flex-1 py-[8px]"
              )}
            />
            {isMobile && dictateButton}
            {isMobile &&
              ((talkOrb ?? voiceModeButton) && !streaming && value.trim().length === 0
                ? (talkOrb ?? voiceModeButton)
                : sendOrStop)}
          </div>
          {/* Desktop: [+] [More] … [Enhance] [Queue] [mic] [send] — the
              phone composer's shape. Enhance shows once there's text to
              enhance and Queue only while a reply streams; they used to sit
              greyed out the rest of the time (V5). */}
          {!isMobile && (
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {(allowAttachments || onVoiceMode || onSubchat) && (
                  <div ref={plusRef} className="relative">
                    <button
                      type="button"
                      onClick={() => setPlusOpen((o) => !o)}
                      disabled={disabled}
                      aria-label="Add to message"
                      aria-haspopup="menu"
                      aria-expanded={plusOpen}
                      title="Attach files, talk, or open a subchat"
                      className={cn(
                        "inline-flex h-8 w-8 items-center justify-center rounded-full border transition",
                        "disabled:cursor-not-allowed disabled:opacity-50",
                        plusOpen
                          ? "border-[var(--highlight)] bg-[var(--highlight-soft)] text-[var(--accent-text)]"
                          : "border-[var(--border)] text-[var(--text-muted)] hover:border-[var(--highlight)] hover:text-[var(--text)]"
                      )}
                    >
                      <Plus className={cn("h-4 w-4 transition-transform duration-200", plusOpen && "rotate-45")} />
                    </button>
                    {plusOpen && (
                      <div
                        role="menu"
                        aria-label="Add to message"
                        className="absolute bottom-full left-0 z-30 mb-1.5 w-60 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1.5 shadow-xl"
                      >
                        {allowAttachments && (
                          <button
                            type="button"
                            role="menuitem"
                            disabled={streaming}
                            onClick={() => {
                              setPlusOpen(false);
                              setPickerOpen(true);
                            }}
                            className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm text-[var(--text)] transition hover:bg-[var(--hover)] focus:bg-[var(--hover)] focus:outline-none disabled:opacity-50"
                          >
                            <Paperclip className="h-4 w-4 text-[var(--text-muted)]" />
                            Attach files
                          </button>
                        )}
                        {onVoiceMode && (
                          <button
                            type="button"
                            role="menuitem"
                            disabled={streaming}
                            onClick={() => {
                              setPlusOpen(false);
                              onVoiceMode();
                            }}
                            className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm text-[var(--text)] transition hover:bg-[var(--hover)] focus:bg-[var(--hover)] focus:outline-none disabled:opacity-50"
                          >
                            <AudioLines className="h-4 w-4 text-[var(--text-muted)]" />
                            {talkAvailable ? "Talk to Promptly" : "Voice mode (tap to talk)"}
                          </button>
                        )}
                        {onSubchat && (
                          <button
                            type="button"
                            role="menuitem"
                            disabled={streaming}
                            onClick={() => {
                              setPlusOpen(false);
                              onSubchat();
                            }}
                            className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm text-[var(--text)] transition hover:bg-[var(--hover)] focus:bg-[var(--hover)] focus:outline-none disabled:opacity-50"
                          >
                            <MessagesSquare className="h-4 w-4 text-[var(--text-muted)]" />
                            Subchat — ask a tangent
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
                <ComposerMoreMenu
                  reasoningEffort={reasoningEffort}
                  onReasoningEffortChange={onReasoningEffortChange}
                  webSearchMode={webSearchMode}
                  onWebSearchModeChange={onWebSearchModeChange}
                  toolsEnabled={toolsEnabled}
                  onToolsChange={onToolsChange}
                  onResearch={onResearch}
                  researchDisabled={disabled || streaming || value.trim().length === 0}
                  disabled={disabled || streaming}
                  conversationId={currentConversationId}
                />
              </div>
              <div className="flex items-center gap-1.5">
                {showEnhance &&
                  !streaming &&
                  (value.trim().length > 0 || enhanceStatus === "loading") && (
                    <button
                      type="button"
                      onClick={() => void handleEnhance()}
                      disabled={disabled || enhanceStatus === "loading"}
                      title="Enhance prompt — rewrite for a sharper answer"
                      className={cn(
                        "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs transition",
                        "disabled:cursor-not-allowed disabled:opacity-50",
                        enhanceStatus === "loading"
                          ? "border-[var(--highlight)] text-[var(--accent-text)]"
                          : "border-[var(--border)] text-[var(--text-muted)] hover:border-[var(--highlight)] hover:text-[var(--accent-text)]"
                      )}
                    >
                      {enhanceStatus === "loading" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      <span className="font-medium">Enhance</span>
                    </button>
                  )}
                {streaming && (
                  <button
                    type="button"
                    onClick={handleQueue}
                    disabled={disabled || value.trim().length === 0 || uploadingCount > 0}
                    aria-label="Queue this prompt for later"
                    title={
                      value.trim().length === 0
                        ? "Queue — type a message to send when this reply finishes"
                        : "Queue — send this when the reply finishes"
                    }
                    className={cn(
                      "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs transition",
                      "border-[var(--border)] text-[var(--text-muted)]",
                      "hover:border-[var(--highlight)] hover:text-[var(--accent-text)]",
                      "disabled:cursor-not-allowed disabled:opacity-50"
                    )}
                  >
                    <ListPlus className="h-3.5 w-3.5" />
                    <span className="font-medium">Queue</span>
                  </button>
                )}
                {dictateButton}
                {talkOrb}
                {sendOrStop}
              </div>
            </div>
          )}
          {isMobile && mobileActionsOpen && (
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {allowAttachments && (
                <button
                  onClick={() => setPickerOpen(true)}
                  disabled={disabled || streaming}
                  className={cn(
                    "inline-flex items-center rounded-full border transition",
                    "border-[var(--border)] text-[var(--text-muted)]",
                    "hover:border-[var(--highlight)] hover:text-[var(--text)]",
                    "disabled:cursor-not-allowed disabled:opacity-50",
                    // Mobile: icon-only circle, matching Web/Tools
                    // toggles for a consistent four-pill row.
                    isMobile
                      ? "h-9 w-9 justify-center"
                      : "h-8 gap-1.5 px-2.5 text-xs"
                  )}
                  aria-label="Attach files"
                  title="Attach files"
                >
                  <Paperclip
                    className={isMobile ? "h-4 w-4" : "h-3.5 w-3.5"}
                  />
                  {!isMobile && <span className="font-medium">Attach</span>}
                </button>
              )}
              {/* Phase 10 — Enhance visible in the main bar. */}
              {showEnhance && <button
                type="button"
                onClick={() => void handleEnhance()}
                disabled={
                  disabled ||
                  streaming ||
                  value.trim().length === 0 ||
                  enhanceStatus === "loading"
                }
                title={
                  value.trim().length === 0
                    ? "Enhance prompt — type a message first"
                    : "Enhance prompt — rewrite for a sharper answer"
                }
                className={cn(
                  "inline-flex items-center rounded-full border transition",
                  "disabled:cursor-not-allowed disabled:opacity-50",
                  isMobile ? "h-9 w-9 justify-center" : "h-8 gap-1.5 px-2.5 text-xs",
                  enhanceStatus === "loading"
                    ? "border-[var(--highlight)] text-[var(--accent-text)]"
                    : "border-[var(--border)] text-[var(--text-muted)] hover:border-[var(--highlight)] hover:text-[var(--accent-text)]"
                )}
              >
                {enhanceStatus === "loading" ? (
                  <Loader2 className={cn(isMobile ? "h-4 w-4" : "h-3.5 w-3.5", "animate-spin")} />
                ) : (
                  <Sparkles className={isMobile ? "h-4 w-4" : "h-3.5 w-3.5"} />
                )}
                {!isMobile && <span className="font-medium">Enhance</span>}
              </button>}
              {onSubchat && (
                <button
                  type="button"
                  onClick={onSubchat}
                  disabled={disabled || streaming}
                  className={cn(
                    "inline-flex items-center rounded-full border transition",
                    "disabled:cursor-not-allowed disabled:opacity-50",
                    "border-[var(--border)] text-[var(--text-muted)]",
                    "hover:border-[var(--highlight)] hover:text-[var(--accent-text)]",
                    isMobile
                      ? "h-9 w-9 justify-center"
                      : "h-8 gap-1.5 px-2.5 text-xs"
                  )}
                  aria-label="Subchat — ask a tangent without touching this thread"
                  title="Subchat — ask a tangent without touching this thread"
                >
                  <MessagesSquare
                    className={isMobile ? "h-4 w-4" : "h-3.5 w-3.5"}
                  />
                  {!isMobile && <span className="font-medium">Subchat</span>}
                </button>
              )}
              {/* Queue for later — stash this prompt (+ attachments) to fire
                  after the current conversation. Left of the More menu. */}
              <button
                type="button"
                onClick={handleQueue}
                disabled={
                  disabled ||
                  value.trim().length === 0 ||
                  uploadingCount > 0
                }
                className={cn(
                  "inline-flex items-center rounded-full border transition",
                  "border-[var(--border)] text-[var(--text-muted)]",
                  "hover:border-[var(--highlight)] hover:text-[var(--accent-text)]",
                  "disabled:cursor-not-allowed disabled:opacity-50",
                  isMobile ? "h-9 w-9 justify-center" : "h-8 gap-1.5 px-2.5 text-xs"
                )}
                aria-label="Queue this prompt for later"
                title={
                  value.trim().length === 0
                    ? "Queue for later — type a message first"
                    : "Queue for later — stash this prompt and keep chatting"
                }
              >
                <ListPlus className={isMobile ? "h-4 w-4" : "h-3.5 w-3.5"} />
                {!isMobile && <span className="font-medium">Queue</span>}
              </button>
              <ComposerMoreMenu
                reasoningEffort={reasoningEffort}
                onReasoningEffortChange={onReasoningEffortChange}
                webSearchMode={webSearchMode}
                onWebSearchModeChange={onWebSearchModeChange}
                toolsEnabled={toolsEnabled}
                onToolsChange={onToolsChange}
                onResearch={onResearch}
                researchDisabled={disabled || streaming || value.trim().length === 0}
                disabled={disabled || streaming}
                conversationId={currentConversationId}
              />
            </div>
          </div>
          )}
        </div>
        {/* Footer row is desktop-only. On mobile we hide it entirely so
            the composer hugs the bottom safe-area inset and the
            on-screen keyboard doesn't fight a redundant strip of
            text. The web-search mode is still discoverable via the
            pill above; the keyboard hint is meaningless on touch. */}
        <div className="mt-1.5 hidden items-center justify-between gap-3 text-[11px] text-[var(--text-muted)] md:flex">
          <span className="truncate">
            {uploadingCount > 0 ? (
              <span className="inline-flex items-center gap-1.5">
                <Loader2 className="h-3 w-3 animate-spin" />
                Uploading {uploadingCount} file{uploadingCount === 1 ? "" : "s"}
                ...
              </span>
            ) : allowAttachments ? (
              <span>
                {footer}
                {footer ? ". " : ""}Drop files to attach
              </span>
            ) : (
              footer
            )}
          </span>
          <span className="shrink-0">
            {newlineOnEnter ? "Click send to submit" : "Enter sends, Shift+Enter starts a new line"}
          </span>
        </div>
      </div>

      {allowAttachments && (
        <AttachmentPickerModal
          open={pickerOpen}
          onClose={() => setPickerOpen(false)}
          alreadyAttached={attachments}
          onAttach={(files) => {
            setAttachments((prev) => {
              const existingIds = new Set(prev.map((a) => a.id));
              const merged = [...prev];
              for (const f of files) {
                if (!existingIds.has(f.id)) {
                  merged.push(f);
                }
              }
              return merged;
            });
            setPickerOpen(false);
          }}
        />
      )}
    </div>
  );
}

// ----------------------------------------------------------------
// Composer "More" menu — keeps the action row uncluttered for casual
// users by tucking the lower-frequency controls (reasoning effort,
// enhance-prompt) behind a single ⋯-style affordance. Power users get
// everything one tap deeper. The reasoning options render *inline*
// here rather than nesting the standalone ReasoningEffortToggle's own
// popover (which would clip), reusing its shared EFFORT_META/ORDER.
// Opens upward like the other composer popovers.
// ----------------------------------------------------------------
const WEB_LABELS: Record<WebSearchMode, string> = {
  off: "Off",
  auto: "Auto",
  always: "Always",
};
const WEB_ORDER: WebSearchMode[] = ["off", "auto", "always"];

// Phase 10 — Web + Tools moved inside More; Enhance moves to the main bar.
// Phase 11 — Deep Research action added at the bottom.
function ComposerMoreMenu({
  reasoningEffort,
  onReasoningEffortChange,
  webSearchMode,
  onWebSearchModeChange,
  toolsEnabled,
  onToolsChange,
  onResearch,
  researchDisabled,
  disabled,
  conversationId,
}: {
  conversationId?: string | null;
  reasoningEffort: ReasoningEffort | null;
  onReasoningEffortChange?: (effort: ReasoningEffort) => void;
  webSearchMode: WebSearchMode;
  onWebSearchModeChange?: (mode: WebSearchMode) => void;
  toolsEnabled: boolean;
  onToolsChange?: (enabled: boolean) => void;
  onResearch?: () => void;
  researchDisabled?: boolean;
  disabled?: boolean;
}) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent | TouchEvent) => {
      if (!containerRef.current) return;
      if (containerRef.current.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("touchstart", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("touchstart", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const displayEffort: ReasoningEffort = reasoningEffort ?? "medium";
  const reasoningActive =
    !!onReasoningEffortChange &&
    reasoningEffort !== null &&
    reasoningEffort !== "off";

  const hasWebSection = !!onWebSearchModeChange;
  const hasToolsSection = !!onToolsChange;
  const hasReasoningSection = !!onReasoningEffortChange;
  const hasResearchSection = !!onResearch;
  const hasAnySection = hasWebSection || hasToolsSection || hasReasoningSection || hasResearchSection;

  // Glanceable state: the menu's settings act on every send, so the closed
  // button must betray when anything is off the beaten path (web ≠ Auto,
  // tools off, effort pinned). Web mode also gets its own glyph — it's the
  // one setting mobile users otherwise have zero visibility into (the
  // desktop footer hint doesn't render there).
  const webNonDefault = hasWebSection && webSearchMode !== "auto";
  const toolsOff = hasToolsSection && !toolsEnabled;
  const nonDefault = webNonDefault || toolsOff || reasoningActive;
  const stateSummary = [
    hasWebSection ? `Web search: ${WEB_LABELS[webSearchMode]}` : null,
    hasToolsSection ? `Tools: ${toolsEnabled ? "on" : "off"}` : null,
    reasoningActive ? `Effort: ${displayEffort}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  if (!hasAnySection) return null;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`More options — ${stateSummary}`}
        title={`More — ${stateSummary}`}
        className={cn(
          "inline-flex items-center rounded-full border transition",
          "disabled:cursor-not-allowed disabled:opacity-40",
          isMobile
            ? webNonDefault
              ? "h-9 justify-center gap-1 px-2"
              : "h-9 w-9 justify-center"
            : "h-8 gap-1.5 px-2.5 text-xs",
          open || nonDefault
            ? "border-[var(--highlight)] bg-[var(--highlight-soft)] text-[var(--accent-text)]"
            : "border-[var(--border)] bg-transparent text-[var(--text-muted)] hover:text-[var(--text)]"
        )}
      >
        <SlidersHorizontal className={isMobile ? "h-4 w-4" : "h-3.5 w-3.5"} />
        {!isMobile && <span className="font-medium">More</span>}
        {webNonDefault &&
          (webSearchMode === "off" ? (
            <GlobeLock className={isMobile ? "h-3.5 w-3.5" : "h-3 w-3"} />
          ) : (
            <Globe className={isMobile ? "h-3.5 w-3.5" : "h-3 w-3"} />
          ))}
        {toolsOff && (
          <Wrench
            className={cn(isMobile ? "h-3.5 w-3.5" : "h-3 w-3", "opacity-50")}
          />
        )}
      </button>

      {open && (
        <div
          role="menu"
          className={cn(
            "absolute bottom-full left-0 z-30 mb-2 w-64 origin-bottom-left",
            "rounded-card border border-[var(--border)] bg-[var(--surface)] shadow-lg",
            "p-1 text-sm"
          )}
        >
          {/* Web search section */}
          {hasWebSection && (
            <>
              <div className="flex items-center gap-1.5 px-2.5 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                {webSearchMode === "off" ? (
                  <GlobeLock className="h-3 w-3" />
                ) : (
                  <Globe className="h-3 w-3" />
                )}
                Web search
              </div>
              {WEB_ORDER.map((value) => {
                const selected = value === webSearchMode;
                return (
                  <button
                    key={value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    onClick={() => onWebSearchModeChange!(value)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition",
                      "hover:bg-[var(--accent)]/[0.08]",
                      selected && "bg-[var(--accent)]/[0.06]"
                    )}
                  >
                    <span
                      className={cn(
                        "inline-flex h-4 w-4 shrink-0 items-center justify-center",
                        selected ? "text-[var(--accent-text)]" : "text-transparent"
                      )}
                      aria-hidden
                    >
                      <Check className="h-4 w-4" />
                    </span>
                    <span
                      className={cn(
                        "text-sm font-medium",
                        selected ? "text-[var(--accent-text)]" : "text-[var(--text)]"
                      )}
                    >
                      {WEB_LABELS[value]}
                    </span>
                  </button>
                );
              })}
            </>
          )}

          {/* Tools toggle */}
          {hasToolsSection && (
            <>
              {hasWebSection && <div className="my-1 border-t border-[var(--border)]" />}
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={toolsEnabled}
                onClick={() => onToolsChange!(!toolsEnabled)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition",
                  "hover:bg-[var(--accent)]/[0.08]",
                  toolsEnabled && "bg-[var(--accent)]/[0.06]"
                )}
              >
                <span
                  className={cn(
                    "inline-flex h-4 w-4 shrink-0 items-center justify-center",
                    toolsEnabled ? "text-[var(--accent-text)]" : "text-transparent"
                  )}
                  aria-hidden
                >
                  <Check className="h-4 w-4" />
                </span>
                {/* Naming the capabilities is the only place in the product
                    that does. Previously this was a bare "AI tools" checkbox
                    with no tooltip and no description, so the only way to
                    learn that Promptly can search the web, read pages, run
                    Python or build a PDF was to have it happen by accident. */}
                <span className="flex min-w-0 flex-col">
                  <span className="flex items-center gap-1.5">
                    <Wrench className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span
                      className={cn(
                        "text-sm font-medium",
                        toolsEnabled
                          ? "text-[var(--accent-text)]"
                          : "text-[var(--text)]"
                      )}
                    >
                      AI tools
                    </span>
                  </span>
                  <span className="mt-0.5 pl-5 text-[11px] leading-snug text-[var(--text-muted)]">
                    Search the web, read pages, run Python, make PDFs and
                    images, run research agents
                  </span>
                </span>
              </button>
              {toolsEnabled && conversationId && (
                <ChatConnectorsSection conversationId={conversationId} />
              )}
            </>
          )}

          {/* Deep Research action */}
          {hasResearchSection && (
            <>
              {(hasWebSection || hasToolsSection || hasReasoningSection) && (
                <div className="my-1 border-t border-[var(--border)]" />
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onResearch!();
                }}
                disabled={researchDisabled}
                title={
                  researchDisabled
                    ? "Type your research question in the message box first"
                    : undefined
                }
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left transition",
                  "hover:bg-[var(--accent)]/[0.08]",
                  "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
                )}
              >
                <FlaskConical className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-[var(--text)]">
                    Deep Research
                  </span>
                  <span className="block text-xs leading-snug text-[var(--text-muted)]">
                    {researchDisabled
                      ? "Type your question below, then start a research run."
                      : "Multi-source investigation with cited report."}
                  </span>
                </span>
              </button>
            </>
          )}

          {/* Effort — the model's native reasoning knob (only shown for
              models that actually support one). */}
          {hasReasoningSection && (
            <>
              {(hasWebSection || hasToolsSection) && (
                <div className="my-1 border-t border-[var(--border)]" />
              )}
              <div className="flex items-center gap-1.5 px-2.5 pb-0.5 pt-1.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                <Brain className="h-3 w-3" />
                Effort
              </div>
              <div className="px-2.5 pb-1 text-[10px] leading-tight text-[var(--text-muted)]">
                Tunes how deeply this model thinks before answering.
              </div>
              {EFFORT_ORDER.map((value) => {
                const m = EFFORT_META[value];
                const selected = value === displayEffort;
                return (
                  <button
                    key={value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    onClick={() => onReasoningEffortChange!(value)}
                    title={m.description}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition",
                      "hover:bg-[var(--accent)]/[0.08]",
                      selected && "bg-[var(--accent)]/[0.06]"
                    )}
                  >
                    <span
                      className={cn(
                        "inline-flex h-4 w-4 shrink-0 items-center justify-center",
                        selected ? "text-[var(--accent-text)]" : "text-transparent"
                      )}
                      aria-hidden
                    >
                      <Check className="h-4 w-4" />
                    </span>
                    <span
                      className={cn(
                        "text-sm font-medium",
                        selected ? "text-[var(--accent-text)]" : "text-[var(--text)]"
                      )}
                    >
                      {m.label}
                    </span>
                  </button>
                );
              })}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ----------------------------------------------------------------
// Drop overlay — fills the viewport while files are being dragged.
// Pointer-events:none so the underlying drag/drop logic still gets
// the events; the overlay is purely visual.
// ----------------------------------------------------------------
// One row in the prompt-queue strip: a click-to-load preview plus a
// discard ✕. The whole preview is the load button so it's a big target;
// the ✕ is a sibling so it doesn't nest inside the button.
function QueuedPromptRow({
  item,
  onInject,
  onDiscard,
}: {
  item: QueuedPrompt;
  onInject: () => void;
  onDiscard: () => void;
}) {
  const preview = item.text.trim().replace(/\s+/g, " ");
  return (
    <div
      className={cn(
        "group flex items-center gap-2 rounded-md border px-2 py-1 text-xs transition",
        "border-[var(--border)] bg-[var(--bg)] hover:border-[var(--highlight)]"
      )}
    >
      <button
        type="button"
        onClick={onInject}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
        title="Load this queued prompt into the composer"
      >
        <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition group-hover:text-[var(--accent-text)]" />
        <span className="min-w-0 flex-1 truncate text-[var(--text)]">
          {preview || "(empty)"}
        </span>
        {item.attachments.length > 0 && (
          <span className="inline-flex shrink-0 items-center gap-1 text-[10px] text-[var(--text-muted)]">
            <Paperclip className="h-3 w-3" />
            {item.attachments.length}
          </span>
        )}
      </button>
      <button
        type="button"
        onClick={onDiscard}
        className="shrink-0 rounded p-0.5 text-[var(--text-muted)] transition hover:bg-[var(--hover-strong)] hover:text-[var(--text)]"
        aria-label="Discard queued prompt"
        title="Discard"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}

function DropOverlay() {
  return (
    <div
      className={cn(
        "pointer-events-none fixed inset-0 z-50 flex items-center justify-center",
        "bg-[color-mix(in_srgb,var(--bg)_80%,transparent)] backdrop-blur-sm"
      )}
    >
      <div
        className={cn(
          "flex flex-col items-center gap-3 rounded-card border-2 border-dashed px-10 py-8 text-center",
          "border-[var(--highlight)] bg-[var(--surface)] shadow-lg"
        )}
      >
        <div
          className={cn(
            "flex h-12 w-12 items-center justify-center rounded-full",
            "bg-[color-mix(in_srgb,var(--text)_7%,transparent)] text-[var(--accent-text)]"
          )}
        >
          <Upload className="h-6 w-6" />
        </div>
        <div>
          <div className="text-base font-semibold text-[var(--text)]">
            Drop to attach
          </div>
          <div className="mt-0.5 text-xs text-[var(--text-muted)]">
            Files will upload to your "My files" pool · up to 40 MB each
          </div>
        </div>
      </div>
    </div>
  );
}

function AttachmentChip({
  file,
  onRemove,
}: {
  file: AttachedFile;
  onRemove: () => void;
}) {
  const Icon = pickIcon(file.mime_type);
  return (
    <div
      className={cn(
        "inline-flex max-w-xs items-center gap-1.5 rounded-full border px-2 py-1 text-xs",
        "border-[var(--border)] bg-[var(--bg)] text-[var(--text)]"
      )}
      title={`${file.filename} · ${humanSize(file.size_bytes)}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
      <span className="truncate">{file.filename}</span>
      <button
        onClick={onRemove}
        className="ml-0.5 rounded-full p-0.5 text-[var(--text-muted)] hover:bg-black/[0.06] hover:text-[var(--text)] dark:hover:bg-white/[0.08]"
        aria-label={`Remove ${file.filename}`}
        title="Remove"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}

function PendingChip({
  pending,
  onRemove,
  onRetry,
}: {
  pending: PendingUpload;
  onRemove: () => void;
  onRetry?: () => void;
}) {
  const errored = Boolean(pending.error);
  return (
    <div
      className={cn(
        "inline-flex max-w-xs items-center gap-1.5 rounded-full border px-2 py-1 text-xs",
        errored
          ? "border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger)]"
          : "border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)]"
      )}
      title={
        errored
          ? `${pending.filename} — ${pending.error}`
          : `Uploading ${pending.filename}...`
      }
    >
      {errored ? (
        <X className="h-3.5 w-3.5 shrink-0" />
      ) : (
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-text)]" />
      )}
      <span className="min-w-0">
        <span className="block truncate">{pending.filename}</span>
        {/* The error was hover-only before — invisible on touch and easy
            to miss on desktop. Show it in the chip, truncated. */}
        {errored && (
          <span className="block truncate text-[10px] opacity-80">
            {pending.error}
          </span>
        )}
      </span>
      {errored && onRetry && (
        <button
          onClick={onRetry}
          className="ml-0.5 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-medium hover:bg-[var(--hover-strong)]"
          aria-label={`Retry uploading ${pending.filename}`}
          title="Retry upload"
        >
          <RotateCw className="h-3 w-3" />
          Retry
        </button>
      )}
      <button
        onClick={onRemove}
        className="ml-0.5 rounded-full p-0.5 hover:bg-[var(--hover-strong)]"
        aria-label={`Remove ${pending.filename}`}
        title="Remove"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}

function pickIcon(mime: string) {
  if (mime.startsWith("image/")) return ImageIcon;
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml"
  )
    return FileText;
  return FileIcon;
}

function humanSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function extractError(e: unknown): string {
  return apiErrorMessage(e);
}
