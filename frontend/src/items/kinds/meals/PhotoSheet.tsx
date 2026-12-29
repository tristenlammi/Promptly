import { Camera, Images, ScanBarcode, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import type { ItemHandle } from "@/items/useItem";

import { macrosApi } from "./api";
import { unitWord } from "./bits";
import { errorText, fmtEnergy, guessSlot, meals, normalizeBarcode } from "./lib";
import { Line, lineKcal, lineName } from "./Lines";
import { onDay } from "./rows";
import type { BoxLine, MealsData, PhotoAsk } from "./types";
import type { Macros } from "./useMacros";

type Detector = { detect(src: CanvasImageSource): Promise<{ rawValue: string }[]> };

/** No bigger than a model needs, and without where it was taken. */
async function smaller(src: HTMLVideoElement | Blob): Promise<Blob> {
  const pic = src instanceof Blob ? await createImageBitmap(src) : src;
  const w = pic instanceof HTMLVideoElement ? pic.videoWidth : pic.width;
  const h = pic instanceof HTMLVideoElement ? pic.videoHeight : pic.height;
  const k = Math.min(1, 1280 / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  c.getContext("2d")!.drawImage(pic, 0, 0, c.width, c.height);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("That picture couldn't be read."))), "image/jpeg", 0.85));
}

/**
 * A photo of the plate. What's on it comes back as lines to put right, with
 * one question about what a photo can't show. A barcode in view is read too.
 */
