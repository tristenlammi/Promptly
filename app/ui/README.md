# UI

React 19 + TypeScript (strict, `noUncheckedIndexedAccess`) + Vite + Tailwind v4. Talks to the
engine only over its WebSocket, through the typed client. Read `../docs/AGENTS.md` first.

```
npm install
npm run dev:mock     # the whole app against the in-browser mock engine (no engine needed)
npm run dev          # against a real engine: ?engine=ws://127.0.0.1:<port>/ws?token=...
npm run typecheck && npm run lint && npm run test && npm run build
npx vitest run src/features/<name>     # your feature's tests
```

Mock URL switches: `?speed=instant` (no delays), `?mock=empty` (no projects: the welcome
screen), `?mock` (use the mock even in `npm run dev`). In mock mode settings persist in
`localStorage` (`pp.mock.settings`); clear it to start fresh.

## Where things live

| Path | What | Who edits |
|---|---|---|
| `src/protocol/` | Generated from `crates/protocol`. Never edit. Import from `@/protocol`. | nobody |
| `src/lib/engine/` | The engine client (`EngineClient`, `SocketEngine`), `call`, `on`. | foundation |
| `src/lib/engine/mock/` | The mock engine: the whole protocol in the browser. | foundation |
| `src/lib/keys/` | Shortcut registry (actions, chords, `useShortcut`). | foundation |
| `src/lib/commands/` | Command registry the palette reads. | foundation |
| `src/lib/format.ts`, `cn.ts`, `openExternal.ts`, `mergePatch.ts` | Small helpers. | foundation |
| `src/stores/` | zustand stores for engine state, and their hooks. | foundation |
| `src/styles/` | Tokens (`tokens.css`, written by `design/generate.mjs`), their Tailwind mapping (`index.css`), the shared parts (`parts.css`) and the frame (`frame.css`). | foundation |
| `src/components/ui/` | Shared components. Import from `@/components/ui`. | foundation |
| `src/components/providers/` | Agent (provider) pieces several places show: setup help, "Check again", the "no agent is ready" callout. Import from `@/components/providers`. | shared |
| `src/app/` | The frame: routing, the page as a sheet and the dock under it (`Frame`, `Dock`, `dockPrefs`, `grow`), layout, top bar, banner, theme, built-in commands. | foundation |
| `src/features/<name>/` | One feature each. **Yours only.** | feature agent |

A component the foundation lacks: build it inside your feature folder; if others would need it,
say so in your report rather than adding it to `components/ui`.

## Feature slots

Each slot is `src/features/<name>/index.tsx` and exports a FIXED name and props. Today each
holds a plain working placeholder. Replace the inside of your folder (split it into as many
files as you like); keep the export and its props exactly.

| Folder | Export | Props | Mounted |
|---|---|---|---|
| `start` | `StartPage` | none | centre on `#/` when there is a project, at the computer |
| `sidebar` | `Sidebar` | `framed` | the list inside the page of a project or chat |
| `timeline` | `Timeline` | `threadId: string` | centre, above the composer |
| `composer` | `Composer` | `threadId: string` | centre, bottom |
| `approvals` | `ApprovalCard`, `QuestionCard`, `PlanCard` | `item: Item` | by the timeline, for items of kind `approval`, `question`, `plan` |
| `changes` | `ChangesPanel` | `threadId: string \| null` | right panel, tab Changes |
| `files` | `FilesPanel` | `workspace: WorkspaceRef \| null` | right panel, tab Files |
| `git` | `GitPanel` | `workspace: WorkspaceRef \| null` | right panel, tab Git |
| `preview` | `PreviewPanel` | `threadId: string \| null` | right panel, tab Preview |
| `terminal` | `TerminalDrawer` | `workspace: WorkspaceRef \| null` | bottom drawer (mounted only while open) |
| `settings` | `SettingsPage` | `section: string` | centre on `#/settings/<section>` |
| `palette` | `CommandPalette` | none | always mounted; opens itself on `palette.open` |
| `onboarding` | `Welcome` | none | centre on `#/` when there is no project |

`null` means nothing is open for that panel: show an `EmptyState`. The workspace is the open
thread's (`{kind:"thread"}`), else the open project's. Only the visible right-panel tab is
mounted; the panel is a floating overlay below 1000 px wide.

Cross-feature imports: only `timeline` imports from `approvals` (by design). Otherwise do not
import another feature; share through stores, commands and routes.

## Talking to the engine

```ts
import { call, on, getEngine, errorMessage, isEngineError } from "@/lib/engine";

const thread = await call("threads.create", { project_id });       // typed params and result
try { await call("git.push", { workspace }); }
catch (e) { toast.error("Couldn't push", { description: errorMessage(e) }); } // EngineError: code + sentence
const off = on("terminal.output", (d) => term.write(d.data));      // returns unsubscribe
```

- Client codes besides the engine's: `timeout` (default 30 s; `call(m, p, { timeoutMs })`),
  `disconnected`, `aborted` (`{ signal }`).
