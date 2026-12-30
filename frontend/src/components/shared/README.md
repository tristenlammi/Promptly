# The shared parts

Every app is built from these. How each one is called stands above it in its
file; what they look like, in every state, is on **`/dev/parts`** (a dev build,
or `localStorage.setItem("promptly.dev", "parts")` in the browser and reload).
Colours, measures and times come from `design/tokens.json` (`design/README.md`).

| Part | When |
| --- | --- |
| `PageHeader` | The top of every page: name, parts, people, more, one main action. On a phone the action floats at the bottom right by itself: leave 90 px free below the page |
| `Button` | Words. `primary` once per screen, `secondary` for the rest, `ghost` for Cancel, `danger` only in the dialog that asks |
| `IconButton` | Only an icon. `label` is its name and its tooltip |
| `Segmented` | One of two to four: the parts of an app, or Day / Week / Month |
| `Chip` | Filters that can be on together, and suggestions |
| `Toggle`, `ToggleRow` | On or off, at once. In a list of settings the whole row |
| `ListRow`, `List` | One thing in a list; `List` is the card around rows. Buttons go in `action`, never in the row |
| `CheckRow`, `CheckCircle`, `Tick` | Anything to tick off. `plain` for choosing from a list: no line through what is ticked |
| `ListDetail` | A list with the open one beside it; one at a time on a phone, with Back |
| `Card` | A few things that belong together. For rows `List`, on the board `Tile` |
| `ActionCard` | Something Promptly offers, asks, does or did. The same card through all its states |
| `Tile` | On the board only |
| `Section` | A heading over a part of a page |
| `Dialog` | One task over the page: in the middle, or from the bottom on a phone |
| `confirm()`, `promptText()` | Yes or no; one line of text |
| `ShareDialog` | Sharing, in every app. Hand it people and what each thing does |
| `MenuButton`, `Menu`, `useContextMenu` | A list of things to do. `lift`: opened by holding a finger on the anchor, which comes forward while the rest steps back |
| `Popover` | Anything small that hangs from a button and isn't a menu |
| `toast` (`@/store/toastStore`) | It happened, with Undo where it can be undone. Not for what is already visible |
| `Tooltip` | On icon buttons it is built in |
| `Field`, `TextInput`, `TextArea`, `Select`, `SearchField` | Anything typed or picked |
| `Composer` | Where you say, ask or add something |
| `EmptyState` | Nothing here: what will be, and one button |
| `Skeleton…` | Not here yet, in the shape of what comes. It waits 300 ms by itself |
| `Callout` | Something about the page itself: it couldn't load, it is read-only |
| `Mark` | The little coloured square of an app or a thing |
| `UserAvatar`, `People` | A face; a few faces |
| `Count` | How many are new, or a dot |
| `ProgressRing`, `ProgressBar` | How far along |
| `TimeChart`, `TimeList` | One thing over time: a line, bars, or when it was on. Read along with the pointer, a finger or the arrow keys; `TimeList` is the same as words. It fills the box it is in |
| `Board` (`@/components/board/Board`) | A page of tiles each person lays out themselves (Today, Home). Hand it tiles with a size and limits; a tile draws what fits in the `room` it gets |

## Rules

- **Orange** (`--accent`) is for fills and small marks: the main button, a
  switch that is on, a tick, a count. Never a line around something. Chosen, in
  focus and selected are **grey** (`--active`, `--highlight`, `--ring`).
- An app shows its own colour in its `Mark` and nowhere else.
- One main button per screen. What isn't used every day goes under More.
- No blur, no gradients for show, no capitals for headings, no middle dots
  between words: a second line, or a comma.
- Words a child understands. Buttons say what happens: "Save", "Send", "Delete".
- Undo is better than asking. Ask only when it can't be undone, or when
  something goes to another person.
- Give spacing and width from outside with `className`; it wins over the part's
  own. Don't change a part's colour, height or corners: if a part can't do what
  you need, change the part.
- Text on a dialog, a card or a menu that has to cover what scrolls under it
  (`sticky`) takes `bg-[var(--on,var(--bg))]`: a dialog isn't the colour of a page.
- With a finger everything is at least 44 px to touch, and what is typed in is
  16 px. The parts do that; for your own use the class `ui-reach`.
- Movement: `--motion-fast` (120 ms) for what is under the finger,
  `--motion-base` (200) for what comes and goes, `--motion-slow` (320) for what
  slides or draws. All with `--ease-out`. With reduced motion there is none:
  `index.css` sees to that for every animation and transition in CSS, so don't
  animate from JavaScript.
- A bar at the bottom of the screen says how high it is with
  `useBottomBarInset` (`ToastViewport.tsx`): toasts and the floating button
  move above it.

## In the frame

`components/frame/` puts every page on its sheet over the board, with the dock
below it. What an app has to know:

- Fill your place: `h-full` or `min-h-0 flex-1`, never `100vh`. The page ends
  above the dock by itself; leave no room for it. The notch and the gesture area
  are taken care of too (`--safe-t` and `--safe-b` are 0 inside a page).
- What you fix to the screen stands on
  `calc(12px + var(--dock-room, env(safe-area-inset-bottom, 0px)))`.
- A page that needs all of the screen (a document, a whiteboard, a map, a
  lesson) calls `useDockAside()`. On a phone, one with a box to write in at the
  bottom calls `useOwnBar()`. The dock itself is the same on every page: on a
  computer nothing in it may change its width or move its icons.
- Ask is one panel beside every page. Don't build your own: say what is open
  with `useAskPage` (`components/ask/context.ts`), and open it with `ask()`
  (`components/ask/state.ts`). `useIsMobile(1023)` counts the room it takes.
- Start with `PageHeader` (`TopNav` looks the same and is on pages not rebuilt
  yet). It has the way back to the board by itself. Where a column beside the
  page has it, wrap the page in `<BoardLead.Provider value={false}>`; where you
  draw your own top, use `BoardButton`.
- An app's own tabs go under its name on a phone (`Segmented`), not at the
  bottom: there is one bar there, and it is the dock. In a window of its own
  (`useInFrame()` is false) an app may keep its bar.
- `z-index` below 35 inside a page; dialogs, menus and what covers the whole
  screen are at 40 and up, over the dock.
- The box is `useUIStore.openBox(text?)`. What your app can do from it goes in
  `usePaletteActions`, what it can find in `/api/today/search`.
- A tile for the board: give it `w`, `h` (half rows of 70 px, or a function of
  the width; `rows(px)` and `listRows(n, px)` work it out) and `body(room)`, in
  `components/today/tiles.tsx`. Draw what fits in `room`, say the rest with
  `More`. Whatever opens your app is a link in the tile: the page grows out of
  it by itself.

## Older names

They draw the same things and stay until their app is rebuilt: `Modal`,
`Sheet` (both `Dialog`), and what `@/items/ui` gives out (`ItemButton` is
`Button` with `icon`, `Fab` is the floating button of `PageHeader`). Don't use
them in new screens. A few screens still have a switch of their own
(chat preferences, feature visibility, app settings, spell check, the form
builder, Home, Maps, polls in Rooms): replace it with `Toggle` when you are there.