export function PhotoSheet({ item, macros, day, today, onClose, onCode }: { item: ItemHandle<MealsData>; macros: Macros; day: string; today: string; onClose: () => void; onCode: (code: string) => void }) {
  const s = meals(item.data).settings;
  const video = useRef<HTMLVideoElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const live = !!navigator.mediaDevices?.getUserMedia;
  const [view, setView] = useState<"starting" | "on" | "off">(live ? "starting" : "off");
  const [pic, setPic] = useState<string | null>(null);
  const [state, setState] = useState<"aim" | "looking" | "check" | "failed">("aim");
  const [trouble, setTrouble] = useState("");
  const [lines, setLines] = useState<BoxLine[]>([]);
  const [ask, setAsk] = useState<PhotoAsk | null>(null);
  const [said, setSaid] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const gone = useRef(false);
  const code = useRef(onCode);
  code.current = onCode;

  useEffect(() => {
    gone.current = false;
    return () => void (gone.current = true);
  }, []);
  useEffect(() => () => void (pic && URL.revokeObjectURL(pic)), [pic]);

  useEffect(() => {
    if (!live || state !== "aim") return;
    let stream: MediaStream | null = null;
    let timer = 0;
    let alive = true;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } }, audio: false });
        if (!alive || !video.current) return stream.getTracks().forEach((t) => t.stop());
        video.current.srcObject = stream;
        await video.current.play().catch(() => undefined);
        setView("on");
        const Ctor = (window as unknown as { BarcodeDetector?: new (o?: { formats: string[] }) => Detector }).BarcodeDetector;
        if (!Ctor) return;
        const eye = new Ctor({ formats: ["ean_13", "ean_8", "upc_a", "upc_e"] });
        const look = async () => {
          if (!alive || !video.current) return;
          const found = await eye.detect(video.current).catch(() => []);
          const got = found.map((f) => normalizeBarcode(f.rawValue.replace(/\D/g, ""))).find(Boolean);
          if (got && alive) {
            navigator.vibrate?.(30);
            return code.current(got);
          }
          timer = window.setTimeout(() => void look(), 260);
        };
        void look();
      } catch {
        if (alive) setView("off");
      }
    })();
    return () => {
      alive = false;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [live, state]);

  const look = useCallback(
    async (src: HTMLVideoElement | Blob) => {
      try {
        const small = await smaller(src);
        setPic(URL.createObjectURL(small));
        setState("looking");
        const got = await macrosApi.photo(item.fileId, small, "");
        if (gone.current) return;
        if (!got.lines.length) {
          setTrouble("I can't see any food in this one.");
          return setState("failed");
        }
        setLines(got.lines);
        setAsk(got.ask);
        setSaid(null);
        setState("check");
      } catch (e) {
        if (gone.current) return;
        setTrouble(errorText(e));
        setState("failed");
      }
    },
    [item.fileId],
  );

  const answer = (i: number) => {
    const o = ask?.options[i];
    setSaid(i);
    if (o?.one) setLines((ls) => ls.map((l) => (l.name === ask!.name ? { ...l, one: o.one } : l)));
  };
  const total = lines.reduce((t, l) => t + lineKcal(l), 0);
  const log = async () => {
    setBusy(true);
    if (await macros.logLines(lines, { slot: guessSlot(s.meal_slots), date: day })) onClose();
    else setBusy(false);
  };

  return (
    <Dialog open onClose={onClose} title={state === "check" ? "Is this right?" : "Your plate"} widthClass="max-w-[520px]">
      <div className="mc">
        {state === "aim" ? (
          view === "off" ? (
            <div className="mc-shot-none">
              <Camera className="h-8 w-8" />
              <p>{live ? "The camera isn't allowed here. You can pick a photo instead." : "Take a photo of your plate, or pick one."}</p>
              <div className="flex flex-wrap justify-center gap-2">
                <Button variant="primary" onClick={() => file.current?.click()}>
                  Take or pick a photo
                </Button>
                <Button variant="ghost" onClick={() => onCode("")}>
                  <ScanBarcode className="h-[18px] w-[18px]" /> Type a barcode
                </Button>
              </div>
            </div>
          ) : (
            <>
              <div className="mc-shot">
                <video ref={video} playsInline muted aria-label="What the camera sees" />
                <i />
                {view === "starting" && <span className="ui-spin" />}
                <p>A barcode works here too</p>
              </div>
              <div className="mc-shoot">
                <button type="button" className="ui-ib" aria-label="Pick a photo" title="Pick a photo" onClick={() => file.current?.click()}>
                  <Images className="h-5 w-5" />
                </button>
                <button type="button" className="mc-shutter" aria-label="Take the photo" disabled={view !== "on"} onClick={() => video.current && void look(video.current)} />
                <button type="button" className="ui-ib" aria-label="Type a barcode" title="Type a barcode" onClick={() => onCode("")}>
                  <ScanBarcode className="h-5 w-5" />
                </button>
              </div>
            </>
          )
        ) : (
          <>
            <div className="mc-shot" data-small={state === "check" || undefined}>
              {pic && <img src={pic} alt="Your plate" />}
              {state === "looking" && <p className="mc-think">Having a look…</p>}
            </div>
            {state === "failed" && (
              <div className="mc-shot-none !pt-5">
                <p>{trouble}</p>
                <Button onClick={() => setState("aim")}>Try again</Button>
              </div>
            )}
            {state === "check" && (
              <>
                {ask && (
                  <div className="mc-ask">
                    <b>{ask.text}</b>
                    <div className="mc-picks" role="group" aria-label={ask.text}>
                      {ask.options.map((o, i) => (
                        <button key={o.label} type="button" aria-pressed={said === i} onClick={() => answer(i)}>
                          {o.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <ul className="mc-items">
                  {lines.map((l, i) => (
                    <Line key={`${i}${lineName(l)}`} l={l} s={s} onChange={(x) => setLines((ls) => ls.map((y, j) => (j === i ? x : y)))} onRemove={() => setLines((ls) => ls.filter((_, j) => j !== i))} />
                  ))}
                </ul>
                <div className="mc-foot">
                  <button type="button" className="ui-ib" aria-label="Take it again" onClick={() => setState("aim")}>
                    <X className="h-5 w-5" />
                  </button>
                  <Button variant="primary" className="flex-1" loading={busy} disabled={!lines.length || lines.some((l) => !l.one)} onClick={() => void log()}>
                    Put about {fmtEnergy(Math.round(total / 10) * 10, s)} {unitWord(s)} in {onDay(day, today).replace(/^on /, "")}
                  </Button>
                </div>
              </>
            )}
          </>
        )}
        <input
          ref={file}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void look(f);
          }}
        />
      </div>
    </Dialog>
  );
}
