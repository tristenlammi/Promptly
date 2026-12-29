import { createContext, type ReactNode } from "react";

/** More to do with an answer, after Copy: beside a document, "Put it in"; beside an app,
 *  what it offers (`components/ask/acts.ts`). */
export const AnswerActs = createContext<((answer: string) => ReactNode) | null>(null);
