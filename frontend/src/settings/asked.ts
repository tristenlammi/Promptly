import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";

/** An app opened with ``?open=settings`` (Settings, Apps leads there) opens its
 *  own settings, once. */
export function useAskedSettings(open: () => void) {
  const [params, setParams] = useSearchParams();
  const asked = params.get("open") === "settings";
  useEffect(() => {
    if (!asked) return;
    setParams(
      (p) => {
        p.delete("open");
        return p;
      },
      { replace: true },
    );
    open();
    // Only when the address asks: ``open`` is new at every drawing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);
}
