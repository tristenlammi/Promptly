import { ArrowLeft, Bell, Copy, GitBranch, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  Badge,
  Button,
  Callout,
  Checkbox,
  CodeBlock,
  ConfirmDialog,
  ContextMenu,
  Dialog,
  DiffView,
  DropdownMenu,
  EmptyState,
  ErrorState,
  Field,
  IconButton,
  Input,
  Kbd,
  Markdown,
  PanelGroup,
  PanelHandle,
  Popover,
  ResizablePanel,
  ScrollArea,
  SegmentedControl,
  Select,
  Skeleton,
  SkeletonText,
  Spinner,
  StatusDot,
  Switch,
  TabPanel,
  Tabs,
  Textarea,
  toast,
  Tooltip,
} from "@/components/ui";
import { href } from "../router";
import { SAMPLE_CODE, SAMPLE_MARKDOWN, SAMPLE_PATCH } from "./samples";

/** #/dev/components: every shared component, in the light and the dark theme side by side. */
export default function DevComponents() {
  return (
    <div className="h-full overflow-y-auto bg-canvas">
      <header className="sticky top-0 z-10 flex h-10 items-center gap-3 border-b border-border bg-sidebar px-3">
        <a href={href({ name: "home" })} className="flex items-center gap-1 rounded-sm text-sm text-fg-muted hover:text-fg focus-ring">
          <ArrowLeft className="size-4" /> Back
        </a>
        <h1 className="text-sm font-semibold">Components</h1>
        <span className="text-xs text-fg-subtle">Menus, dialogs and tooltips open in the page's own theme.</span>
      </header>
      <div className="grid grid-cols-1 xl:grid-cols-2">
        <div data-theme="light" className="bg-canvas text-fg">
          <Gallery theme="Light" />
        </div>
        <div data-theme="dark" className="bg-canvas text-fg">
          <Gallery theme="Dark" />
        </div>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-border-subtle px-6 py-5">
      <h2 className="mb-3 text-2xs font-medium uppercase tracking-wide text-fg-subtle">{title}</h2>
      <div className="flex flex-col gap-3">{children}</div>
    </section>
  );
}

