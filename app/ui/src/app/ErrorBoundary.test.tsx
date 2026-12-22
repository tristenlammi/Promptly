import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { report, startReporting } from "@/lib/report";
import { ErrorBoundary } from "./ErrorBoundary";

const sent = vi.fn((_: string) => Promise.resolve());
beforeEach(() => {
  sent.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
  Object.defineProperty(window, "__PP_SHELL__", { value: { report: sent }, configurable: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "__PP_SHELL__");
});

describe("a fault while drawing", () => {
  let broken = true;
  const Part = () => {
    if (broken) throw new Error("no such row");
    return <p>the part</p>;
  };

  it("stays in its part, and can be tried again", async () => {
    broken = true;
    render(
      <>
        <p>the rest</p>
        <ErrorBoundary what="This panel">
          <Part />
        </ErrorBoundary>
      </>,
    );
    expect(screen.getByText("the rest")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("This panel ran into a problem");
    broken = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("the part")).toBeInTheDocument();
  });

  it("is over once the person goes elsewhere", () => {
    broken = true;
    const at = (key: string) => (
      <ErrorBoundary what="This page" resetKey={key}>
        <Part />
      </ErrorBoundary>
    );
    const { rerender } = render(at("a"));
    broken = false;
    rerender(at("b"));
    expect(screen.getByText("the part")).toBeInTheDocument();
  });
});

describe("the app's log", () => {
  it("is told of an error once, with where it was", () => {
    const e = new Error("boom 1");
    report("drawing", e, "\n at Part");
    report("drawing", e, "\n at Part");
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0]![0]).toMatch(/^drawing: Error: boom 1\n[\s\S]*at Part/);
  });

  it("is told of what nothing caught, but not of the browser's harmless notes", () => {
    const stop = startReporting();
    window.dispatchEvent(new ErrorEvent("error", { message: "ResizeObserver loop completed with undelivered notifications." }));
    expect(sent).not.toHaveBeenCalled();
    window.dispatchEvent(new ErrorEvent("error", { message: "boom 2", error: new Error("boom 2") }));
    window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: "boom 3" }));
    expect(sent.mock.calls.map((c) => c[0].split("\n")[0])).toEqual(["uncaught: Error: boom 2", "unhandled promise: boom 3"]);
    stop();
  });
});
