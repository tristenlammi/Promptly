import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Switch, type SideChoice } from "./Switch";

const sides: SideChoice<"a" | "b">[] = [
  { value: "a", label: "Promptly", icon: <i /> },
  { value: "b", label: "Browser", icon: <i />, count: 2, what: "unread" },
];
const marked = () => document.querySelector("[data-on]")?.textContent ?? "";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("goes to the other side at once, and says the one you are on only when it is there", () => {
  const go = vi.fn(() => true);
  const { rerender } = render(<Switch sides={sides} value="a" onChange={go} />);
  fireEvent.click(screen.getByRole("radio", { name: /Browser/ }));
  expect(go).toHaveBeenCalledWith("b");
  expect(marked()).toContain("Browser");
  expect(screen.getByRole("radio", { name: "Promptly" })).toHaveAttribute("aria-checked", "true");
  rerender(<Switch sides={sides} value="b" onChange={go} />);
  expect(marked()).toContain("Browser");
  // From elsewhere, the app's icon say: it follows.
  rerender(<Switch sides={sides} value="a" onChange={go} />);
  expect(marked()).toBe("Promptly");
});

it("comes back when the side did not come, and stays when this window does not change", () => {
  const { rerender } = render(<Switch sides={sides} value="a" onChange={() => true} />);
  fireEvent.click(screen.getByRole("radio", { name: /Browser/ }));
  act(() => void vi.advanceTimersByTime(3000));
  expect(marked()).toBe("Promptly");
  rerender(<Switch sides={sides} value="a" onChange={() => false} />);
  fireEvent.click(screen.getByRole("radio", { name: /Browser/ }));
  expect(marked()).toBe("Promptly");
});

it("keeps its names for a screen reader when it is only icons", () => {
  render(<Switch sides={sides} value={null} onChange={() => true} small />);
  expect(screen.getByRole("radio", { name: /Browser.*2 things unread/ })).toHaveAttribute("title", "Browser");
  expect(marked()).toBe("");
});
