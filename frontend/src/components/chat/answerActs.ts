import { createContext, type ReactNode } from "react";

/** More to do with an answer, after Copy: beside a document, "Put it in". */
export const AnswerActs = createContext<((answer: string) => ReactNode) | null>(null);
