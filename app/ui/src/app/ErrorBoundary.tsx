import { Component, type ReactNode } from "react";
import { Button } from "@/components/ui";

interface Props {
  /** What failed, as the start of a sentence: "This panel". */
  what: string;
  /** When this changes (the person went elsewhere) it is tried again by itself. */
  resetKey?: string;
  children: ReactNode;
}

/**
 * Keeps a fault in one part of the window to that part, which says so and can be tried again;
 * without it React takes the whole window away. The log is told by `createRoot` (main.tsx).
 */
export class ErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(before: Props) {
    if (this.state.failed && before.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 bg-canvas p-6 text-center">
        <div>
          <p className="text-sm font-medium text-fg">{this.props.what} ran into a problem</p>
          <p className="mt-1 max-w-80 text-sm text-fg-muted">Your work and the agents are not affected. What went wrong is in the app's log.</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => this.setState({ failed: false })}>
            Try again
          </Button>
          <Button size="sm" variant="ghost" onClick={() => window.location.reload()}>
            Reload the window
          </Button>
        </div>
      </div>
    );
  }
}
