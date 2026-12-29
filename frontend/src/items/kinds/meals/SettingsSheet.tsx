import { Dialog } from "@/components/shared/Dialog";
import { Toggle } from "@/components/shared/Toggle";
import type { ItemHandle } from "@/items/useItem";

import { meals } from "./lib";
import { MealsAndReminders, Preferences } from "./Targets";
import type { MealsData } from "./types";

export function SettingsSheet({ item, open, onClose }: { item: ItemHandle<MealsData>; open: boolean; onClose: () => void }) {
  const s = meals(item.data).settings;
  return (
    <Dialog open={open} onClose={onClose} title="Settings" widthClass="max-w-[560px]">
      <div className="mc flex flex-col gap-6">
        <label className="mc-field">
          <span>
            Pencil in what comes next
            <small>What you usually have, dinner from Recipes, a shake after training. It only counts once you tap it.</small>
          </span>
          <Toggle label="Pencil in what comes next" checked={s.suggestions !== false} onChange={(on) => item.update((d) => void (d.settings.suggestions = on))} />
        </label>
        <MealsAndReminders item={item} />
        <Preferences item={item} />
      </div>
    </Dialog>
  );
}
