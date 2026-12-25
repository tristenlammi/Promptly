import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { DefaultBrowser } from "./DefaultBrowser";

let answer: boolean | null = false;
const web = vi.fn(async () => answer);
const shell = window as unknown as { __PP_SHELL__?: unknown };

afterEach(() => {
  delete shell.__PP_SHELL__;
  web.mockClear();
});

test("opens Windows' settings, and sees it when one comes back", async () => {
  shell.__PP_SHELL__ = { web };
  answer = false;
  render(<DefaultBrowser />);
  fireEvent.click(await screen.findByRole("button", { name: "Make it Promptly" }));
  expect(web).toHaveBeenLastCalledWith("default", { on: true });
  answer = true;
  fireEvent.focus(window);
  expect(await screen.findByText(/open here\.$/)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

test("is not there for a copy that was not installed", async () => {
  shell.__PP_SHELL__ = { web };
  answer = null;
  const { container } = render(<DefaultBrowser />);
  await waitFor(() => expect(web).toHaveBeenCalled());
  expect(container.textContent).toBe("");
});
