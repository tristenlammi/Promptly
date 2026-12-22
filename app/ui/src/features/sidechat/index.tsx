import { MessagesSquare, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, EmptyState, toast } from "@/components/ui";
import { NeedsYouBar } from "@/features/approvals";
import { Composer } from "@/features/composer";
import { Timeline } from "@/features/timeline";
import { call } from "@/lib/engine";
import { errorMessage } from "@/lib/engine/types";
import { upsertThread, useProvider, useSideThread, useThread, useThreadSummary } from "@/stores";

/**
 * Starts a side chat of a thread (replacing the one it has) and returns its id. A side chat
 * knows the thread as it is at its first message and adds nothing to it.
 */
export async function startSideChat(threadId: string): Promise<string | null> {
  try {
    const side = await call("threads.side", { thread_id: threadId });
    upsertThread(side);
    return side.id;
  } catch (e) {
    toast.error("Couldn't open Ask", { description: errorMessage(e) });
    return null;
  }
}

/**
 * FEATURE SLOT: side chat, which the person knows as "Ask". A second conversation beside a thread, for a question that
 * should not interrupt the work or end up in its history. It is a thread of its own with its
 * own timeline and message box, shown only here.
 */
export function SideChatPanel({ threadId }: { threadId: string | null }) {
  const detail = useThread(threadId);
  const summary = useThreadSummary(threadId);
  const thread = detail ?? summary;
  const provider = useProvider(thread?.provider_id);
  const side = useSideThread(threadId);
  const [starting, setStarting] = useState(false);

  // Read while it is shown.
  useEffect(() => {
    if (side?.unread) void call("threads.update", { thread_id: side.id, unread: false }).catch(() => {});
  }, [side?.unread, side?.id]);

  if (!threadId || !thread)
    return <EmptyState compact icon={<MessagesSquare />} title="No thread open" description="Open a thread to ask something on the side." />;
  if (provider && !provider.capabilities.side_chat)
    return (
      <EmptyState
        compact
        icon={<MessagesSquare />}
        title="This agent can't answer on the side"
        description={`${provider.name} can't branch a second conversation off this one.`}
      />
    );

  const start = async () => {
    setStarting(true);
    await startSideChat(threadId);
    setStarting(false);
  };

  if (!side)
    return (
      <EmptyState
        compact
        icon={<MessagesSquare />}
        title="Ask about the project"
        description="Questions here don't steer the work or reach the orchestrator."
        action={
          <Button variant="primary" icon={<Plus />} loading={starting} onClick={() => void start()}>
            Ask a question
          </Button>
        }
      />
    );

  return (
    <div className="flex h-full min-h-0 flex-col" data-thread-side>
      <div className="flex shrink-0 items-center gap-2 border-b border-border-subtle px-3 py-1.5">
        <p className="min-w-0 flex-1 text-xs text-fg-subtle">Knows this thread; nothing here is added to it.</p>
        <Button size="sm" variant="ghost" icon={<Plus />} loading={starting} onClick={() => void start()}>
          New
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <Timeline
          threadId={side.id}
          side
          empty={
            <EmptyState
              compact
              icon={<MessagesSquare />}
              title="What do you want to know?"
              description="Ask about what the agent did, why, or what a piece of code does. The thread carries on meanwhile."
            />
          }
        />
      </div>
      <div className="shrink-0">
        <div className="flex flex-col gap-2 px-4 empty:hidden">
          <NeedsYouBar threadId={side.id} />
        </div>
        <Composer threadId={side.id} side />
      </div>
    </div>
  );
}