function RowOf({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}

function Gallery({ theme }: { theme: string }) {
  const [sw, setSw] = useState(true);
  const [cb, setCb] = useState<boolean>(true);
  const [seg, setSeg] = useState<"build" | "plan">("build");
  const [sel, setSel] = useState<string>("sonnet");
  const [tab, setTab] = useState("one");
  const [text, setText] = useState("This textarea grows as you type.\nTry adding lines.");
  const [dialog, setDialog] = useState(false);
  const [confirm, setConfirm] = useState(false);

  return (
    <div>
      <div className="px-6 pt-5 text-lg font-semibold">{theme}</div>

      <Section title="Colours">
        <div className="grid grid-cols-4 gap-2 text-2xs sm:grid-cols-8">
          {["canvas", "sidebar", "surface", "subtle", "muted", "overlay", "accent", "accent-soft", "success", "warning", "danger", "info", "diff-add-bg", "diff-add-word", "diff-del-bg", "diff-del-word"].map((c) => (
            <div key={c} className="flex flex-col gap-1">
              <div className="h-8 rounded-md border border-border" style={{ background: `var(--${c})` }} />
              <span className="truncate text-fg-subtle">{c}</span>
            </div>
          ))}
        </div>
        <p className="text-base">
          <span className="text-fg">fg</span> · <span className="text-fg-muted">fg-muted</span> ·{" "}
          <span className="text-fg-subtle">fg-subtle</span> · <span className="text-accent-text">accent-text</span> ·{" "}
          <span className="text-success-text">success</span> · <span className="text-warning-text">warning</span> ·{" "}
          <span className="text-danger-text">danger</span> · <span className="text-info-text">info</span> ·{" "}
          <span className="font-mono text-sm">monospace 0Oo1lI</span>
        </p>
      </Section>

      <Section title="Buttons">
        <RowOf>
          <Button variant="primary">Primary</Button>
          <Button>Secondary</Button>
          <Button variant="outline">Outline</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="danger" icon={<Trash2 />}>
            Delete
          </Button>
          <Button loading>Saving</Button>
          <Button disabled>Disabled</Button>
        </RowOf>
        <RowOf>
          <Button size="sm">Small</Button>
          <Button size="md">Medium</Button>
          <Button size="lg" variant="primary" icon={<Plus />}>
            Large
          </Button>
          <IconButton label="Edit" icon={<Pencil />} />
          <IconButton label="Copy" icon={<Copy />} variant="secondary" />
          <IconButton label="Notify" icon={<Bell />} active />
          <IconButton label="Add" icon={<Plus />} variant="primary" shortcut="thread.new" />
        </RowOf>
      </Section>

      <Section title="Fields">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Name" hint="What the project is called." htmlFor={`name-${theme}`}>
            <Input id={`name-${theme}`} placeholder="acme-web" />
          </Field>
          <Field label="Branch" error="That branch already exists." htmlFor={`branch-${theme}`}>
            <Input id={`branch-${theme}`} invalid defaultValue="main" leading={<GitBranch />} />
          </Field>
        </div>
        <Textarea aria-label="Notes" value={text} onChange={(e) => setText(e.target.value)} minRows={2} maxRows={6} />
        <RowOf>
          <Select
            aria-label="Model"
            value={sel}
            onChange={setSel}
            options={[
              { value: "opus", label: "Opus", description: "Most capable" },
              { value: "sonnet", label: "Sonnet", description: "Balanced" },
              { value: "haiku", label: "Haiku", description: "Fastest" },
            ]}
          />
          <Switch aria-label="Example switch" checked={sw} onChange={setSw} />
          <Checkbox label="Stage everything" checked={cb} onChange={setCb} />
          <Checkbox label="Indeterminate" checked="indeterminate" onChange={() => {}} />
          <SegmentedControl
            aria-label="Mode"
            value={seg}
            onChange={setSeg}
            segments={[
              { value: "build", label: "Build" },
              { value: "plan", label: "Plan" },
            ]}
          />
        </RowOf>
      </Section>

      <Section title="Badges, keys, status">
        <RowOf>
          <Badge>neutral</Badge>
          <Badge tone="accent">accent</Badge>
          <Badge tone="success">success</Badge>
          <Badge tone="warning">warning</Badge>
          <Badge tone="danger">danger</Badge>
          <Badge tone="info">info</Badge>
          <Badge mono icon={<GitBranch />}>
            feat/pagination
          </Badge>
          <Kbd chord="mod+k" />
          <Kbd chord="mod+shift+p" />
          <Kbd chord="escape" />
          <StatusDot tone="accent" pulse label="running" />
          <StatusDot tone="warning" label="needs you" />
          <StatusDot tone="danger" label="failed" />
          <Spinner size="sm" />
          <Spinner />
        </RowOf>
      </Section>

      <Section title="Overlays">
        <RowOf>
          <Tooltip content="A tooltip" shortcut="palette.open">
            <Button>Hover me</Button>
          </Tooltip>
          <Popover trigger={<Button>Popover</Button>}>
            <div className="w-56 text-sm">A popover holds a small form or a list.</div>
          </Popover>
          <DropdownMenu
            trigger={<IconButton label="More" icon={<MoreHorizontal />} variant="secondary" />}
            items={[
              { label: "Actions", heading: true },
              { label: "Rename", icon: <Pencil />, chord: "f2", onSelect: () => toast("Rename") },
              { label: "Copy id", icon: <Copy />, onSelect: () => toast.success("Copied") },
              { label: "Move to", items: [{ label: "acme-web" }, { label: "billing-service" }] },
              {},
              { label: "Delete", icon: <Trash2 />, danger: true, onSelect: () => setConfirm(true) },
            ]}
          />
          <ContextMenu items={[{ label: "Open" }, { label: "Reveal in folder" }, {}, { label: "Delete", danger: true }]}>
            <div tabIndex={0} className="rounded-md border border-dashed border-border px-3 py-1.5 text-sm text-fg-muted focus-ring">
              Right-click me
            </div>
          </ContextMenu>
          <Button onClick={() => setDialog(true)}>Dialog</Button>
          <Button variant="danger" onClick={() => setConfirm(true)}>
            Confirm
          </Button>
        </RowOf>
        <RowOf>
          <Button size="sm" onClick={() => toast("Saved to the project")}>
            Toast
          </Button>
          <Button size="sm" onClick={() => toast.success("Committed", { description: "3 files on feat/pagination" })}>
            Success
          </Button>
          <Button size="sm" onClick={() => toast.warning("The engine is slow to answer")}>
            Warning
          </Button>
          <Button
            size="sm"
            onClick={() =>
              toast.error("Couldn't push", { description: "The remote has work you don't have.", action: { label: "Pull first", onClick: () => {} } })
            }
          >
            Error
          </Button>
        </RowOf>
        <Dialog
          open={dialog}
          onOpenChange={setDialog}
          title="Rename thread"
          description="A short name you'll recognise in the list."
          footer={
            <>
              <Button variant="ghost" onClick={() => setDialog(false)}>
                Cancel
              </Button>
              <Button variant="primary" onClick={() => setDialog(false)}>
                Rename
              </Button>
            </>
          }
        >
          <Input aria-label="Title" defaultValue="Add pagination to invoices" autoFocus />
        </Dialog>
        <ConfirmDialog
          open={confirm}
          onOpenChange={setConfirm}
          title="Delete this thread?"
          description="Its conversation is removed. This can't be undone."
          confirmLabel="Delete"
          destructive
          onConfirm={() => new Promise((r) => setTimeout(r, 600))}
        />
      </Section>

      <Section title="Tabs">
        <Tabs
          aria-label="Example tabs"
          value={tab}
          onChange={setTab}
          tabs={[
            { value: "one", label: "Changes", badge: <Badge>3</Badge> },
            { value: "two", label: "Files" },
            { value: "three", label: "Disabled", disabled: true },
          ]}
          className="rounded-md border border-border"
        >
          <TabPanel value="one" className="p-3 text-sm">
            First panel.
          </TabPanel>
          <TabPanel value="two" className="p-3 text-sm">
            Second panel.
          </TabPanel>
        </Tabs>
      </Section>

      <Section title="States">
        <Callout tone="info" title="Heads up">
          The agent works in its own worktree.
        </Callout>
        <Callout tone="warning" title="Codex is signed out" action={<Button size="sm">Sign in</Button>}>
          Run <code className="font-mono">codex login</code> in a terminal.
        </Callout>
        <Callout tone="danger" title="The turn failed">
          The command exited with code 1.
        </Callout>
        <Callout tone="success">All checks passed.</Callout>
        <div className="grid grid-cols-2 gap-3 rounded-md border border-border">
          <EmptyState compact icon={<GitBranch />} title="No changes" description="The agent hasn't changed anything yet." />
          <ErrorState compact message="The engine took too long to answer." onRetry={() => {}} />
        </div>
        <div className="flex gap-3">
          <Skeleton className="size-8 rounded-full" />
          <SkeletonText lines={3} className="flex-1" />
        </div>
      </Section>

      <Section title="Scroll area and panels">
        <div className="h-40 rounded-md border border-border">
          <PanelGroup orientation="horizontal">
            <ResizablePanel id="a" defaultSize={160} minSize={100}>
              <ScrollArea className="h-full">
                <div className="p-2 text-sm">
                  {Array.from({ length: 30 }, (_, i) => (
                    <div key={i}>Line {i + 1}</div>
                  ))}
                </div>
              </ScrollArea>
            </ResizablePanel>
            <PanelHandle />
            <ResizablePanel id="b" minSize={100}>
              <div className="p-2 text-sm text-fg-muted">Drag the line, or focus it and use the arrow keys.</div>
            </ResizablePanel>
          </PanelGroup>
        </div>
      </Section>

      <Section title="Code and diff">
        <CodeBlock code={SAMPLE_CODE} language="tsx" filename="src/InvoiceTable.tsx" lineNumbers />
        <div className="overflow-hidden rounded-md border border-border">
          <DiffView patch={SAMPLE_PATCH} />
        </div>
      </Section>

      <Section title="Markdown">
        <Markdown>{SAMPLE_MARKDOWN}</Markdown>
      </Section>
    </div>
  );
}
