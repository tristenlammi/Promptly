import { MapPin, MoreHorizontal } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { PlacePreviewSheet } from "@/components/PlacePreviewSheet";
import { findAddresses, splitAddresses } from "@/lib/addresses";
import { useMapsReady } from "@/maps/useMapsReady";

import { mailApi } from "./api";
import { withoutQuoted, withoutQuotedText } from "./quoted";

const FRAME_STYLE = `body{margin:0;padding:2px;font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;color:#2B2622;background:#fff;word-break:break-word}
img{max-width:100%;height:auto}table{max-width:100%}a{color:#B85C38}blockquote{margin:0 0 0 12px;padding-left:12px;border-left:2px solid #E5DDD5;color:#6B635B}
img[data-remote-src]{display:none}`;
const themed = (dark: boolean) => `:root{color-scheme:${dark ? "dark" : "light"}}body{padding:0;background:transparent;color:${dark ? "#F5F5F4" : "#1A1A19"}}p:first-child{margin-top:0}a{color:inherit}${dark ? "blockquote{border-color:#4A443D;color:#A39B90}" : ""}`;

function useIsDark(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const seen = new MutationObserver(changed);
      seen.observe(document.documentElement, { attributeFilter: ["class"] });
      return () => seen.disconnect();
    },
    () => document.documentElement.classList.contains("dark"),
  );
}

/** Words without colours of their own take the page's, also in the dark. A newsletter that
 *  picked its colours keeps the white paper it was made on. */
const OWN_LOOK = /bgcolor|background|(?:^|[\s;"'])color\s*[:=]|<img|<table/i;

/** What an email looks like, in a page of its own. It's a sandbox with no scripts,
 *  and its own rules forbid fetching anything, so a message can't run code or tell
 *  anyone you opened it until you say so. */
/** The "…" under an email whose quoted earlier messages are folded away. */
function QuotedToggle({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  const label = shown ? "Hide quoted text" : "Show quoted text";
  return (
    <button type="button" onClick={onToggle} aria-expanded={shown} aria-label={label} title={label} data-testid="mail-quoted-toggle" className="ui-reach mt-3 inline-flex h-7 items-center rounded-lg bg-[var(--inset)] px-2.5 text-[var(--text-muted)] hover:text-[var(--text)]">
      <MoreHorizontal className="h-4 w-4" aria-hidden />
    </button>
  );
}

export function MessageBody({ html, text, subject, remoteImages, clipped }: { html: string; text: string; subject?: string; remoteImages: boolean; clipped?: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(60);
  const [pictures, setPictures] = useState<Record<string, string> | null>(null);
  const [loading, setLoading] = useState(false);
  // Street addresses in the email open a small map first. Found in the
  // email's plain words, out here: the sandboxed page itself is never touched.
  const [place, setPlace] = useState<string | null>(null);
  const addresses = useMemo(() => findAddresses(text), [text]);
  const mapsReady = useMapsReady(addresses.length > 0);
  const places = mapsReady ? addresses : [];

  // The copy of the earlier emails under a reply is folded away: in a
  // conversation they're already on the page. "…" brings it back.
  const [quoted, setQuoted] = useState(false);
  const trimmed = useMemo(() => withoutQuoted(html, subject), [html, subject]);
  const trimmedText = useMemo(() => (html ? null : withoutQuotedText(text, subject)), [html, text, subject]);
  const shownText = trimmedText !== null && !quoted ? trimmedText : text;

  const dark = useIsDark();
  const plain = useMemo(() => !OWN_LOOK.test(html), [html]);
  const page = useMemo(() => {
    let body = trimmed !== null && !quoted ? trimmed : html;
    if (pictures) {
      body = body.replace(/data-remote-src=(["'])(.*?)\1/gi, (whole, _q: string, url: string) => {
        const data = pictures[url.replaceAll("&amp;", "&")];
        return data ? `src="${data}"` : whole;
      });
    }
    const rules = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${rules}"><base target="_blank"><style>${FRAME_STYLE}${plain ? themed(dark) : ""}</style></head><body>${body}</body></html>`;
  }, [html, trimmed, quoted, pictures, plain, dark]);

  const measure = () => {
    const doc = frame.current?.contentDocument;
    if (doc?.documentElement) setHeight(Math.max(60, doc.documentElement.scrollHeight + 4));
  };

  useEffect(() => {
    const t = window.setTimeout(measure, 400);
    return () => window.clearTimeout(t);
  }, [page]);

  if (!html) {
    return (
      <div>
        {clipped && <p className="mb-2 text-sm text-[var(--text-muted)]">This email couldn't be shown safely with its formatting, so it's shown as plain text.</p>}
        <div className="whitespace-pre-wrap break-words text-base leading-relaxed text-[var(--text)]">
          {places.length === 0
            ? shownText
            : splitAddresses(shownText).map((part, i) =>
                part.address ? (
                  <button key={i} type="button" onClick={() => setPlace(part.text.replace(/\s+/g, " ").trim())} title="See it on a map" className="inline rounded text-left underline decoration-[var(--highlight)] decoration-dotted underline-offset-2 hover:decoration-solid">
                    {part.text}
                  </button>
                ) : (
                  part.text
                ),
              )}
        </div>
        {trimmedText !== null && <QuotedToggle shown={quoted} onToggle={() => setQuoted((v) => !v)} />}
        <PlacePreviewSheet address={place} onClose={() => setPlace(null)} />
      </div>
    );
  }

  const showImages = async () => {
    const urls = [...html.matchAll(/data-remote-src=(["'])(.*?)\1/gi)].map((m) => m[2].replaceAll("&amp;", "&")).slice(0, 50);
    setLoading(true);
    try {
      setPictures(await mailApi.images(urls));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      {remoteImages && !pictures && (
        <button type="button" onClick={() => void showImages()} disabled={loading} className="mb-3 min-h-10 rounded-xl bg-[var(--inset)] px-3.5 py-2 text-left text-sm text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-60">
          {loading ? "Loading pictures…" : "Pictures are hidden, so the sender can't tell you opened this. Show them"}
        </button>
      )}
      <div className={plain ? "" : "overflow-hidden rounded-xl bg-white p-3"}>
        {/* Scripts stay off, so same-origin only lets us read its height. */}
        <iframe ref={frame} title="Email" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" srcDoc={page} onLoad={measure} style={{ height, colorScheme: plain && dark ? "dark" : "light" }} className="block w-full border-0" />
      </div>
      {trimmed !== null && (
        <QuotedToggle
          shown={quoted}
          onToggle={() => {
            // The frame only ever grows to fit, so start small again.
            setHeight(60);
            setQuoted((v) => !v);
          }}
        />
      )}
      {places.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2" aria-label="Places in this email">
          {places.map((address) => (
            <button key={address} type="button" onClick={() => setPlace(address)} title="See it on a map" className="inline-flex max-w-full items-center gap-1.5 min-h-10 rounded-xl bg-[var(--inset)] px-3 text-sm text-[var(--text)] hover:bg-[var(--hover)]">
              <MapPin className="h-4 w-4 shrink-0" /><span className="truncate">{address}</span>
            </button>
          ))}
        </div>
      )}
      <PlacePreviewSheet address={place} onClose={() => setPlace(null)} />
    </div>
  );
}
