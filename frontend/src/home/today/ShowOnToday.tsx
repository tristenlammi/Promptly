import { useDo } from "../act";
import { Row, Toggle } from "../controls/parts";
import { useOnToday, type Offer } from "./onToday";

/** In an opened card: whether it is on Today too. */
export function ShowOnToday({ w }: { w: Offer }) {
  const { homeId } = useDo();
  const it = useOnToday();
  const on = it.has(homeId, w);
  return (
    <div className="hm-list">
      <Row name="Show on Today" note={!on && it.full ? "Today has as many as it holds." : "This card, on your board as well."}>
        <Toggle on={on} label="Show on Today" disabled={!on && it.full} onFlip={() => void (on ? it.remove(homeId, w) : it.add(homeId, w))} />
      </Row>
    </div>
  );
}
