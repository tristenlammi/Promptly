import { toast } from "@/store/toastStore";

import type { ItemHandle } from "./useItem";

/** Said after taking something away, with the way back: nobody is asked first. */
export const gone = (item: Pick<ItemHandle<unknown>, "undo">, said: string) => void toast.info(said, { action: { label: "Undo", onClick: item.undo } });
