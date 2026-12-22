/**
 * This device's own key, by which the person's computer knows it again. The
 * person allows a device once, at the computer; after that only whoever holds
 * this key gets in, whatever became of the Promptly password. The private half
 * can't be read out, not by this page either: the browser only signs with it.
 */
const DB = "promptly-projects-device";
const STORE = "key";
const NAME = "device";
const KIND = { name: "ECDSA", namedCurve: "P-256" } as const;

export interface DeviceKey {
  /** The public half, as the computer keeps it. */
  key: string;
  sign(text: string): Promise<string>;
}

/** Browsers keep keys only for pages that came over https. */
export function canHoldKey(): boolean {
  return typeof crypto !== "undefined" && !!crypto.subtle && typeof indexedDB !== "undefined";
}

function base64(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Keeps `mine` unless there is a key already (another tab's), and answers the one that is kept. */
function settle<T extends CryptoKeyPair | null>(db: IDBDatabase, mine: T): Promise<CryptoKeyPair | T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mine ? "readwrite" : "readonly");
    const store = tx.objectStore(STORE);
    let kept: CryptoKeyPair | T = mine;
    const got = store.get(NAME);
    got.onsuccess = () => {
      if (got.result) kept = got.result as CryptoKeyPair;
      else if (mine) store.put(mine, NAME);
    };
    tx.oncomplete = () => resolve(kept);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function deviceKey(): Promise<DeviceKey> {
  const db = await open();
  let pair: CryptoKeyPair;
  try {
    pair =
      (await settle(db, null)) ??
      (await settle(db, (await crypto.subtle.generateKey(KIND, false, ["sign", "verify"])) as CryptoKeyPair));
  } finally {
    db.close();
  }
  return {
    key: base64(await crypto.subtle.exportKey("raw", pair.publicKey)),
    sign: async (text) =>
      base64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(text))),
  };
}

/**
 * The six digits to compare with the computer's, worked out here and not taken from the server:
 * they are the same only when the key the computer was shown is this device's own. The other
 * half is `code` in `app/crates/feed/src/away.rs`.
 */
export async function codeOf(key: string, challenge: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${key}${challenge}`));
  const digits = String(new DataView(d).getUint32(0) % 1_000_000).padStart(6, "0");
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

/** What this device is called in the question at the computer: "Chrome on Android". */
export function deviceName(ua: string = navigator.userAgent, touch: number = navigator.maxTouchPoints): string {
  const browser = /Edg\w*\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /SamsungBrowser/.test(ua)
        ? "Samsung Internet"
        : /Firefox\/|FxiOS/.test(ua)
          ? "Firefox"
          : /Chrome\/|CriOS/.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua)
              ? "Safari"
              : "A browser";
  // An iPad says it is a Mac.
  const on = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua) || (/Macintosh/.test(ua) && touch > 1)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Windows/.test(ua)
          ? "Windows"
          : /Macintosh/.test(ua)
            ? "Mac"
            : /CrOS/.test(ua)
              ? "a Chromebook"
              : /Linux/.test(ua)
                ? "Linux"
                : "";
  return on ? `${browser} on ${on}` : browser;
}
