import type { AskPage } from "@/components/ask/context";

/** Rooms is private: the Ask panel sees nothing of it, and says so. */
export const ROOMS_ASK: AskPage = { app: "rooms", closed: true };
