import * as RD from "@radix-ui/react-dialog";
import { File, Keyboard } from "lucide-react";
import { useEffect } from "react";
import { useCommands, useRegisterCommands, type Command } from "@/lib/commands";
import { APP_ACTIONS, useShortcut } from "@/lib/keys";
import { OPEN_FILE_COMMAND, Palette } from "./Palette";
import { closePalette, focusReturnTarget, openPalette, togglePalette, usePaletteState } from "./openState";

/*
 * The box to find or ask in, and to run a command from: always mounted, opens on the registry's `palette.open` action (so on
 * whatever chord the person has given it). See ./Palette.tsx for the list and ./build.ts for
 * what it shows and in what order.
 */

/** Whether something can open a file now; read by the "Go to file" command's `when`. */
let fileOpenAvailable = false;

const OWN_COMMANDS: Command[] = [
  {
    id: "palette.shortcuts",
    title: "Keyboard shortcuts",
    group: "General",
    keywords: ["keys", "hotkeys", "bindings", "chords", "help"],
    icon: <Keyboard />,
    run: () => openPalette("?"),
  },
  {
    id: "palette.files",
    title: "Go to file…",
    group: "Go to",
    keywords: ["open", "quick open", "find file"],
    icon: <File />,
    when: () => fileOpenAvailable,
    run: () => openPalette("/"),
  },
];

export function CommandPalette() {
  const open = usePaletteState((s) => s.open);
  const initial = usePaletteState((s) => s.initial);
  const nonce = usePaletteState((s) => s.nonce);
  const from = usePaletteState((s) => s.from);
  useShortcut(APP_ACTIONS.palette, () => togglePalette());
  useRegisterCommands(OWN_COMMANDS, []);
  const commands = useCommands();
  const hasOpenFile = commands.some((c) => c.id === OPEN_FILE_COMMAND);
  useEffect(() => {
    fileOpenAvailable = hasOpenFile;
  }, [hasOpenFile]);

  return (
    <RD.Root open={open} onOpenChange={(o) => (o ? openPalette() : closePalette())}>
      <RD.Portal>
        <RD.Overlay data-veil="" className="fixed inset-0 z-40 animate-fade-in" />
        <RD.Content
          aria-label="Command palette"
          data-command-palette=""
          data-from={from}
          onCloseAutoFocus={(e) => {
            // Give focus back to where it was, unless what was chosen moved it somewhere.
            e.preventDefault();
            const now = document.activeElement;
            if (!now || now === document.body) focusReturnTarget()?.focus();
          }}
          className="rise"
        >
          <RD.Title className="sr-only">Command palette</RD.Title>
          <RD.Description className="sr-only">
            Type to search. Start with greater-than for commands, at for threads, hash for projects, slash for files, question mark for keyboard shortcuts.
          </RD.Description>
          {/* There until it has gone down again; each time it opens it starts clean. */}
          <Palette key={nonce} initial={initial} />
        </RD.Content>
      </RD.Portal>
    </RD.Root>
  );
}
