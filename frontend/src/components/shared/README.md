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
| `CheckRow`, `CheckCircle`, `Tick` | Anything to tick off |
| `ListDetail` | A list with the open one beside it; one at a time on a phone, with Back |
| `Card` | A few things that belong together. For rows `List`, on the board `Tile` |
| `ActionCard` | Something Promptly offers, asks, does or did. The same card through all its states |
| `Tile` | On the board only |
| `Section` | A heading over a part of a page |
| `Dialog` | One task over the page: in the middle, or from the bottom on a phone |
| `confirm()`, `promptText()` | Yes or no; one line of text |
| `ShareDialog` | Sharing, in every app. Hand it people and what each thing does |
| `MenuButton`, `Menu`, `useContextMenu` | A list of things to do |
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

## Older names

They draw the same things and stay until their app is rebuilt: `Modal`,
`Sheet` (both `Dialog`), and what `@/items/ui` gives out (`ItemButton` is
`Button` with `icon`, `Fab` is the floating button of `PageHeader`). Don't use
them in new screens. A few screens still have a switch of their own
(chat preferences, feature visibility, app settings, spell check, the form
builder, Home, Maps, polls in Rooms): replace it with `Toggle` when you are there.
