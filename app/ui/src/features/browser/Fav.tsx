import { Globe } from "lucide-react";
import { hostOf, useWebStore } from "./store";

const TILES = ["#b9583a", "#96690f", "#5b7a3d", "#36797a", "#5a6ca3", "#90587f"];

/** A site's icon. Until it is known, the site's first letter on a colour that is always the same for it. */
export function Fav({ url, size = 16 }: { url: string | undefined; size?: number }) {
  const host = hostOf(url);
  const icon = useWebStore((s) => s.icons[host]);
  if (icon) return <img src={icon} alt="" width={size} height={size} draggable={false} className="fav-img" />;
  if (!host) return <Globe className="i" aria-hidden />;
  const name = host.replace(/^www\./, "");
  const tile = TILES[[...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % TILES.length];
  return (
    <span aria-hidden className="fav" style={{ background: tile, width: size, height: size, lineHeight: `${size}px`, fontSize: size * 0.62, borderRadius: Math.max(4, size * 0.28) }}>
      {name[0]?.toUpperCase()}
    </span>
  );
}
