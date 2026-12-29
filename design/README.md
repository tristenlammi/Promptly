# One look, one source

`tokens.json` holds every colour, measure and time of Promptly's look. Nothing
else does. After changing it:

    node design/generate.mjs

That writes, and these are never edited by hand:

| File | For |
| --- | --- |
| `frontend/src/styles/tokens.css` | the web app and everything in its frame |
| `app/ui/src/styles/tokens.css` | Promptly for Windows |
| `android/app/src/main/java/org/promptly/sync/look/Tokens.kt` | Compose (`Tokens.light`, `Tokens.dark`) |
| `android/app/src/main/res/values/tokens.xml`, `values-night/tokens.xml` | what Android draws before Compose does |

`node design/generate.mjs --check` fails when one is out of date;
`scripts/check.mjs` runs it.

## Names

Colours say what they are for, not what they look like: `ground` (behind
everything), `sheet` (a page), `card`, `over` (menus, dialogs), `inset` (sunk
in); `well` (plain buttons, fields), `hover`, `active`; `text`, `text-muted`,
`text-subtle`; `accent` (fills and small marks only), `accent-text`,
`highlight` and `ring` (grey: chosen, in focus); and for each of danger,
warning, success and info an `-ink`, `-fill`, `-soft` and `-border`.

The older names (`--bg`, `--surface`, `--danger`, and in the Windows app
`--canvas`, `--fg`) are still there and point at these. New code uses the new
ones.

## Themes

The themes people choose, their own colours included, are computed in
`palette.ts` (the same file twice: `frontend/src/theme/` and `app/ui/src/lib/`)
and laid over the tokens by `wear.ts` and `looks.ts` under the new names, so
the older ones follow. A new colour that a theme should change goes there too.
