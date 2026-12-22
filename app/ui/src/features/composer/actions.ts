import { registerActions } from "@/lib/keys";

/** The composer's shortcuts. Rebindable in Settings like every other action. */
export const COMPOSER_ACTIONS = {
  focus: "composer.focus",
  cycleMode: "composer.cycleMode",
  steer: "composer.steer",
  cycleModel: "composer.cycleModel",
} as const;

registerActions([
  { id: COMPOSER_ACTIONS.focus, title: "Focus the message box", defaultChord: "mod+l", group: "Thread" },
  {
    id: COMPOSER_ACTIONS.steer,
    title: "Send into the running turn, or queue when that is what Enter does",
    defaultChord: "mod+shift+enter",
    group: "Thread",
  },
  { id: COMPOSER_ACTIONS.cycleModel, title: "Switch to the next model", defaultChord: "mod+alt+m", group: "Thread" },
  {
    id: COMPOSER_ACTIONS.cycleMode,
    title: "Switch between Build and Plan",
    defaultChord: "shift+tab",
    group: "Thread",
    whenTyping: true,
  },
]);

/** `Settings.ui.composer`: what the person chose about the composer. */
export const COMPOSER_SETTINGS = {
  /** true (default): Enter sends, Shift+Enter is a new line. false: the other way round. */
  enterSends: "composer.enterSends",
  /** true: a message sent while a turn runs goes into that turn when the agent can take it
   *  there. false (default): it waits its turn. The steer shortcut does the other one. */
  steerFirst: "composer.steerFirst",
  /** Set once the person has said yes to Full access the first time. */
  fullAccessConfirmed: "composer.fullAccessConfirmed",
} as const;