- The engine does not replay events after a reconnect. The stores re-fetch what they hold; a
  feature that keeps its own engine state (a file tree, a diff) should reload when
  `useConnectionStore(s => s.state.status)` returns to `"open"`.
- After `checkpoints.restore` with `rewind_conversation`, call `loadThreadDetail(threadId)`:
  there is no event for removed turns.

## Stores (`@/stores`)

All load on first use and follow the engine's events (wired once in `stores/sync.ts`).

| Hook | Gives |
|---|---|
| `useConnection()`, `useIsOnline()`, `useConnectionStore` | connection state, `everOpened`, `resyncing` |
| `useSettings()`, `updateSettings(patch)`, `useUiSetting(path, fallback)`, `updateUiSettings(patch)` | settings; merge-patch updates (optimistic); `Settings.ui` for UI memory (debounced). Namespace your `ui` keys by feature: `{ timeline: {...} }` |
| `useProviders()`, `useProvider(id)`, `isProviderReady(p)`, `refreshProviders()`, `useRateLimits(id)` | agents |
| `useProjects()`, `useProject(id)` | projects |
| `useOrganising()`, `lastUsedProject(projects, archived)` | the project tabs, and which projects are pinned and archived (kept in `Settings.ui.projects`) |
| `useThreads(projectId \| null, { includeArchived })`, `useThreadSummary(id)` | thread list, newest first |
| `useThreadDetail(id)` → `{status, error}`; `useThread(id)`, `useRootItemIds(id)`, `useItemIds(id)`, `useChildItemIds(id, parentId)`, `useItem(id, itemId)`, `useTurnIds(id)`, `useTurn(id, turnId)`, `useRunningTurn(id)` | a thread's timeline |
| `useGitStatus(workspace)`, `loadGitStatus`, `putGitStatus`, `workspaceKey` | git status per workspace |
| `useAppInfo()` | version, platform, home and data folders |

Timeline performance: items are stored by id with id lists in `seq` order. A delta changes only
its item's object, so a row that subscribes with `useItem(threadId, itemId)` is the only thing
that re-renders while text streams; `useRootItemIds` returns the same array until an item is
added. Timeline events are applied in batches once per animation frame. Pure merge logic is in
`stores/timeline.ts` (tested).

## Design system

Tokens are CSS variables in `src/styles/tokens.css` (light and dark; from `design/tokens.json`), exposed as Tailwind
utilities. Tailwind's own palette is switched off: only tokens exist. The look follows Promptly,
the web app: warm paper and brown surfaces, terracotta only for fills and small marks, buttons with soft corners, grey outlines, DM Sans.
A `@property` counts for the whole window: never give it a token's name.

- The ground behind the page and its dock: `bg-ground`; plain buttons and fields: `bg-well`. Measures by name:
  `rounded-row|btn|box|card|dlg|tile`, `h-control|small|row|row2|head`.
- Surfaces: `bg-canvas` (thread), `bg-sidebar` (side areas), `bg-surface` (cards), `bg-subtle`
  (insets, code), `bg-muted`, `bg-overlay` (menus, dialogs), `bg-hover`, `bg-active`, `bg-backdrop`.
