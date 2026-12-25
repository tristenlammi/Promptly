import { useOpenComputers } from "./computers";
import { hasPhoneBrowser, useSides } from "./phoneBrowser";
import { SidesSwitch } from "./SidesSwitch";

/** In the Android app, on top of every page of Promptly: the switch, where the browser beside it
 *  has the same one (50px and a line, as `SWITCH` in its Screen.kt). */
export function PhoneSides() {
  useSides();
  return hasPhoneBrowser() ? <Strip /> : null;
}

function Strip() {
  const { computers } = useOpenComputers();
  return (
    <div className="flex h-[51px] shrink-0 items-center border-b border-[var(--border)] bg-[var(--surface)] px-2">
      <SidesSwitch side="promptly" projects={computers.length > 0} className="w-full" />
    </div>
  );
}
