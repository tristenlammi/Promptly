import { ChevronDown, Minimize2 } from "lucide-react";
import { useContext } from "react";
import { useNavigate, type NavigateFunction } from "react-router-dom";

import { IconButton } from "@/components/shared/IconButton";
import { useIsMobile } from "@/hooks/useIsMobile";

import { BoardLead, useInFrame } from "./dockState";

export const BOARD = "/today";

/** Which step of this window's history the open page was reached from the board at. */
let boardStep: number | null = null;
const step = () => (window.history.state as { idx?: number } | null)?.idx ?? 0;
export const openedFromBoard = () => {
  boardStep = step();
};

/** To the board. When it is right behind this page that is a step back, so
 *  the browser's own Back doesn't bring the page up again. */
export function goToBoard(navigate: NavigateFunction): void {
  if (boardStep !== null && boardStep === step() && boardStep > 0) navigate(-1);
  else navigate(BOARD);
}

/**
 * "Back to the board": the first thing at the top of every page inside
 * Promptly. ``PageHeader`` and ``TopNav`` show it by themselves; an app that
 * draws its own top puts it there. Nothing where there is no board: an app in
 * a window of its own, or a page inside another one.
 */
export function BoardButton({ className }: { className?: string }) {
  const here = useInFrame();
  const lead = useContext(BoardLead);
  const phone = useIsMobile();
  const navigate = useNavigate();
  if (!here || !lead) return null;
  return <IconButton label="Back to the board" icon={phone ? ChevronDown : Minimize2} onClick={() => goToBoard(navigate)} className={className} />;
}

/** Whether ``BoardButton`` would show here. */
export function useHasBoardButton(): boolean {
  const here = useInFrame();
  return useContext(BoardLead) && here;
}
