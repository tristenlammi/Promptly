/**
 * This device's own key, by which the person's computers know it again. The
 * person allows a device once, at a computer or on a device that is in already; after that only whoever holds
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

const sha = (text: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const bytesOf = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function sixDigits(text: string): Promise<string> {
  const digits = String(new DataView(await sha(text)).getUint32(0) % 1_000_000).padStart(6, "0");
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

/** The digits as the app had them before it knew `codeFor`; only for a computer that is behind. */
export const codeOf = (key: string, challenge: string): Promise<string> => sixDigits(`${key}${challenge}`);

/**
 * The six digits to compare with the computer's, worked out here and not taken from the server:
 * they are the same only when each side was shown the other's own key. The first of each pair is
 * this device's. The other half of all this is `app/crates/feed/src/trust.rs`.
 */
export const codeFor = (keys: [string, string], nonces: [string, string]): Promise<string> =>
  sixDigits(`promptly-projects:code:v2:${keys[0]}:${keys[1]}:${nonces[0]}:${nonces[1]}`);

/** What this device says of its key and number before it hears the computer's. */
export const commitment = async (key: string, nonce: string): Promise<string> => hex(new Uint8Array(await sha(`promptly-projects:commit:v2:${key}:${nonce}`)));

/** A number nobody can guess. */
export const newNonce = (): string => hex(crypto.getRandomValues(new Uint8Array(32)));

/** Did the holder of `key` sign `text`? */
export async function signedBy(key: string, text: string, sig: string): Promise<boolean> {
  try {
    const theirs = await crypto.subtle.importKey("raw", bytesOf(key), KIND, false, ["verify"]);
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, theirs, bytesOf(sig), new TextEncoder().encode(text));
  } catch {
    return false;
  }
}

/** One device's word that another one is the person's own. */
export interface Vouch {
  by: string;
  at: number;
  sig: string;
}

/** This device's word for `device`, which the person compared the number of just now. */
export async function vouchFor(mine: DeviceKey, device: string): Promise<Vouch> {
  const at = Math.floor(Date.now() / 1000);
  const by = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytesOf(mine.key))).slice(0, 12));
  return { by, at, sig: await mine.sign(`promptly-projects:vouch:v1:${device}:${at}`) };
}

const VOUCH_FOR_S = 90 * 24 * 60 * 60;
const MOST_VOUCHES = 12;

/** The newest word of each, and not too many. */
export function gather(kept: Vouch[], more: unknown): Vouch[] {
  const all = new Map<string, Vouch>();
  for (const v of [...kept, ...(Array.isArray(more) ? (more as Vouch[]) : [])]) {
    if (typeof v?.by !== "string" || typeof v.sig !== "string" || typeof v.at !== "number") continue;
    if ((all.get(v.by)?.at ?? 0) < v.at) all.set(v.by, { by: v.by, at: v.at, sig: v.sig });
  }
  const now = Date.now() / 1000;
  return [...all.values()].filter((v) => now - v.at < VOUCH_FOR_S).sort((a, b) => b.at - a.at).slice(0, MOST_VOUCHES);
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
