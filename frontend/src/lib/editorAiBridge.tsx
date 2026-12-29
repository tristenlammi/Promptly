import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { create } from "zustand";

import { ask } from "@/components/ask/state";

/**
 * What the Ask panel can do with the document or sheet beside it: read what is
 * selected (when the person puts it in the box), and put an answer at the
 * cursor. Tools in an editor (Sheets' "Explain formula") ask with a question.
 */
export interface EditorAiHooks {
  /** What's selected, as text the model can read — or null. */
  getSelection?: () => { label: string; text: string } | null;
  /** Put an answer (Markdown) into the file at the cursor. */
  insert?: (markdown: string) => void;
}

/** The open editor's, for the panel; null when none is open. */
export const useOpenEditor = create<{ hooks: EditorAiHooks | null }>(() => ({ hooks: null }));

/** Inside the page that shows one file: what's registered there counts. A
 *  workspace's pane is outside it. */
const Ctx = createContext(false);

export function EditorAiBridgeProvider({ children }: { children: ReactNode }) {
  return <Ctx.Provider value>{children}</Ctx.Provider>;
}

/** Register this editor's hooks while it's mounted; the latest object is
 *  always the one used. */
export function useRegisterEditorAi(hooks: EditorAiHooks): void {
  const here = useContext(Ctx);
  const latest = useRef(hooks);
  latest.current = hooks;
  const canInsert = !!hooks.insert;
  useEffect(() => {
    if (!here) return;
    const mine: EditorAiHooks = {
      getSelection: () => latest.current.getSelection?.() ?? null,
      insert: canInsert ? (md) => latest.current.insert?.(md) : undefined,
    };
    useOpenEditor.setState({ hooks: mine });
    return () => {
      if (useOpenEditor.getState().hooks === mine) useOpenEditor.setState({ hooks: null });
    };
  }, [here, canInsert]);
}

/** Ask with a question from a tool in the editor (null outside its page). */
export function useAskEditorAi(): ((question: string) => void) | null {
  return useContext(Ctx) ? askNow : null;
}
const askNow = (question: string) => ask({ text: question });