- Text: `text-fg`, `text-fg-muted`, `text-fg-subtle`, `text-fg-disabled`.
- Lines: `border-border`, `border-border-strong`, `border-border-subtle`.
- Accent (one): `bg-accent text-on-accent` fills, `text-accent-text`, `bg-accent-soft`, `border-accent-border`.
- Projects: `bg-tile-1` to `bg-tile-6`, their marks (`ProjectTile`), with a white letter.
- Meaning: `success|warning|danger|info` each with `-text`, `-soft`, `-border` (and the base for fills/dots).
- Diffs: `bg-diff-add-bg`, `bg-diff-add-word`, `text-diff-add-fg`, `bg-diff-add-gutter`, same for `del`, and `diff-hunk-bg/fg`.
- Type: `font-sans`, `font-mono` (DM Sans comes with the app; code uses the system's). Sizes: `text-2xs` 11,
  `xs` 12, `sm` 13, `base` 14 (body), `md` 15, `lg` 17, `xl` 20, `2xl` 24. 1rem is 14 px, so spacing follows.
- Radius `rounded-xs|sm|md|lg|xl` (4–14 px); shadows `shadow-xs|sm|md|lg`.
- Focus: every focusable thing gets a ring from `:focus-visible`; add `focus-ring` to custom
  controls. Animations: `animate-fade-in`, `animate-pop-in`, `animate-slide-up`, `animate-shimmer`.
- Theme: `<html data-theme>`; `dark:` follows it. Never hard-code a colour.

Components (`@/components/ui`): `Button` (`primary|secondary|outline|ghost|danger`, `sm|md|lg`,
`loading`, `icon`), `IconButton` (required `label`, tooltip, `shortcut`, `active`), `Input`,
`Field`, `Textarea` (auto-grow, `bare`), `Select`, `Switch`, `Checkbox`, `SegmentedControl`,
`Dialog`, `ConfirmDialog` (async confirm, shows errors), `Popover`, `Tooltip` (+`shortcut`),
`DropdownMenu`/`ContextMenu` (shared `MenuEntry[]`), `Tabs`/`TabPanel`, `toast()` /
`toast.success|warning|error`, `Kbd` (`chord="mod+k"`), `Spinner`, `Skeleton`, `SkeletonText`,
`ScrollArea`, `Badge`, `StatusDot`, `EmptyState`, `ErrorState`, `Callout`, `PanelGroup` /
`ResizablePanel` / `PanelHandle` (react-resizable-panels v4: numbers are pixels), `CodeBlock`
(shiki, lazy languages, both themes, streaming-safe), `DiffView` (unified diff with word-level
marks) and `parsePatch`, `Markdown` (GFM, no raw HTML, pictures not fetched, links via
`openExternal`, memoised per block so streaming is cheap). See them all at `#/dev/components`.

## Routes (`@/app/router`)

`#/`, `#/p/<project>`, `#/t/<thread>`, `#/settings/<section>`, `#/dev/components`.
`useRoute()`, `navigate({ name: "thread", threadId })`, `href(route)` for `<a href>`.
Context: `useCurrentThreadId()`, `useCurrentProjectId()`, `useCurrentWorkspace()` (`@/app/context`).
Layout: `useLayout()`, `setLayout`, `showRightTab("git")`, `toggleTerminal()` (`@/app/layout`).
`createThreadAndOpen(projectId?)` (`@/app/actions`).

## Shortcuts and commands

```ts
// At module load of your feature: declare actions (id "feature.verb", default chord).
import { registerActions, useShortcut, useChord } from "@/lib/keys";
registerActions([{ id: "timeline.jumpToEnd", title: "Jump to the end", defaultChord: "mod+end", group: "Thread" }]);
// In a component: handle it while mounted (latest mounted wins; return false to pass).
useShortcut("timeline.jumpToEnd", () => scrollToEnd());

// Commands for the palette (while mounted, or registerCommand() for the app's life).
import { useRegisterCommands } from "@/lib/commands";
useRegisterCommands([{ id: "git.commit", title: "Commit", group: "Git", shortcut: "git.commit", run: commit }], [commit]);
```

Chords: `mod` is Ctrl (⌘ on macOS); `mod+shift+k`, `alt+1`, `escape`. The person's overrides
come from `Settings.keybindings` (id → chord, `""` unbinds) and apply at once. A command with a
`shortcut` runs on that chord when no component handles the action. In text fields only chords
with Ctrl/⌘/Alt (or Esc) fire unless the action says `whenTyping`. `IconButton shortcut=` and
`Tooltip shortcut=` show the current chord. Frame actions are in `lib/keys/actions.ts`
(`APP_ACTIONS`): palette `mod+k`, sidebar `mod+b`, side panel `mod+alt+b`, terminal `mod+j`, new
thread `mod+n`, settings `mod+,`, panel tabs `mod+shift+1..4`.

## Testing against the mock

```ts
import { setupMockEngine } from "@/test/mockEngine";
let env: Awaited<ReturnType<typeof setupMockEngine>>;
beforeEach(async () => { env = await setupMockEngine(); });   // { seed: false } for no projects
afterEach(() => env.stop());
// env.engine.data       the mock's state, to inspect or change
// env.engine.simulateDisconnect() / simulateReconnect()
```

Seeded ids (`PROJECT_IDS`, `SHOWCASE_THREAD_ID`, `RUNNING_THREAD_ID` from
`@/lib/engine/mock`): projects `p-acme-web` (git, uncommitted work), `p-billing` (git, Rust),
`p-notes` (not git). Threads: `t-showcase` (every item kind; open approvals `req-open-cmd`,
`req-open-fc`, `req-open-plan`, `req-open-tool`, open question `req-open-q`), `t-pagination`
(runs a turn right after connect), `t-dark-mode` (supervised, open approval), `t-flaky`
(failed), `t-readme` (unread), `t-react19` (archived), `t-codex-login` (signed-out provider →
`provider_unavailable`), `t-schema` (plan mode), and more.

The scripted agent: reasoning, a message, file reads, a search, a command, a file change (that
really changes the workspace: git status, diffs, `files.changed`), todos, a final markdown
message, usage. Access `supervised` asks before commands and edits; `auto_edit` asks before
commands; `full_access` never asks. Plan mode writes a plan and asks to approve it. Words in the
message: `ask` → a question; `fail` → a failing command and a failed turn; `slow` → long output.

jsdom notes: every element sits at (0,0), so in tests that render the whole frame the panel
separators catch clicks; focus a field and use `user.keyboard` instead of `user.type`. Test
your feature component on its own where you can.
