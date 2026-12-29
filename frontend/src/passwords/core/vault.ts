// The vault client, shared by web, extension and desktop. No React, no DOM. Keys
// live in this object's memory only; lock() drops them. See CRYPTO_SPEC.md.
import { ApiError, type JoinStatus, OfflineError, type SessionOut, type VaultApi, type VaultOut } from "./api";
import { b64u, fromB64u, hex, randomBytes, randomUuid, utf8, fromUtf8 } from "./bytes";
import { aad, open, openSealed, pad, seal, sealTo, unpad } from "./format";
import { carryAttachments } from "./attachments";
import { backinWords, finishInput, makeKit, openAnswer, openShare, sealAnswer, waitOf } from "./backin";
import { deriveSyncKey, type SyncKey } from "./browsersync";
import { deriveTabsKey } from "./tablink";
import {
  decryptItem,
  deriveJoin,
  deriveRoot,
  deriveRootRaw,
  encodeKeyset,
  encryptItem,
  grantVaultKey,
  type Keyset,
  newKeyset,
  newSecretKey,
  openField,
  openJoin,
  openVaultKey,
  publicKeysOf,
  sealField,
  sealJoin,
  unwrapKeyset,
  wrapKeyset,
} from "./keys";
import { clearPinTries, lockedOutByPin, PIN_LOCKED_TEXT } from "./passkeypin";
import { isSystem, type Item, type ItemBody, mergeBodies, newBody, searchText, touch, type TrustBook, type TrustEntry } from "./model";
import { joinIsOff, mergeCounters, mergeDirect, named, nameContact, removeContact, sameSet, signHome, type TrustState, verifyHome, withListed } from "./ownership";
import { aesKey, checkKdf, ed25519Sign, hkdf, KDF_FLOOR, type KdfParams, x25519Public } from "./primitives";
import { deviceSafetyWords, identityWords } from "./safety";
import type { CachedAccount, CachedItem, CachedVault, LocalStore } from "./store";

export type VaultInfo = CachedVault & { displayName: string };
export type SyncResult = { pulled: number; pushed: number; conflicts: number; offline: boolean; rollback: string[] };

type Unlocked = {
  keyset: Keyset;
  authKey: Uint8Array;
  userId: string;
  accountId: string;
  /** Raw vault keys stay out of JS where they can: CryptoKeys are non-extractable. */
  vaultKeys: Map<string, CryptoKey>;
  items: Map<string, Item>;
  search: Map<string, string>;
};

const SECRET_META = "secret_key";
const DEVICE_KEY_META = "device_key";
/** The vaults this device knows are this person's own. See `refreshOwnPins`. */
const OWN_META = "own_vaults";
const BACKIN_MINE = "backin_mine";
const BACKIN_SEEN = "backin_seen";
/** The title of the note inside a vault made for sharing single logins. */
export const DIRECT_PREFS = "direct";

/** The shortest vault password anyone can choose. How good it has to be is `strongEnough`. */
export const MIN_PASSWORD = 10;

/** Made once: thousands of names are put in order with every key pressed. */
const inOrder = new Intl.Collator();
const byTitle = (a: Item, b: Item): number => inOrder.compare(a.body.title, b.body.title);

export class WeakPasswordError extends Error {}

export class WrongPasswordError extends Error {
  constructor() {
    super("That vault password or Secret Key isn't right");
  }
}

/** The password alone didn't let this device in. `left`: tries before it locks. */
export class JoinRefusedError extends Error {
  constructor(
    message: string,
    public locked = false,
    public left?: number,
  ) {
    super(message);
  }
}

export class VaultClient {
  private state: Unlocked | null = null;
  onChange?: () => void;
  private quiet = 0;
  private changedQuietly = false;

  /** Goes up whenever an item here changes, so an index of them knows when it's out of date. */
  itemChanges = 0;

  private changed(): void {
    if (this.quiet > 0) this.changedQuietly = true;
    else this.onChange?.();
  }

  /** Many saves as one change. Each change redraws the vault and tells this browser's other
   *  windows and the extension to read it again, so an import of thousands of items, telling
   *  them once an item, took longer the more it had saved. */
  async quietly<T>(work: () => Promise<T>): Promise<T> {
    this.quiet++;
    try {
      return await work();
    } finally {
      this.quiet--;
      if (this.quiet === 0 && this.changedQuietly) {
        this.changedQuietly = false;
        this.onChange?.();
      }
    }
  }
  serverTimeOffsetMs = 0;
  minKdf: KdfParams | null = null;
  /** Vaults that can't open because whoever gave us the key now has a different one. */
  keyChanges = new Map<string, KeyChangedError>();
  private roles = new Map<string, string>();
  lastSyncAt: number | null = null;
  rollbackWarnings: string[] = [];

  constructor(
    public api: VaultApi,
    public store: LocalStore,
    public platform = "web",
  ) {}

  get unlocked(): boolean {
    return this.state !== null;
  }

  get userId(): string | null {
    return this.state?.userId ?? null;
  }

  private need(): Unlocked {
    if (!this.state) throw new Error("The vault is locked");
    return this.state;
  }

  // ---- Secret Key on this device ------------------------------------------

  /** Wrapped under a non-extractable key that only this browser profile holds,
   *  so a copied IndexedDB file alone doesn't give the Secret Key. Script running
   *  on this origin could still use the key: see SECURITY.md. */
  async saveSecretKey(raw: Uint8Array): Promise<void> {
    const key = await this.deviceKey();
    const iv = randomBytes(12);
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as Uint8Array<ArrayBuffer> }, key, raw as Uint8Array<ArrayBuffer>);
    await this.store.setMeta(SECRET_META, { iv: b64u(iv), ct: b64u(new Uint8Array(ct)) });
  }

  private async deviceKey(): Promise<CryptoKey> {
    let key = await this.store.getMeta<CryptoKey>(DEVICE_KEY_META);
    if (!key) {
      key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      await this.store.setMeta(DEVICE_KEY_META, key);
    }
    return key;
  }

  async loadSecretKey(): Promise<Uint8Array | null> {
    const stored = await this.store.getMeta<{ iv: string; ct: string }>(SECRET_META);
    const key = await this.store.getMeta<CryptoKey>(DEVICE_KEY_META);
    if (!stored || !key) return null;
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64u(stored.iv) as Uint8Array<ArrayBuffer> }, key, fromB64u(stored.ct) as Uint8Array<ArrayBuffer>);
    return new Uint8Array(plain);
  }

  async hasDeviceKit(): Promise<boolean> {
    return (await this.store.getMeta(SECRET_META)) !== undefined;
  }

  // ---- Setup and unlock ----------------------------------------------------

  /** Create the account. Returns the Secret Key's raw bytes for the recovery kit. */
  async setup(password: string, wanted: KdfParams = KDF_FLOOR): Promise<{ secretKey: Uint8Array }> {
    await this.mustBeGood(password);
    await this.refreshServerFacts();
    const kdf = this.strongerKdf(wanted);
    const secretKey = newSecretKey();
    const salt = randomBytes(16);
    const accountId = randomUuid();
    const vaultId = randomUuid();
    const { unlockKey, authKey } = await deriveRoot(password, secretKey, salt, kdf);
    const keyset = newKeyset();
    const pub = publicKeysOf(keyset);
    const vaultKeyRaw = randomBytes(32);
    const vaultKey = await aesKey(vaultKeyRaw);
    // The grant is bound to the user id, which prelogin tells us.
    const userId = (await this.api.prelogin()).user_id;
    const me = { userId, keyset };
    const grant = await grantVaultKey(me, vaultId, { userId, x25519: pub.x25519 }, 1, vaultKeyRaw);
    const session = await this.api.createAccount({
      account_id: accountId,
      kdf,
      salt: b64u(salt),
      auth_key: b64u(authKey),
      wrapped_keyset: b64u(await wrapKeyset(unlockKey, accountId, keyset)),
      x25519_pub: b64u(pub.x25519),
      ed25519_pub: b64u(pub.ed25519),
      personal_vault_id: vaultId,
      personal_vault_name: await sealField(vaultKey, vaultId, "name", "Personal"),
      personal_vault_grant: { wrapped_key: b64u(grant.wrapped), signature: b64u(grant.signature) },
    });
    this.api.session = session.token;
    await this.saveSecretKey(secretKey);
    await this.cacheAccount(session, { setup: true });
    this.state = { keyset, authKey, userId, accountId, vaultKeys: new Map(), items: new Map(), search: new Map() };
    await this.store.setMeta("personal_vault", vaultId);
    // Made here, so known for certain. The first sync signs it as theirs for their other devices.
    await this.store.setMeta(OWN_META, [vaultId]);
    await this.sync();
    return { secretKey };
  }

  /** A different account here means someone else signed in, or a server trying to wipe this
   *  device's trust and unsynced edits. It only counts if the new keyset really opens. */
  private async cacheAccount(s: SessionOut, opts: { unlockKey?: CryptoKey; setup?: boolean } = {}): Promise<void> {
    const prev = await this.store.getAccount();
    if (prev && !opts.setup) {
      if (prev.accountId !== s.account_id && !opts.unlockKey) throw new Error("The server says this is a different account. Lock and unlock again to check.");
      if (s.kdf.m < prev.kdf.m || s.kdf.t < prev.kdf.t) throw new Error("The server sent weaker key settings than this device has seen, so they weren't accepted.");
      if (opts.unlockKey) {
        try {
          await unwrapKeyset(opts.unlockKey, s.account_id, fromB64u(s.wrapped_keyset));
        } catch {
          throw new WrongPasswordError();
        }
      } else if (s.wrapped_keyset !== prev.wrappedKeyset) {
        // Re-proving a session has no password to check a new keyset with. Keep what's here.
        s = { ...s, wrapped_keyset: prev.wrappedKeyset, salt: prev.salt, kdf: prev.kdf };
      }
    }
    const account: CachedAccount = {
      accountId: s.account_id,
      userId: s.user_id,
      kdf: s.kdf,
      salt: s.salt,
      wrappedKeyset: s.wrapped_keyset,
      x25519Pub: s.x25519_pub,
      ed25519Pub: s.ed25519_pub,
      kitConfirmed: s.kit_confirmed,
      kitCheckedAt: s.kit_checked_at,
    };
    // A different account signed in on this device: don't mix their data.
    if (prev && prev.accountId !== account.accountId) {
      await this.store.clear();
    }
    await this.store.putAccount(account);
  }

  /** Unlock with the vault password. Online, this also proves ``auth_key`` for a
   *  session; offline, the local copy opens with no server at all. */
  async unlock(password: string, secretKeyOverride?: Uint8Array, opts: { keepSecret?: boolean } = {}): Promise<{ offline: boolean; secret?: Uint8Array }> {
    if (secretKeyOverride) return this.unlockWith(password, secretKeyOverride, opts);
    try {
      return await this.unlockWith(password, undefined, opts);
    } catch (e) {
      if (!(e instanceof WrongPasswordError) || !(await this.keysMoved())) throw e;
      // The vault got a new Secret Key on another device, so this one's no longer opens it with
      // any password. Then it comes in as a new device does (D191).
      return this.joinWithPassword(password, opts);
    }
  }

  /** Whether the vault has been wrapped afresh since this device last opened it, and it could
   *  still come in with the password alone. */
  private async keysMoved(): Promise<boolean> {
    const cached = await this.store.getAccount();
    const pre = await this.api.prelogin().catch(() => null);
    return !!cached && !!pre?.join && !pre.join.locked && !!pre.salt && pre.salt !== cached.salt;
  }

  private async unlockWith(password: string, secretKeyOverride: Uint8Array | undefined, opts: { keepSecret?: boolean }): Promise<{ offline: boolean; secret?: Uint8Array }> {
    const secretKey = secretKeyOverride ?? (await this.loadSecretKey());
    if (!secretKey) throw new Error("This device doesn't have your Secret Key yet");
    let cached = await this.store.getAccount();
    let kdf = cached?.kdf;
    let salt = cached?.salt;
    let offline = false;
    let preWrapped: string | null = null;
    let preAccount: string | null = null;
    try {
      const pre = await this.api.prelogin();
      this.serverTimeOffsetMs = new Date(pre.server_time).getTime() - Date.now();
      this.minKdf = pre.min_kdf;
      if (pre.exists && pre.kdf && pre.salt) {
        // Settings can only ever go up. A server asking for weaker ones wants easier guessing.
        if (cached && (pre.kdf.m < cached.kdf.m || pre.kdf.t < cached.kdf.t)) throw new Error("The server is asking for weaker key settings than this device has seen, so this device won't unlock with them.");
        kdf = pre.kdf;
        salt = pre.salt;
        preWrapped = pre.wrapped_keyset ?? null;
        preAccount = pre.account_id ?? null;
      }
      if (!pre.exists) throw new Error("There's no vault on this account yet");
      // Leaving this out would switch off the check below.
      if (!preWrapped || !preAccount) throw new Error("The server didn't send what's needed to check your keys, so nothing was sent to it.");
    } catch (e) {
      if (!(e instanceof OfflineError) && !(e instanceof ApiError && e.status >= 500)) throw e;
      offline = true;
    }
    if (!kdf || !salt) throw new Error("This device has no offline copy, and the server can't be reached");
    const raw = await deriveRootRaw(password, secretKey, fromB64u(salt), kdf);
    const unlockKey = await aesKey(raw.unlock);
    const authKey = raw.auth;

    // Open the keyset here before anything derived from the password goes anywhere. If a
    // server handed this device a Secret Key of its own choosing, what it would get back is
    // something it could guess the vault password from, so nothing goes unless this works.
    if (!offline) {
      try {
        await unwrapKeyset(unlockKey, preAccount!, fromB64u(preWrapped!));
      } catch {
        throw new WrongPasswordError();
      }
    }

    if (!offline) {
      try {
        const session = await this.api.createSession(b64u(authKey));
        this.api.session = session.token;
        await this.cacheAccount(session, { unlockKey });
        cached = await this.store.getAccount();
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) throw new WrongPasswordError();
        if (e instanceof OfflineError) offline = true;
        else throw e;
      }
    }
    if (!cached) throw new Error("This device has no offline copy, and the server can't be reached");

    let keyset: Keyset;
    try {
      keyset = await unwrapKeyset(unlockKey, cached.accountId, fromB64u(cached.wrappedKeyset));
    } catch {
      throw new WrongPasswordError();
    }
    if (secretKeyOverride) await this.saveSecretKey(secretKey);
    this.state = {
      keyset,
      authKey,
      userId: cached.userId,
      accountId: cached.accountId,
      vaultKeys: new Map(),
      items: new Map(),
      search: new Map(),
    };
    await this.loadLocal();
    // The vault password is what five wrong passkey PINs ask for. It starts the count again.
    await clearPinTries(this.store);
    if (!offline) await this.sync();
    if (opts.keepSecret) {
      const secret = new Uint8Array(64);
      secret.set(raw.unlock, 0);
      secret.set(raw.auth, 32);
      return { offline, secret };
    }
    return { offline };
  }

  // ---- A new device with only the vault password ----------------------------

  /** Is this password hard enough to guess that a copy of the Secret Key may lie on the server?
   *  Given by whoever has the dictionaries (`strength.ts`); without it no copy is ever made. */
  strongEnough?: (password: string) => Promise<boolean>;

  /** Every new vault password goes through here, whichever screen it came from (D188). Someone
   *  who chose a weaker one before keeps it; the check-up tells them. */
  private async mustBeGood(password: string): Promise<void> {
    if ([...password].length < MIN_PASSWORD) throw new WeakPasswordError(`Use at least ${MIN_PASSWORD} characters.`);
    if (!(await this.strongEnough?.(password))) throw new WeakPasswordError("That's too easy to guess. Three or four unrelated words work well.");
  }

  /** Whether this device can come in with the password alone, and whether that's locked. */
  async joinOffer(): Promise<{ offered: boolean; locked: boolean }> {
    const pre = await this.api.prelogin();
    return { offered: !!pre.join, locked: !!pre.join?.locked };
  }

  /** This device has no Secret Key: the server hands over its locked copy for the right
   *  password, and it opens here. From there it's an unlock like any other, which checks the key
   *  against the keyset before anything made with it is sent. */
  async joinWithPassword(password: string, opts: { keepSecret?: boolean } = {}): Promise<{ offline: boolean; secret?: Uint8Array }> {
    const pre = await this.api.prelogin();
    if (!pre.join || !pre.account_id) throw new JoinRefusedError("This vault needs another device or the recovery kit.");
    // A server asking for less than this would want something easier to guess from.
    checkKdf(pre.join.kdf);
    const { check, lock } = await deriveJoin(password, fromB64u(pre.join.salt), pre.join.kdf);
    let box: string;
    try {
      box = (await this.api.joinOpen(b64u(check))).box;
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.status === 423) throw new JoinRefusedError("Too many wrong passwords, so adding devices is locked.", true, 0);
      const said = e.detail as { code?: string; left?: number } | string | null;
      if (e.status === 401 && said && typeof said === "object" && said.code === "wrong_password") throw new JoinRefusedError("That vault password isn't right.", false, said.left);
      throw e;
    }
    let secretKey: Uint8Array;
    try {
      secretKey = await openJoin(lock, pre.account_id, fromB64u(box));
    } catch {
      throw new JoinRefusedError("What the server sent didn't open. Use another device or your recovery kit.");
    }
    return this.unlock(password, secretKey, opts);
  }

  /** Changes when the person turned it on or off, here or on another device. */
  get joinSwitch(): number {
    return this.ownership.joinOff ?? 0;
  }

  /** What Settings shows. */
  async joinState(): Promise<JoinStatus & { on: boolean }> {
    return { ...(await this.api.joinStatus()), on: !joinIsOff(this.ownership.joinOff) };
  }

  private async joinCopy(password: string, secretKey: Uint8Array, kdf: KdfParams): Promise<Record<string, unknown>> {
    const salt = randomBytes(16);
    const { check, lock } = await deriveJoin(password, salt, kdf);
    return { kdf, salt: b64u(salt), auth: b64u(check), box: b64u(await sealJoin(lock, this.need().accountId, secretKey)) };
  }

  /** After the password was typed: gives the server its locked copy, if it has none, the person
   *  hasn't turned this off, and the password is good enough. True when one was made. */
  async keepJoin(password: string): Promise<boolean> {
    if (!this.api.session) return false;
    const st = await this.api.joinStatus();
    if (joinIsOff(this.ownership.joinOff)) {
      // Another device made one before it heard of the switch.
      if (st.saved) await this.api.joinDelete();
      return false;
    }
    if (st.saved || !st.available) return false;
    if (!(await this.strongEnough?.(password)) || !(await this.checkPassword(password))) return false;
    const secretKey = await this.loadSecretKey();
    const account = await this.store.getAccount();
    if (!secretKey || !account) return false;
    await this.api.joinPut(await this.joinCopy(password, secretKey, this.strongerKdf(account.kdf)));
    secretKey.fill(0);
    return true;
  }

  /** Turns it on or off, for good and on all of this person's devices. */
  async setJoin(on: boolean, password = ""): Promise<void> {
    const n = this.ownership.joinOff ?? 0;
    if (on) {
      if (!(await this.checkPassword(password))) throw new WrongPasswordError();
      if (!(await this.strongEnough?.(password))) throw new Error("Your vault password is too easy to guess for this. Choose a stronger one first.");
      if (joinIsOff(n)) {
        this.ownership.joinOff = n + 1;
        await this.saveTrustBook();
      }
      await this.sendJoinSwitch();
      await this.keepJoin(password);
      return;
    }
    await this.api.joinDelete();
    if (!joinIsOff(n)) {
      this.ownership.joinOff = n + 1;
      await this.saveTrustBook();
    }
    await this.sendJoinSwitch();
  }

  /** Now, not at the next sync: a device that hasn't heard it's off would make a new copy. */
  private async sendJoinSwitch(): Promise<void> {
    if ((await this.sync()).offline) throw new OfflineError();
  }

  /** Pick up where an unlocked session left off, with no KDF and no network: for an
   *  extension's background being restarted, or another of its pages opening. */
  async restoreSession(secret: Uint8Array, sessionToken: string | null): Promise<void> {
    if (secret.length !== 64) throw new Error("bad unlock secret");
    const cached = await this.store.getAccount();
    if (!cached) throw new Error("This device has no offline copy");
    const unlockKey = await aesKey(secret.slice(0, 32));
    let keyset: Keyset;
    try {
      keyset = await unwrapKeyset(unlockKey, cached.accountId, fromB64u(cached.wrappedKeyset));
    } catch {
      throw new WrongPasswordError();
    }
    this.api.session = sessionToken;
    this.state = { keyset, authKey: secret.slice(32), userId: cached.userId, accountId: cached.accountId, vaultKeys: new Map(), items: new Map(), search: new Map() };
    await this.loadLocal();
    void this.refreshServerFacts();
  }

  /** The session ended while we still hold the keys: prove again without the password. */
  async reprove(): Promise<void> {
    const s = this.need();
    const session = await this.api.createSession(b64u(s.authKey));
    this.api.session = session.token;
    await this.cacheAccount(session);
  }

  /** For "reprompt" items: is this the vault password? Local, no server. */
  async checkPassword(password: string): Promise<boolean> {
    const s = this.need();
    const secretKey = await this.loadSecretKey();
    const account = await this.store.getAccount();
    if (!secretKey || !account) return false;
    try {
      const { unlockKey } = await deriveRoot(password, secretKey, fromB64u(account.salt), account.kdf);
      await unwrapKeyset(unlockKey, s.accountId, fromB64u(account.wrappedKeyset));
      return true;
    } catch {
      return false;
    }
  }

  /** The derived unlock and auth keys, for a platform that can hold them behind
   *  the OS (Windows Hello, Android biometrics). Never the vault password. */
  async exportUnlockSecret(password: string): Promise<Uint8Array> {
    const secretKey = await this.loadSecretKey();
    const account = await this.store.getAccount();
    if (!secretKey || !account) throw new Error("This device isn't set up");
    const { unlock, auth } = await deriveRootRaw(password, secretKey, fromB64u(account.salt), account.kdf);
    const { unlockKey } = await deriveRoot(password, secretKey, fromB64u(account.salt), account.kdf);
    await unwrapKeyset(unlockKey, account.accountId, fromB64u(account.wrappedKeyset));
    const out = new Uint8Array(64);
    out.set(unlock, 0);
    out.set(auth, 32);
    return out;
  }

  /** Unlock with what ``exportUnlockSecret`` gave, handed back by the OS. */
  async unlockWithSecret(secret: Uint8Array): Promise<{ offline: boolean }> {
    if (secret.length !== 64) throw new Error("bad unlock secret");
    // A PIN, Windows Hello or a passkey: none of them, after five wrong passkey PINs here.
    if (await lockedOutByPin(this.store)) throw new Error(PIN_LOCKED_TEXT);
    let cached = await this.store.getAccount();
    const unlockKey = await aesKey(secret.slice(0, 32));
    const authKey = secret.slice(32);
    let offline = false;
    try {
      const session = await this.api.createSession(b64u(authKey));
      this.api.session = session.token;
      await this.cacheAccount(session, { unlockKey });
      cached = await this.store.getAccount();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) throw new WrongPasswordError();
      if (e instanceof OfflineError || (e instanceof ApiError && e.status >= 500)) offline = true;
      else throw e;
    }
    if (!cached) throw new Error("This device has no offline copy");
    let keyset: Keyset;
    try {
      keyset = await unwrapKeyset(unlockKey, cached.accountId, fromB64u(cached.wrappedKeyset));
    } catch {
      throw new WrongPasswordError();
    }
    this.state = { keyset, authKey, userId: cached.userId, accountId: cached.accountId, vaultKeys: new Map(), items: new Map(), search: new Map() };
    await this.loadLocal();
    if (!offline) await this.sync();
    void this.refreshServerFacts();
    return { offline };
  }

  /** Forget every key. The offline copy stays, encrypted. */
  async lock(): Promise<void> {
    this.book = { people: {}, accepted: [], contacts: [], generations: {} };
    this.ownership = { contacts: {}, made: [], shared: [], joinOff: 0, direct: {} };
    this.ownVaultIds = new Set();
    this.homeMissing = false;
    this.sayAgain = false;
    if (this.state) {
      this.state.keyset.x25519.fill(0);
      this.state.keyset.ed25519.fill(0);
      this.state.authKey.fill(0);
    }
    this.state = null;
    const session = this.api.session;
    this.api.session = null;
    if (session) {
      try {
        this.api.session = session;
        await this.api.endSession();
      } catch {
        /* an expired or unreachable session is fine */
      } finally {
        this.api.session = null;
      }
    }
    this.changed();
  }

  // ---- Change the vault password ------------------------------------------

  /** Stretching settings at least as strong as they are now and as the server asks for. */
  private strongerKdf(current: KdfParams, wanted?: KdfParams): KdfParams {
    // (never below the floor, whatever's asked)
    const a = wanted ?? current;
    const min = this.minKdf;
    return { alg: "argon2id", m: Math.max(a.m, current.m, min?.m ?? 0), t: Math.max(a.t, current.t, min?.t ?? 0), p: a.p };
  }

  /** The server's clock and minimum settings, when unlocking didn't already fetch them. */
  private async refreshServerFacts(): Promise<void> {
    try {
      const pre = await this.api.prelogin();
      this.serverTimeOffsetMs = new Date(pre.server_time).getTime() - Date.now();
      this.minKdf = pre.min_kdf;
    } catch {
      /* offline: nothing to compare with */
    }
  }

  /** True if this device's copy is below what the server now asks for. */
  kdfBelowMinimum(account: { kdf: KdfParams }): boolean {
    const min = this.minKdf;
    return !!min && (account.kdf.m < min.m || account.kdf.t < min.t);
  }

  /** Told after the account's keys are wrapped afresh, for anything holding the old secret. */
  onRekey?: (password: string) => Promise<unknown>;

  async changePassword(current: string, next: string, kdf?: KdfParams): Promise<void> {
    if (next !== current) await this.mustBeGood(next);
    await this.rekeyWith(current, next, kdf, null);
  }

  /** For someone who forgot it, on a device that still opens with a fingerprint, Windows Hello or
   *  a passkey. `secret` is what that just gave, asked for again at this moment: being unlocked
   *  isn't enough (D200). */
  async changeForgotten(secret: Uint8Array, next: string): Promise<void> {
    if (secret.length !== 64) throw new Error("bad unlock secret");
    const s = this.need();
    const account = await this.store.getAccount();
    if (!account) throw new Error("This device isn't set up");
    await this.mustBeGood(next);
    try {
      await unwrapKeyset(await aesKey(secret.slice(0, 32)), s.accountId, fromB64u(account.wrappedKeyset));
    } catch {
      throw new WrongPasswordError();
    }
    await this.rekeyWith(secret.slice(32), next, undefined, null);
  }

  /** A new Secret Key, same vault password. Other devices have to join again, and the
   *  old kit stops working. Returns the new key for a new kit. */
  async rotateSecretKey(password: string): Promise<Uint8Array> {
    const fresh = newSecretKey();
    await this.rekeyWith(password, password, undefined, fresh);
    return fresh;
  }

  /** Raise the stretching settings without changing anything else. */
  async upgradeKdf(password: string, kdf?: KdfParams): Promise<void> {
    await this.rekeyWith(password, password, kdf, null);
  }

  private async rekeyWith(current: string | Uint8Array, next: string, kdf: KdfParams | undefined, newKey: Uint8Array | null): Promise<void> {
    const s = this.need();
    const secretKey = await this.loadSecretKey();
    const account = await this.store.getAccount();
    if (!secretKey || !account) throw new Error("This device isn't set up");
    const currentAuth = typeof current === "string" ? (await deriveRoot(current, secretKey, fromB64u(account.salt), account.kdf)).authKey : current;
    const salt = randomBytes(16);
    const params = this.strongerKdf(account.kdf, kdf);
    const { unlockKey, authKey } = await deriveRoot(next, newKey ?? secretKey, salt, params);
    const wrapped = await wrapKeyset(unlockKey, s.accountId, s.keyset);
    const copy = !joinIsOff(this.ownership.joinOff) && (await this.strongEnough?.(next)) ? { join: await this.joinCopy(next, newKey ?? secretKey, params) } : {};
    await this.api.rekey({
      ...copy,
      auth_key: b64u(currentAuth),
      new_kdf: params,
      new_salt: b64u(salt),
      new_auth_key: b64u(authKey),
      new_wrapped_keyset: b64u(wrapped),
    });
    await this.store.putAccount({ ...account, kdf: params, salt: b64u(salt), wrappedKeyset: b64u(wrapped) });
    if (newKey) await this.saveSecretKey(newKey);
    s.authKey = authKey;
    // A shortcut in that wraps the old secret would just say the password's wrong.
    await this.store.deleteMeta("passkey_unlock");
    await this.onRekey?.(next);
  }

  // ---- Local data ----------------------------------------------------------

  private async vaultKey(v: CachedVault): Promise<CryptoKey> {
    const s = this.need();
    const known = s.vaultKeys.get(v.id);
    if (known) return known;
    const grantorEd = await this.grantorKey(v.grantedBy);
    const raw = await openVaultKey(
      { userId: s.userId, keyset: s.keyset },
      v.id,
      v.memberGeneration,
      { wrapped: fromB64u(v.wrappedKey), signature: fromB64u(v.signature), grantedBy: v.grantedBy ?? "" },
      grantorEd,
    );
    const key = await aesKey(raw);
    raw.fill(0);
    s.vaultKeys.set(v.id, key);
    return key;
  }

  private async rawVaultKey(v: CachedVault): Promise<Uint8Array> {
    const s = this.need();
    return openVaultKey(
      { userId: s.userId, keyset: s.keyset },
      v.id,
      v.memberGeneration,
      { wrapped: fromB64u(v.wrappedKey), signature: fromB64u(v.signature), grantedBy: v.grantedBy ?? "" },
      await this.grantorKey(v.grantedBy),
    );
  }

  /** The key a grant must be signed with: ours, or one from the local trust store.
   *  A stranger is trusted on first use, and remembered. A *changed* key is refused
   *  until the person looks at it (see acceptChangedKey). */
  private async grantorKey(grantedBy: string | null): Promise<Uint8Array> {
    const s = this.need();
    if (!grantedBy || grantedBy === s.userId) return publicKeysOf(s.keyset).ed25519;
    const trust = (await this.store.getMeta<Record<string, TrustEntry>>("trust")) ?? {};
    const known = trust[grantedBy];
    if (known) {
      try {
        const live = await this.api.userKeys(grantedBy);
        if (live.ed25519_pub !== known.ed25519 || live.x25519_pub !== known.x25519) {
          throw new KeyChangedError(grantedBy, live.username);
        }
      } catch (e) {
        if (e instanceof KeyChangedError) throw e;
        // Offline, or that person has left: what we saved still verifies old grants.
      }
      return fromB64u(known.ed25519);
    }
    // Nobody we've chosen to trust. The server names who signed a grant, so it could name
    // anyone, with keys of its own. A vault from a stranger stays shut until the person looks.
    const live = await this.api.userKeys(grantedBy).catch(() => null);
    throw new KeyChangedError(grantedBy, live?.username ?? "");
  }

  // ---- What this person decided, kept where a server can't touch it ---------

  private book: TrustBook = { people: {}, accepted: [], contacts: [], generations: {} };

  /** Their own vault: one this device pinned as theirs, still signed by them. What the server
   *  calls a vault ("personal" or not) doesn't come into it: a shared vault they made has a grant
   *  signed by them too, and every member of it holds its key. */
  private isOwnVault(v: { id: string; grantedBy: string | null }): boolean {
    return this.ownVaultIds.has(v.id) && this.selfGranted(v);
  }

  private selfGranted(v: { grantedBy: string | null }): boolean {
    return !v.grantedBy || v.grantedBy === this.need().userId;
  }

  /** For other parts of the app that should only take things from this person's own vault. */
  isOwn(vaultId: string): boolean {
    return this.ownVaultIds.has(vaultId);
  }

  /** A vault opens if it's your own, or you made it, or you chose to accept it. What the server
   *  says about who accepted what doesn't come into it. */
  private mayOpen(v: { id: string; kind: string; grantedBy: string | null }): boolean {
    return this.isOwnVault(v) || this.selfGranted(v) || this.book.accepted.includes(v.id);
  }

  /** Your own vault's only. A member of a shared vault could plant one there, naming themselves
   *  a contact, so anywhere else doesn't count. Two devices can each make one while offline. */
  private trustItems(): Item[] {
    const s = this.need();
    const own = this.ownVaultIds;
    return [...s.items.values()].filter((i) => i.body.kind === "trust" && i.body.trustBook && own.has(i.vaultId));
  }

  private trustItem(): Item | undefined {
    return this.trustItems()[0];
  }

  /** Pinned on this device; never from what the server calls a vault. */
  private ownVaultIds = new Set<string>();
  /** One of them has no signed statement in it yet, so other devices can't tell it's theirs. */
  private homeMissing = false;
  /** What's kept in it says less than this device knows, so it has to be written again. */
  private sayAgain = false;
  /** Who's a trusted person, and which vaults were made alone: synced beside the trust book. */
  private ownership: Required<TrustState> = { contacts: {}, made: [], shared: [], joinOff: 0, direct: {} };

  /** Which vaults are theirs. Pinned at setup; carried over once from what this device already
   *  trusted before this check existed; or proven by a statement signed with their identity key
   *  inside the vault itself, which their other devices write. A server can relabel a shared
   *  vault they made as "personal", and any member can write a trust book into it, but neither
   *  can sign that statement. */
  private async refreshOwnPins(): Promise<void> {
    const s = this.need();
    const vaults = await this.store.getVaults();
    let pins = await this.store.getMeta<string[]>(OWN_META);
    if (!pins) {
      const first: string[] = [];
      const synced = (await this.store.getMeta("last_sync")) !== undefined;
      const before = await this.store.getMeta<string>("personal_vault");
      if (before) first.push(before);
      else if (synced) {
        // A device from before: what it already took to be theirs. A new device has no history.
        const was = vaults.filter((v) => v.kind === "personal" && this.selfGranted(v));
        if (was.length === 1) first.push(was[0].id);
      }
      if (synced) {
        // The vaults it already treated as made alone, once.
        const local = (await this.store.getMeta<TrustState>("trust_state")) ?? {};
        const made = vaults.filter((v) => !first.includes(v.id) && v.kind !== "personal" && this.selfGranted(v) && v.memberCount <= 1).map((v) => v.id);
        await this.store.setMeta("trust_state", { ...local, made: [...new Set([...(local.made ?? []), ...made])] });
      }
      await this.store.setMeta(OWN_META, first);
      pins = first;
    }
    const me = publicKeysOf(s.keyset).ed25519;
    const byId = new Map(vaults.map((v) => [v.id, v]));
    const signed = new Set<string>();
    for (const item of s.items.values()) {
      if (item.body.kind !== "trust" || signed.has(item.vaultId)) continue;
      const v = byId.get(item.vaultId);
      if (v && this.selfGranted(v) && verifyHome(item.body.homeSig, s.userId, v.id, me)) signed.add(v.id);
    }
    const known = pins;
    const found = [...signed].filter((id) => !known.includes(id));
    if (found.length) {
      pins = [...pins, ...found];
      await this.store.setMeta(OWN_META, pins);
    }
    this.ownVaultIds = new Set(pins);
    this.homeMissing = pins.some((id) => {
      const v = byId.get(id);
      return !!v && !v.hidden && this.selfGranted(v) && !signed.has(id);
    });
  }

  /** Bring in what other devices decided. Union, and never a key change without a prompt.
   *
   *  Syncs run on their own (a timer, a nudge from another device), so one can be part-way
   *  through here when the person accepts a vault or compares safety words. Everything is read
   *  first, and the book is then built and swapped in without a pause, with what's in memory
   *  counted too. Otherwise a merge that read before the choice and finished after it puts the
   *  old book back, and the vault they just accepted reads "(can't open)". */
  private async mergeTrustBook(): Promise<void> {
    await this.refreshOwnPins();
    const stored = (await this.store.getMeta<Record<string, TrustEntry>>("trust")) ?? {};
    const storedAccepted = (await this.store.getMeta<string[]>("trust_accepted")) ?? [];
    const contacts = (await this.store.getMeta<string[]>("trust_contacts")) ?? [];
    const storedGenerations = (await this.store.getMeta<Record<string, number>>("trust_generations")) ?? {};
    const storedState = await this.store.getMeta<TrustState>("trust_state");
    // No waiting from here to the swap.
    const now = this.book;
    const local = { ...stored, ...now.people };
    const accepted = [...storedAccepted, ...now.accepted];
    const generations = { ...storedGenerations };
    for (const [k, n] of Object.entries(now.generations)) generations[k] = Math.max(generations[k] ?? 0, n);
    const items = this.trustItems();
    const books = items.map((i) => i.body.trustBook!);
    const remote: TrustBook = {
      people: Object.assign({}, ...books.map((b) => b.people)),
      accepted: books.flatMap((b) => b.accepted ?? []),
      contacts: books.flatMap((b) => b.contacts ?? []),
      generations: {},
    };
    for (const b of books) for (const [k, n] of Object.entries(b.generations ?? {})) remote.generations[k] = Math.max(remote.generations[k] ?? 0, n);
    const people = { ...(remote?.people ?? {}), ...local };
    for (const [id, e] of Object.entries(remote?.people ?? {})) {
      // Both keys: words compared on one pair say nothing about another with the same signing key.
      if (people[id] && e.verified) people[id] = { ...people[id], verified: people[id].ed25519 === e.ed25519 && people[id].x25519 === e.x25519 ? true : people[id].verified };
    }
    // Contacts go by counter, so a removal on any device sticks. A plain list could only add.
    const states: (TrustState | undefined)[] = [...items.map((i) => i.body.trustState as TrustState | undefined), storedState, this.ownership];
    const counters = withListed(mergeCounters(...states.map((t) => t?.contacts)), [...remote.contacts, ...contacts]);
    const union = (pick: (t: TrustState) => unknown) => [...new Set(states.flatMap((t) => (t && Array.isArray(pick(t)) ? (pick(t) as unknown[]).filter((x): x is string => typeof x === "string") : [])))];
    // An older app that saved this item last knew nothing of the switch: say it again.
    this.sayAgain = !!this.ownership.joinOff && !items.some((i) => (i.body.trustState as TrustState | undefined)?.joinOff === this.ownership.joinOff);
    // Nor of who a login's vault is for.
    if (Object.keys(this.ownership.direct).some((id) => !items.some((i) => (i.body.trustState as TrustState | undefined)?.direct?.[id]))) this.sayAgain = true;
    this.ownership = { contacts: counters, made: union((t) => t.made), shared: union((t) => t.shared), joinOff: Math.max(0, ...states.map((t) => (Number.isSafeInteger(t?.joinOff) ? t!.joinOff! : 0))), direct: mergeDirect(...states.map((t) => t?.direct)) };
    this.book = {
      people,
      accepted: [...new Set([...(remote?.accepted ?? []), ...accepted])],
      contacts: named(counters),
      generations: { ...(remote?.generations ?? {}), ...generations },
    };
    for (const [k, n] of Object.entries(remote?.generations ?? {})) this.book.generations[k] = Math.max(this.book.generations[k] ?? 0, n);
    await this.store.setMeta("trust", people);
  }

  /** Saved locally now, and to their own vault so other devices know too. With no vault known
   *  for certain to be theirs yet, it stays on this device until there is one. */
  private async saveTrustBook(): Promise<void> {
    this.book.contacts = named(this.ownership.contacts);
    await this.store.setMeta("trust", this.book.people);
    await this.store.setMeta("trust_accepted", this.book.accepted);
    await this.store.setMeta("trust_contacts", this.book.contacts);
    await this.store.setMeta("trust_generations", this.book.generations);
    await this.store.setMeta("trust_state", this.ownership);
    if (!this.state) return;
    const s = this.state;
    const item = this.trustItem();
    const home = item?.vaultId ?? (await this.store.getVaults()).find((v) => this.isOwnVault(v) && !v.hidden)?.id;
    if (!home) return;
    const { people, accepted, contacts, generations } = this.book;
    const body: ItemBody = {
      ...(item?.body ?? newBody("trust", "trust-book")),
      trustBook: { people, accepted, contacts, generations },
      trustState: this.ownership,
      homeSig: signHome(s.keyset.ed25519, s.userId, home),
    };
    if (item) await this.update(item.id, body);
    else await this.saveNew(home, body);
  }

  async trustEntries(): Promise<Record<string, TrustEntry>> {
    return (await this.store.getMeta<Record<string, TrustEntry>>("trust")) ?? {};
  }

  async identityWordsFor(userId: string): Promise<string[]> {
    const trust = await this.trustEntries();
    const e = trust[userId];
    if (e) return identityWords(userId, fromB64u(e.x25519), fromB64u(e.ed25519));
    // Looking isn't trusting: nothing's remembered until the person acts on it.
    const live = await this.api.userKeys(userId);
    return identityWords(userId, fromB64u(live.x25519_pub), fromB64u(live.ed25519_pub));
  }

  /** Remember this person's keys, because the person just chose to deal with them. Warns if
   *  someone with that name is already known under other keys, since a server picks the
   *  ids as well as the names. */
  private async pin(userId: string): Promise<TrustEntry> {
    const live = await this.api.userKeys(userId);
    const trust = await this.trustEntries();
    const known = trust[userId];
    if (known) {
      if (known.ed25519 !== live.ed25519_pub || known.x25519 !== live.x25519_pub) throw new KeyChangedError(userId, live.username);
      return known;
    }
    const twin = Object.entries(trust).find(([id, e]) => id !== userId && e.username && e.username === live.username);
    if (twin) throw new KeyChangedError(userId, live.username);
    const entry: TrustEntry = { x25519: live.x25519_pub, ed25519: live.ed25519_pub, firstSeen: new Date().toISOString(), username: live.username };
    this.book.people[userId] = entry;
    await this.saveTrustBook();
    return entry;
  }

  /** Accept a vault someone shared. Only this opens it, whatever the server says. */
  async acceptVault(vaultId: string): Promise<void> {
    if (!(await this.store.getVaults()).some((x) => x.id === vaultId)) await this.sync();
    const v = await this.cachedVault(vaultId);
    if (v.grantedBy && v.grantedBy !== this.need().userId) await this.pin(v.grantedBy);
    if (!this.book.accepted.includes(vaultId)) this.book.accepted.push(vaultId);
    await this.saveTrustBook();
    await this.api.acceptVault(vaultId);
    await this.sync();
  }

  /** Who an invitation is from, without trusting them yet. */
  async inviterInfo(userId: string): Promise<{ username: string; words: string[]; twin: boolean; changed: boolean }> {
    const live = await this.api.userKeys(userId);
    const trust = await this.trustEntries();
    const known = trust[userId];
    const changed = !!known && (known.ed25519 !== live.ed25519_pub || known.x25519 !== live.x25519_pub);
    const twin = !known && Object.entries(trust).some(([id, e]) => id !== userId && e.username === live.username);
    return { username: live.username, words: await identityWords(userId, fromB64u(live.x25519_pub), fromB64u(live.ed25519_pub)), twin, changed };
  }

  async myIdentityWords(): Promise<string[]> {
    const s = this.need();
    const pub = publicKeysOf(s.keyset);
    return identityWords(s.userId, pub.x25519, pub.ed25519);
  }

  /** `shown` is the words the person compared. If the server's changed its answer since they
   *  were put on screen, "they match" isn't about these keys. */
  async markVerified(userId: string, shown?: string[]): Promise<void> {
    if (shown && (await this.identityWordsFor(userId)).join(" ") !== shown.join(" ")) throw new Error("Those safety words have changed since they were shown. Compare them again.");
    if (!this.book.people[userId]) await this.pin(userId);
    this.book.people[userId].verified = true;
    await this.saveTrustBook();
  }

  /** The person's looked into it: use these keys from now on. */
  async acceptChangedKey(userId: string): Promise<void> {
    const live = await this.api.userKeys(userId);
    this.book.people[userId] = { x25519: live.x25519_pub, ed25519: live.ed25519_pub, firstSeen: new Date().toISOString(), username: live.username };
    await this.saveTrustBook();
    this.need().vaultKeys.clear();
    await this.loadLocal();
  }

  private async decode(c: CachedItem, v: CachedVault): Promise<Item | null> {
    if (!c.blob || c.purged) return null;
    const key = await this.vaultKey(v);
    const body = await decryptItem<ItemBody>(key, v.id, c.id, fromB64u(c.blob));
    return { id: c.id, vaultId: c.vaultId, revision: c.revision, deleted: c.deleted, updatedAt: c.updatedAt, body };
  }

  /** Decrypt the whole offline copy into memory for search and listing. */
  private async loadLocal(): Promise<void> {
    const s = this.need();
    // Built aside and swapped in at the end: another part of the app may be reading the list
    // meanwhile, and it shouldn't see it empty.
    const fresh: Item[] = [];
    this.keyChanges.clear();
    this.roles.clear();
    const all = await this.store.getVaults();
    // Their own vault has their decisions in it, so it opens before anything else is judged.
    // Then the others they made, which open on their own signature and may prove one theirs.
    await this.mergeTrustBook();
    const rank = (v: CachedVault) => (this.isOwnVault(v) ? 0 : this.selfGranted(v) ? 1 : 2);
    const ownFirst = [...all].sort((a, b) => rank(a) - rank(b));
    let merged = false;
    for (const v of ownFirst) {
      if (!merged && rank(v) === 2) {
        merged = true;
        await this.mergeTrustBook();
      }
      this.roles.set(v.id, v.role);
      if (!this.mayOpen(v)) continue;
      try {
        await this.vaultKey(v);
      } catch (e) {
        // One person's changed key can't stop everything else opening. That vault stays
        // shut, and the Shared vaults screen asks what to do about it.
        if (e instanceof KeyChangedError) this.keyChanges.set(v.id, e);
        continue;
      }
      if (v.hidden) continue;
      for (const c of await this.store.getItems(v.id)) {
        try {
          const item = await this.decode(c, v);
          if (item) {
            fresh.push(item);
            // The trust book's needed before the shared vaults are judged.
            if (item.body.kind === "trust") this.index(item);
          }
        } catch {
          // A blob that fails to open is reported by health checks, not by a crash.
          this.undecryptable.add(c.id);
        }
      }
    }
    if (!merged) await this.mergeTrustBook();
    s.items.clear();
    s.search.clear();
    this.itemChanges++;
    for (const item of fresh) this.index(item);
  }

  /** Another client sharing this offline copy changed it (extension pages do). */
  async reload(): Promise<void> {
    if (this.state) await this.loadLocal();
  }

  undecryptable = new Set<string>();

  private index(item: Item): void {
    const s = this.need();
    this.itemChanges++;
    s.items.set(item.id, item);
    s.search.set(item.id, searchText(item.body));
  }

  private unindex(id: string): void {
    const s = this.need();
    this.itemChanges++;
    s.items.delete(id);
    s.search.delete(id);
  }

  // ---- Sync ----------------------------------------------------------------

  private cacheVault(v: VaultOut, prev: CachedVault | undefined): CachedVault {
    return {
      id: v.id,
      kind: v.kind,
      revision: prev?.revision ?? 0,
      highWater: prev?.highWater ?? 0,
      generation: v.generation,
      name: v.name,
      role: v.role,
      wrappedKey: v.wrapped_key,
      signature: v.signature,
      grantedBy: v.granted_by,
      memberGeneration: v.member_generation,
      accepted: v.accepted,
      memberCount: v.member_count,
      hidden: prev?.hidden,
      rotateNeeded: v.rotate_needed,
    };
  }

  private lastWrite: Promise<unknown> = Promise.resolve();

  /** One at a time for whatever reads an entry from the store and writes it back. A sync waits on the
   *  network in between, and an edit made meanwhile must not be written over by what it brings. */
  private alone<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lastWrite.then(fn);
    this.lastWrite = run.catch(() => undefined);
    return run;
  }

  /** The server has `sent`. If it was changed here since, that change is still to be sent. */
  private noteSent(sent: CachedItem, revision: number): Promise<void> {
    return this.alone(async () => {
      const now = await this.store.getItem(sent.id);
      const gone = !!sent.purgeRequested;
      if (now?.dirty && (now.blob !== sent.blob || now.deleted !== sent.deleted || !!now.purgeRequested !== gone)) {
        await this.store.putItems([{ ...now, revision, baseBlob: gone ? null : sent.blob }]);
      } else await this.store.putItems([{ ...sent, revision, dirty: false, baseBlob: null, purged: gone, blob: gone ? null : sent.blob, purgeRequested: false }]);
      const known = this.need().items.get(sent.id);
      if (known) known.revision = revision;
    });
  }

  /** Delta sync: push local edits first (a conflict is merged, nothing is lost),
   *  then pull what changed. Safe to call any time; offline it just says so.
   *  Never two at once: the second would send what the first is just sending, and the server would
   *  call that a conflict with ourselves. Whoever asks meanwhile gets one that starts after it. */
  sync(): Promise<SyncResult> {
    if (!this.syncing) {
      this.syncing = this.syncOnce().finally(() => {
        this.syncing = null;
      });
      return this.syncing;
    }
    this.syncNext ??= this.syncing
      .catch(() => undefined)
      .then(() => {
        this.syncNext = null;
        return this.sync();
      });
    return this.syncNext;
  }

  private syncing: Promise<SyncResult> | null = null;
  private syncNext: Promise<SyncResult> | null = null;

  private async syncOnce(): Promise<SyncResult> {
    const s = this.need();
    const out: SyncResult = { pulled: 0, pushed: 0, conflicts: 0, offline: false, rollback: [] };
    let generationsMoved = false;
    try {
      const remote = await this.api.vaults();
      const known = new Map((await this.store.getVaults()).map((v) => [v.id, v]));
      const seen = new Set<string>();
      // Their own vault first: it holds what they've decided about the others. Then the rest
      // they made, which may prove one theirs on a new device. What the server calls a vault
      // doesn't decide any of this: a "personal" vault not signed by them is somebody else's,
      // and one signed by them is only their own if this device knows it is (refreshOwnPins).
      const selfSigned = (rv: { granted_by: string | null }) => !rv.granted_by || rv.granted_by === s.userId;
      const ordered = [...remote].map((rv) => (rv.kind === "personal" && !selfSigned(rv) ? { ...rv, kind: "shared" as const } : rv));
      const rank = (rv: { id: string; granted_by: string | null }) => (this.ownVaultIds.has(rv.id) ? 0 : selfSigned(rv) ? 1 : 2);
      ordered.sort((a, b) => rank(a) - rank(b));
      let trustFresh = false;
      for (const rv0 of ordered) {
        if (!trustFresh && rank(rv0) === 2) {
          trustFresh = true;
          await this.mergeTrustBook();
        }
        let rv = rv0;
        seen.add(rv.id);
        const prev = known.get(rv.id);
        // Your own vault's key is signed by you. Being told otherwise isn't a reason to believe it.
        if (prev && this.isOwnVault(prev) && !selfSigned(rv)) {
          out.rollback.push(rv.id);
          this.rollbackWarnings.push(rv.id);
          continue;
        }
        // And it stays your own vault, whatever it's called.
        if (this.ownVaultIds.has(rv.id) && rv.kind !== "personal") {
          out.rollback.push(rv.id);
          this.rollbackWarnings.push(rv.id);
          rv = { ...rv, kind: "personal" as const };
        }
        // Another vault of theirs turning "personal" is a server trying to pass a shared vault,
        // whose key its members hold, off as their own. Kept as what it is, and warned about.
        if (rv.kind === "personal" && this.ownVaultIds.size && !this.ownVaultIds.has(rv.id)) {
          out.rollback.push(rv.id);
          this.rollbackWarnings.push(rv.id);
          rv = { ...rv, kind: "shared" as const };
        }
        const next = this.cacheVault(rv, prev);
        const highest = Math.max(prev?.memberGeneration ?? 0, this.book.generations[rv.id] ?? 0);
        // An older key brought back, or an older state: an old grant still has a good signature,
        // so this is the only thing that can catch it. Stay on what we have.
        if ((prev && rv.revision < prev.highWater) || rv.member_generation < highest) {
          out.rollback.push(rv.id);
          this.rollbackWarnings.push(rv.id);
          if (prev && rv.member_generation >= highest) await this.store.putVault({ ...next, revision: prev.revision, highWater: prev.highWater });
          continue;
        }
        if (prev && prev.memberGeneration !== rv.member_generation && this.mayOpen({ id: next.id, kind: next.kind, grantedBy: next.grantedBy })) {
          // A new key has to prove itself before it replaces the one that works, or a forged
          // generation 999 would lock this vault for good.
          try {
            (await this.rawVaultKey(next)).fill(0);
          } catch (e) {
            if (e instanceof KeyChangedError) this.keyChanges.set(next.id, e);
            else {
              out.rollback.push(rv.id);
              this.rollbackWarnings.push(rv.id);
            }
            continue;
          }
        }
        if (prev && prev.memberGeneration !== rv.member_generation) {
          await this.rekeyDirty(prev, next);
          s.vaultKeys.delete(rv.id);
          // Everything was re-encrypted: start this vault over.
          next.revision = 0;
        }
        // Worth remembering once a key has actually changed: an old one can't be replayed before that.
        if (rv.member_generation > 1 && rv.member_generation > (this.book.generations[rv.id] ?? 0) && this.mayOpen({ id: rv.id, kind: rv.kind, grantedBy: rv.granted_by })) {
          this.book.generations[rv.id] = rv.member_generation;
          generationsMoved = true;
        }
        await this.store.putVault(next);
        this.roles.set(next.id, next.role);
        if (next.hidden) continue;
        // Only what they've chosen to open. An invitation just sits here until then.
        if (this.mayOpen({ id: next.id, kind: next.kind, grantedBy: next.grantedBy })) {
          await this.pushVault(next, out);
          await this.pullVault(next, out);
        }
      }
      // Only your own vault: what other devices decided still has to be read before saving over it.
      if (!trustFresh) await this.mergeTrustBook();
      else await this.refreshOwnPins();
      // Sign their own vault as theirs, once, so their other devices can tell it from the rest.
      const unsigned = this.homeMissing || this.sayAgain;
      if (generationsMoved || unsigned) await this.saveTrustBook();
      if (unsigned) {
        const own = (await this.store.getVaults()).find((v) => this.isOwnVault(v) && !v.hidden);
        if (own) await this.pushVault(own, out);
      }
      for (const v of known.values()) {
        if (!seen.has(v.id) && this.isOwnVault(v)) {
          out.rollback.push(v.id);
          this.rollbackWarnings.push(v.id);
          continue;
        }
        if (!seen.has(v.id)) {
          // Removed from this vault: drop the local copy and keys.
          for (const c of await this.store.getItems(v.id)) this.unindex(c.id);
          await this.store.deleteVault(v.id);
          s.vaultKeys.delete(v.id);
        }
      }
      await this.refreshTrusted().catch(() => undefined);
      this.lastSyncAt = Date.now();
      await this.store.setMeta("last_sync", this.lastSyncAt);
      this.lastSyncAt = Date.now();
    } catch (e) {
      if (e instanceof OfflineError || (e instanceof ApiError && e.status >= 500)) out.offline = true;
      else throw e;
    }
    this.changed();
    return out;
  }

  /** A new vault key arrived while this device had unsynced edits: move them under it, so
   *  they don't go up under the key of someone who's been removed. */
  private async rekeyDirty(prev: CachedVault, next: CachedVault): Promise<void> {
    const dirty = (await this.store.getItems(prev.id)).filter((i) => i.dirty && i.blob);
    if (!dirty.length) return;
    let oldKey: CryptoKey;
    try {
      oldKey = await this.vaultKey(prev);
    } catch {
      return;
    }
    this.need().vaultKeys.delete(prev.id);
    const newKey = await this.vaultKey(next);
    const writes: CachedItem[] = [];
    for (const c of dirty) {
      try {
        const body = await decryptItem<ItemBody>(oldKey, prev.id, c.id, fromB64u(c.blob!));
        writes.push({ ...c, blob: b64u(await encryptItem(newKey, prev.id, c.id, body)), baseBlob: null });
      } catch {
        this.undecryptable.add(c.id);
      }
    }
    await this.store.putItems(writes);
  }

  private async pullVault(v: CachedVault, out: SyncResult): Promise<void> {
    let since = v.revision;
    let top = v.revision;
    for (;;) {
      const page = await this.api.changes(v.id, since);
      top = Math.max(top, page.revision);
      for (const r of page.items) {
        since = Math.max(since, r.revision);
        const c: CachedItem = {
          id: r.id,
          vaultId: v.id,
          revision: r.revision,
          blob: r.blob,
          deleted: r.deleted,
          purged: r.purged,
          updatedAt: r.updated_at,
        };
        let item: Item | null = null;
        let opens = true;
        if (!r.purged) {
          try {
            item = await this.decode(c, v);
          } catch {
            opens = false;
          }
        }
        await this.alone(async () => {
          // A local edit still waiting wins for now: the next push merges them.
          if ((await this.store.getItem(r.id))?.dirty) return;
          const known = this.need().items.get(r.id);
          // The revision's the server's word. The number inside the encryption isn't.
          if (item && known && (item.body.seq ?? 0) < (known.body.seq ?? 0)) {
            out.rollback.push(v.id);
            this.rollbackWarnings.push(v.id);
            return;
          }
          await this.store.putItems([c]);
          if (r.purged) this.unindex(r.id);
          else if (item) this.index(item);
          if (opens) this.undecryptable.delete(r.id);
          else this.undecryptable.add(r.id);
          out.pulled++;
        });
      }
      if (!page.more) break;
    }
    await this.store.putVault({ ...v, revision: top, highWater: Math.max(v.highWater, top) });
  }

  private async pushVault(v: CachedVault, out: SyncResult): Promise<void> {
    const dirty = (await this.store.getItems(v.id)).filter((i) => i.dirty);
    if (!dirty.length || !["manage", "edit"].includes(v.role)) return;
    const key = await this.vaultKey(v);
    for (let i = 0; i < dirty.length; i += 200) {
      const chunk = dirty.slice(i, i + 200);
      let res;
      try {
        res = await this.api.writeItems(
          v.id,
          chunk.map((c) => ({
            id: c.id,
            base_revision: c.revision,
            blob: c.purgeRequested ? undefined : c.blob,
            deleted: c.deleted,
            purge: c.purgeRequested ?? false,
          })),
          v.generation,
        );
      } catch (e) {
        // A new key we haven't seen yet. The next sync re-encrypts these and tries again.
        if (e instanceof ApiError && e.status === 409) return;
        throw e;
      }
      const byId = new Map(chunk.map((c) => [c.id, c]));
      for (const id of res.applied) {
        await this.noteSent(byId.get(id)!, res.revision);
        out.pushed++;
      }
      for (const conflict of res.conflicts) {
        const c = byId.get(conflict.id);
        if (!c || conflict.reason !== "changed") continue;
        out.conflicts++;
        try {
          await this.resolveConflict(v, key, c, conflict.blob ?? null, conflict.revision ?? 0, conflict.deleted ?? false);
        } catch {
          // Junk from someone else in the vault can't stop everyone's sync. It's listed.
          this.undecryptable.add(c.id);
        }
      }
      // The merges left items dirty on top of the server's revision; send them too.
      const merged = res.conflicts.filter((x) => x.reason === "changed").map((x) => x.id);
      if (merged.length) {
        const again = (await Promise.all(merged.map((id) => this.store.getItem(id)))).filter((x): x is CachedItem => !!x && !!x.dirty);
        if (again.length) {
          const second = await this.api.writeItems(
            v.id,
            again.map((c) => ({ id: c.id, base_revision: c.revision, blob: c.blob, deleted: c.deleted })),
            v.generation,
          );
          for (const id of second.applied) {
            await this.noteSent(again.find((x) => x.id === id)!, second.revision);
            out.pushed++;
          }
        }
      }
    }
  }

  private async resolveConflict(v: CachedVault, key: CryptoKey, sent: CachedItem, serverBlob: string | null, serverRevision: number, serverDeleted: boolean): Promise<void> {
    // As it is now, not as it was when it was sent: it may have been changed since.
    const local = (await this.store.getItem(sent.id)) ?? sent;
    if (!serverBlob) {
      // Purged elsewhere, edited here: the edit comes back as a new item rather
      // than vanish without a trace.
      const body = local.blob ? await decryptItem<ItemBody>(key, v.id, local.id, fromB64u(local.blob)) : null;
      await this.store.deleteItem(local.id);
      this.unindex(local.id);
      if (body && !local.purgeRequested) await this.saveNew(v.id, body);
      return;
    }
    const server = await decryptItem<ItemBody>(key, v.id, local.id, fromB64u(serverBlob));
    if (local.purgeRequested) {
      // Deleted here, changed there: keep the change. A purge can be repeated.
      await this.store.putItems([{ ...local, blob: serverBlob, revision: serverRevision, deleted: serverDeleted, dirty: false, purgeRequested: false, baseBlob: null }]);
      this.index({ id: local.id, vaultId: v.id, revision: serverRevision, deleted: serverDeleted, updatedAt: server.updatedAt, body: server });
      return;
    }
    const localBody = local.blob ? await decryptItem<ItemBody>(key, v.id, local.id, fromB64u(local.blob)) : server;
    const base = local.baseBlob ? await decryptItem<ItemBody>(key, v.id, local.id, fromB64u(local.baseBlob)) : null;
    const { body } = mergeBodies(base, localBody, server);
    body.seq = Math.max(localBody.seq ?? 0, server.seq ?? 0) + 1;
    const blob = b64u(await encryptItem(key, v.id, local.id, body));
    // Deleted on one side and changed on the other: the change wins, so an edit is never lost to
    // a delete. A bookmark that was only moved or reordered is the exception. Its place changes
    // whenever a browser tidies the order, and that shouldn't bring back one a person deleted.
    const movedOnly = local.deleted !== serverDeleted && localBody.kind === "bookmark" && server.kind === "bookmark" && localBody.title === server.title && localBody.bookmark?.url === server.bookmark?.url;
    const merged: CachedItem = {
      ...local,
      blob,
      baseBlob: serverBlob,
      revision: serverRevision,
      deleted: (local.deleted && serverDeleted) || movedOnly,
      dirty: true,
    };
    const kept = await this.alone(async () => {
      const now = await this.store.getItem(local.id);
      if (now && (now.blob !== local.blob || now.deleted !== local.deleted || !!now.purgeRequested !== !!local.purgeRequested)) return false;
      await this.store.putItems([merged]);
      this.index({ id: local.id, vaultId: v.id, revision: serverRevision, deleted: merged.deleted, updatedAt: body.updatedAt, body });
      return true;
    });
    // Changed while this was being put together: again, with what it is now.
    if (!kept) await this.resolveConflict(v, key, local, serverBlob, serverRevision, serverDeleted);
  }

  // ---- Reading -------------------------------------------------------------

  async vaults(): Promise<VaultInfo[]> {
    const out: VaultInfo[] = [];
    for (const v of await this.store.getVaults()) {
      let displayName = "(can't open)";
      try {
        displayName = await openField<string>(await this.vaultKey(v), v.id, "name", v.name);
      } catch {
        /* a grant we can't verify yet */
      }
      out.push({ ...v, displayName });
    }
    return out;
  }

  allItems(opts: { includeSystem?: boolean; includeDeleted?: boolean } = {}): Item[] {
    const s = this.need();
    const out: Item[] = [];
    for (const item of s.items.values()) {
      if (!opts.includeSystem && isSystem(item.body)) continue;
      if (!opts.includeDeleted && item.deleted) continue;
      out.push(item);
    }
    return out.sort(byTitle);
  }

  trash(): Item[] {
    return this.allItems({ includeDeleted: true }).filter((i) => i.deleted);
  }

  get(id: string): Item | undefined {
    return this.need().items.get(id);
  }

  /** Search over decrypted text in memory. Every word must match. */
  search(query: string): Item[] {
    const s = this.need();
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return this.allItems();
    const out: Item[] = [];
    for (const [id, text] of s.search) {
      const item = s.items.get(id);
      if (!item || item.deleted || isSystem(item.body)) continue;
      if (words.every((w) => text.includes(w))) out.push(item);
    }
    return out.sort(byTitle);
  }

  // ---- Writing -------------------------------------------------------------

  private async cachedVault(id: string): Promise<CachedVault> {
    const v = (await this.store.getVaults()).find((x) => x.id === id);
    if (!v) throw new Error("Unknown vault");
    return v;
  }

  /** Browser sync's key (SYNC.md, CRYPTO_SPEC section 13), from the personal vault's key, so only
   *  this person's own devices can make it. Kept with the unlocked state, and gone at a lock. */
  async browserSyncKey(): Promise<SyncKey> {
    const s = this.need();
    const known = this.syncKeys.get(s);
    if (known) return known;
    const id = await this.personalVaultId();
    // Only a vault this device knows is yours (refreshOwnPins). The server's word that a vault is
    // personal isn't enough: a shared vault passed off as yours would give its members this key.
    if (!this.isOwn(id)) throw new Error("This device hasn't confirmed your own vault yet. Sync once from a device you've used before.");
    const raw = await this.rawVaultKey(await this.cachedVault(id));
    try {
      const k = await deriveSyncKey(raw, id);
      this.syncKeys.set(s, k);
      return k;
    } finally {
      raw.fill(0);
    }
  }

  private syncKeys = new WeakMap<object, SyncKey>();

  /** The key for tabs between this person's devices (tablink.ts). Unlike the one above, a device
   *  may keep it when the vault locks: it opens tabs and nothing else. */
  async browserTabsKey(): Promise<{ raw: Uint8Array; scope: string }> {
    this.need();
    const id = await this.personalVaultId();
    // As above: a shared vault passed off as the person's own would give others this key.
    if (!this.isOwn(id)) throw new Error("This device hasn't confirmed your own vault yet.");
    const raw = await this.rawVaultKey(await this.cachedVault(id));
    try {
      return { raw: await deriveTabsKey(raw, id), scope: id };
    } finally {
      raw.fill(0);
    }
  }

  /** Whether the live channel's revisions (core/live.ts) say a sync would bring something: a vault
   *  this device opens that has moved past what it pulled, or one it's never seen. A vault it
   *  doesn't open (an invitation not yet taken, travel mode) is behind for ever, and isn't a reason. */
  async behind(revisions: Record<string, number>): Promise<boolean> {
    if (!this.unlocked) return false;
    const local = new Map((await this.store.getVaults()).map((v) => [v.id, v]));
    for (const [id, revision] of Object.entries(revisions)) {
      if (typeof revision !== "number") continue;
      const v = local.get(id);
      if (!v) return true;
      if (v.hidden || !this.mayOpen({ id: v.id, kind: v.kind, grantedBy: v.grantedBy })) continue;
      if (v.revision < revision) return true;
    }
    return false;
  }

  /** Where new things are saved. Their own vault, as this device knows it (refreshOwnPins). A new
   *  device whose other devices haven't signed theirs yet goes on the one vault the server calls
   *  personal, as before, but reads no trust book from it and seals nothing from it. */
  async personalVaultId(): Promise<string> {
    const vaults = await this.store.getVaults();
    const preferred = await this.store.getMeta<string>("personal_vault");
    const own = vaults.filter((x) => this.isOwnVault(x));
    let v = own.find((x) => x.id === preferred) ?? own[0];
    if (!v && !this.ownVaultIds.size) {
      const labelled = vaults.filter((x) => x.kind === "personal" && this.selfGranted(x));
      if (labelled.length === 1) v = labelled[0];
    }
    if (!v) throw new Error("No personal vault");
    return v.id;
  }

  /** Save locally first, so it works offline, then sync. */
  async saveNew(vaultId: string, body: ItemBody, id = randomUuid()): Promise<Item> {
    const v = await this.cachedVault(vaultId);
    const key = await this.vaultKey(v);
    const clean = touch(null, body);
    const blob = b64u(await encryptItem(key, vaultId, id, clean));
    const at = new Date().toISOString();
    await this.store.putItems([{ id, vaultId, revision: 0, blob, deleted: false, purged: false, updatedAt: at, dirty: true, baseBlob: null }]);
    const item: Item = { id, vaultId, revision: 0, deleted: false, updatedAt: at, body: clean };
    this.index(item);
    this.changed();
    return item;
  }

  async update(id: string, body: ItemBody): Promise<Item> {
    const prev = this.get(id);
    if (!prev) throw new Error("Unknown item");
    const v = await this.cachedVault(prev.vaultId);
    const key = await this.vaultKey(v);
    const clean = touch(prev.body, body);
    const blob = b64u(await encryptItem(key, v.id, id, clean));
    const item = await this.alone(async () => {
      const cached = await this.store.getItem(id);
      const at = new Date().toISOString();
      await this.store.putItems([
        {
          id,
          vaultId: v.id,
          revision: cached?.revision ?? prev.revision,
          blob,
          deleted: cached?.deleted ?? false,
          purged: false,
          updatedAt: at,
          dirty: true,
          // The first edit since the last sync is what a merge compares against.
          baseBlob: cached?.dirty ? cached.baseBlob : cached?.blob ?? null,
        },
      ]);
      const now: Item = { ...prev, revision: cached?.revision ?? prev.revision, deleted: cached?.deleted ?? false, updatedAt: at, body: clean };
      this.index(now);
      return now;
    });
    this.changed();
    return item;
  }

  private async setDeleted(id: string, deleted: boolean): Promise<void> {
    await this.alone(async () => {
      const cached = await this.store.getItem(id);
      if (!cached) throw new Error("Unknown item");
      await this.store.putItems([{ ...cached, deleted, dirty: true, baseBlob: cached.dirty ? cached.baseBlob : cached.blob }]);
      const item = this.get(id);
      if (item) item.deleted = deleted;
    });
    this.itemChanges++;
    this.changed();
  }

  trashItem = (id: string) => this.setDeleted(id, true);
  restoreItem = (id: string) => this.setDeleted(id, false);

  async purgeItem(id: string): Promise<void> {
    await this.alone(async () => {
      const cached = await this.store.getItem(id);
      if (!cached) throw new Error("Unknown item");
      if (cached.revision === 0) {
        await this.store.deleteItem(id);
      } else {
        await this.store.putItems([{ ...cached, dirty: true, purgeRequested: true }]);
      }
      this.unindex(id);
    });
    this.changed();
  }

  /** Earlier versions, decrypted here. Failures are skipped: a version from before
   *  a key rotation that wasn't re-encrypted can't be opened by anyone. */
  async versions(id: string): Promise<{ revision: number; createdAt: string; body: ItemBody }[]> {
    const item = this.get(id);
    if (!item) return [];
    const v = await this.cachedVault(item.vaultId);
    const key = await this.vaultKey(v);
    const out: { revision: number; createdAt: string; body: ItemBody }[] = [];
    for (const row of await this.api.versions(v.id, id)) {
      try {
        out.push({ revision: row.revision, createdAt: row.created_at, body: await decryptItem<ItemBody>(key, v.id, id, fromB64u(row.blob)) });
      } catch {
        /* skipped */
      }
    }
    return out;
  }

  // ---- Shared vaults -------------------------------------------------------

  async createSharedVault(name: string): Promise<string> {
    const s = this.need();
    const id = randomUuid();
    const raw = randomBytes(32);
    const key = await aesKey(raw);
    const pub = publicKeysOf(s.keyset);
    const grant = await grantVaultKey({ userId: s.userId, keyset: s.keyset }, id, { userId: s.userId, x25519: pub.x25519 }, 1, raw);
    await this.api.createVault({ id, name: await sealField(key, id, "name", name), grant: { wrapped_key: b64u(grant.wrapped), signature: b64u(grant.signature) } });
    raw.fill(0);
    // Made alone, so it counts as theirs until anyone else is added.
    if (!this.ownership.made.includes(id)) this.ownership.made.push(id);
    await this.saveTrustBook();
    await this.sync();
    return id;
  }

  async addMember(vaultId: string, userId: string, role: string): Promise<void> {
    const s = this.need();
    // Such a vault is for exactly the people it was made for. A different set gets its own.
    if (this.ownership.direct[vaultId] && !this.ownership.direct[vaultId].includes(userId)) throw new Error("This vault is for the people a login is shared with. Share the login itself.");
    const v = await this.cachedVault(vaultId);
    // Picking someone is the person's own act, and this is when their keys get remembered.
    const keys = await this.pin(userId);
    // Someone else's logins can be in it from now on, so it's no longer only theirs to hand on.
    if (!this.ownership.shared.includes(vaultId)) {
      this.ownership.shared.push(vaultId);
      await this.saveTrustBook();
    }
    const raw = await this.rawVaultKey(v);
    const grant = await grantVaultKey({ userId: s.userId, keyset: s.keyset }, vaultId, { userId, x25519: fromB64u(keys.x25519) }, v.generation, raw);
    raw.fill(0);
    await this.api.addMember(vaultId, { user_id: userId, role, grant: { wrapped_key: b64u(grant.wrapped), signature: b64u(grant.signature) } });
  }

  /** Who'd get the new key if these people were removed. A server can add names to a list, so
   *  anyone not already trusted needs the person to look before a key is sealed to them. */
  async rotationPlan(vaultId: string, removing: string[]): Promise<{ userId: string; username: string; known: boolean; changed: boolean }[]> {
    const s = this.need();
    const trust = await this.trustEntries();
    return (await this.api.members(vaultId))
      .filter((m) => !removing.includes(m.user_id) && m.user_id !== s.userId)
      .map((m) => {
        const k = trust[m.user_id];
        return { userId: m.user_id, username: m.username, known: !!k, changed: !!k && (k.ed25519 !== m.ed25519_pub || k.x25519 !== m.x25519_pub) };
      });
  }

  /** Remove people: cut off now, then a new vault key, new item keys, every item and retained
   *  version re-encrypted here and swapped in one batch on the server. Returns the logins they
   *  could read, whose passwords should now change. If the re-encrypting fails they're still
   *  out, and the vault says it needs a new key. With nobody to remove, it just changes the key. */
  async removeMembers(vaultId: string, userIds: string[], confirmed: string[] = []): Promise<Item[]> {
    const s = this.need();
    const plan = await this.rotationPlan(vaultId, userIds);
    const changed = plan.find((p) => p.changed);
    if (changed) throw new KeyChangedError(changed.userId, changed.username);
    const unknown = plan.filter((p) => !p.known && !confirmed.includes(p.userId));
    if (unknown.length) throw new Error(`Check who gets the new key first: ${unknown.map((u) => u.username).join(", ")}`);
    for (const id of userIds) {
      try {
        await this.api.removeMember(vaultId, id);
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 404)) throw e;
      }
    }
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.rotateOnce(vaultId, confirmed);
      } catch (e) {
        // Someone wrote something meanwhile. Pick it up and go again.
        if (e instanceof ApiError && (e.status === 409 || e.status === 400) && attempt < 3) continue;
        throw e;
      }
    }
    void s;
  }

  private async rotateOnce(vaultId: string, confirmed: string[]): Promise<Item[]> {
    const s = this.need();
    await this.sync();
    const v = await this.cachedVault(vaultId);
    const oldKey = await this.vaultKey(v);
    const raw = randomBytes(32);
    const newKey = await aesKey(raw);
    const members = await this.api.members(vaultId);
    const generation = v.generation + 1;
    const trust = await this.trustEntries();

    const grants = [];
    for (const m of members) {
      let x25519: Uint8Array;
      if (m.user_id === s.userId) {
        // Our own key's the one we hold, not whatever a list says it is.
        x25519 = publicKeysOf(s.keyset).x25519;
      } else {
        const known = trust[m.user_id];
        if (known && (known.x25519 !== m.x25519_pub || known.ed25519 !== m.ed25519_pub)) throw new KeyChangedError(m.user_id, m.username);
        if (!known && !confirmed.includes(m.user_id)) throw new Error(`Check who gets the new key first: ${m.username}`);
        if (!m.x25519_pub || !m.ed25519_pub) throw new Error(`${m.username} has no keys on this server`);
        if (!known) {
          this.book.people[m.user_id] = { x25519: m.x25519_pub, ed25519: m.ed25519_pub, firstSeen: new Date().toISOString(), username: m.username };
        }
        x25519 = fromB64u(m.x25519_pub);
      }
      const g = await grantVaultKey({ userId: s.userId, keyset: s.keyset }, vaultId, { userId: m.user_id, x25519 }, generation, raw);
      grants.push({ user_id: m.user_id, grant: { wrapped_key: b64u(g.wrapped), signature: b64u(g.signature) } });
    }

    const toChange: Item[] = [];
    const items = [];
    const junk = [];
    for (const c of await this.store.getItems(vaultId)) {
      if (!c.blob || c.purged) continue;
      let body: ItemBody;
      try {
        body = await decryptItem<ItemBody>(oldKey, vaultId, c.id, fromB64u(c.blob));
      } catch {
        // Nobody can read it, so it can't be moved to the new key. It goes, or a member could
        // stop themselves being rotated out by writing rubbish.
        junk.push({ id: c.id, base_revision: c.revision, purge: true, deleted: true });
        continue;
      }
      if (body.password && !c.deleted) toChange.push({ id: c.id, vaultId, revision: c.revision, deleted: c.deleted, updatedAt: c.updatedAt, body });
      const versions = [];
      for (const row of await this.api.versions(vaultId, c.id)) {
        try {
          const old = await decryptItem<ItemBody>(oldKey, vaultId, c.id, fromB64u(row.blob));
          versions.push({ revision: row.revision, blob: b64u(await encryptItem(newKey, vaultId, c.id, old)) });
        } catch {
          /* unreadable versions are dropped by the server */
        }
      }
      items.push({ id: c.id, blob: b64u(await encryptItem(newKey, vaultId, c.id, body)), versions });
    }
    if (junk.length) {
      await this.api.writeItems(vaultId, junk, v.generation);
      for (const j of junk) await this.store.deleteItem(j.id);
      await this.sync();
    }
    const fresh = await this.cachedVault(vaultId);
    const name = await openField<string>(oldKey, vaultId, "name", v.name);
    await this.api.rotate(vaultId, {
      from_generation: v.generation,
      from_revision: fresh.revision,
      name: await sealField(newKey, vaultId, "name", name),
      remove_user_ids: [],
      members: grants,
      items,
    });
    raw.fill(0);
    s.vaultKeys.delete(vaultId);
    this.book.generations[vaultId] = generation;
    await this.saveTrustBook();
    await this.sync();
    return toChange;
  }

  /** Fill-only members can't see secrets on screen. It's a convenience: their device still
   *  gets the password in order to fill it, and the Shared screen says so. */
  /** Theirs, and never shared with anyone, as their own devices know it. */
  async onlyMine(vaultId: string): Promise<boolean> {
    const v = (await this.store.getVaults()).find((x) => x.id === vaultId);
    if (!v) return false;
    const { made, shared } = this.ownership;
    return this.isOwnVault(v) || (this.selfGranted(v) && made.includes(v.id) && !shared.includes(v.id));
  }

  canReveal(vaultId: string): boolean {
    return this.roles.get(vaultId) !== "fill";
  }

  // ---- Travel mode ----------------------------------------------------------

  /** Take these vaults off this device: their items go from the local copy and memory,
   *  and they aren't synced here until travel mode's turned off. It keeps a border guard
   *  from finding them on the device, as long as you don't unlock them while they watch.
   *  They're still on your server, and your vault password brings them back. */
  async setTravelHidden(vaultIds: string[]): Promise<void> {
    await this.sync();
    for (const v of await this.store.getVaults()) {
      const hide = vaultIds.includes(v.id);
      if (hide && (await this.store.getItems(v.id)).some((c) => c.dirty)) throw new Error("Something in that vault hasn't synced yet. Get back online first.");
      await this.store.putVault({ ...v, hidden: hide || undefined });
      if (hide) {
        for (const c of await this.store.getItems(v.id)) {
          this.unindex(c.id);
          await this.store.deleteItem(c.id);
        }
        // Start over when it comes back.
        await this.store.putVault({ ...v, hidden: true, revision: 0, highWater: 0 });
      }
    }
    await this.loadLocal();
  }

  /** Back from the trip. Needs the vault password, as a second look before it all returns. */
  async endTravel(password: string): Promise<void> {
    if (!(await this.checkPassword(password))) throw new WrongPasswordError();
    for (const v of await this.store.getVaults()) await this.store.putVault({ ...v, hidden: undefined });
    await this.sync();
    await this.loadLocal();
  }

  // ---- Sharing one login (CRYPTO_SPEC.md section 15) -------------------------

  /** Who this device sealed a vault's key to, when it was made for sharing single logins. */
  directPeople(vaultId: string): string[] | null {
    return this.ownership.direct[vaultId] ?? null;
  }

  /** Made for single logins, by this person or by somebody who shares with them. The second is
   *  the maker's own word, and only decides how it's shown. */
  isDirect(vaultId: string): boolean {
    if (this.ownership.direct[vaultId]) return true;
    if (this.isOwn(vaultId)) return false;
    if (this.marks.at !== this.itemChanges) {
      const found = [...this.need().items.values()].filter((i) => i.body.kind === "prefs" && i.body.title === DIRECT_PREFS && !i.deleted);
      this.marks = { at: this.itemChanges, vaults: new Set(found.map((i) => i.vaultId)) };
    }
    return this.marks.vaults.has(vaultId);
  }

  /** Read once per change: a list of thousands asks it for every line. */
  private marks = { at: -1, vaults: new Set<string>() };

  /** The vault for exactly these people, if there is one whose list still holds: this person's own
   *  record, the server's list and the keys known here have to agree. */
  private async directVault(userIds: string[]): Promise<string | null> {
    const s = this.need();
    const trust = await this.trustEntries();
    for (const v of await this.store.getVaults()) {
      const people = this.ownership.direct[v.id];
      if (!people || !sameSet(people, userIds) || !this.selfGranted(v) || v.role !== "manage" || v.rotateNeeded || v.hidden) continue;
      const members = await this.api.members(v.id);
      if (!sameSet(members.map((m) => m.user_id), [...userIds, s.userId])) continue;
      const known = members.every((m) => m.user_id === s.userId || (trust[m.user_id]?.x25519 === m.x25519_pub && trust[m.user_id]?.ed25519 === m.ed25519_pub));
      if (known) return v.id;
    }
    return null;
  }

  private async makeDirectVault(userIds: string[]): Promise<string> {
    // Their keys first: someone without a vault, or with changed keys, ends it before anything's made.
    const names: string[] = [];
    for (const id of userIds) names.push((await this.pin(id)).username ?? "");
    const id = await this.createSharedVault(names.filter(Boolean).join(", ").slice(0, 80) || "Shared");
    // The record goes first. If this stops half-way, the list and the record disagree, and the
    // vault is never used.
    this.ownership.direct[id] = [...userIds].sort();
    await this.saveTrustBook();
    try {
      await this.saveNew(id, newBody("prefs", DIRECT_PREFS));
      for (const userId of userIds) await this.addMember(id, userId, "edit");
      await this.sync();
    } catch (e) {
      await this.api.deleteVault(id).catch(() => undefined);
      throw e;
    }
    return id;
  }

  /** Share a login with exactly these people, or with nobody. Whoever comes off keeps what they
   *  may have seen; what's saved from now on they can't open. Returns the item as it is now:
   *  it has a new id if it moved. */
  async shareItem(id: string, userIds: string[]): Promise<Item> {
    const item = this.get(id);
    if (!item) throw new Error("Unknown item");
    const people = [...new Set(userIds)].filter((x) => x !== this.need().userId);
    if ((await this.sync()).offline) throw new OfflineError();
    const to = people.length ? ((await this.directVault(people)) ?? (await this.makeDirectVault(people))) : await this.personalVaultId();
    if (!people.length && !this.isOwn(to)) throw new Error("This device hasn't confirmed your own vault yet.");
    if (to === item.vaultId) return item;
    return this.moveItem(id, to);
  }

  /** Into another vault, with its history and its files, all at once or not at all. */
  async moveItem(id: string, toVaultId: string): Promise<Item> {
    for (let attempt = 0; ; attempt++) {
      if ((await this.sync()).offline) throw new OfflineError();
      const item = this.get(id);
      if (!item) throw new Error("Unknown item");
      if (item.vaultId === toVaultId) return item;
      try {
        return await this.moveOnce(item, toVaultId);
      } catch (e) {
        // Somebody saved something meanwhile. Pick it up and go again.
        if (e instanceof ApiError && e.status === 409 && attempt < 3) continue;
        throw e;
      }
    }
  }

  private async moveOnce(item: Item, toVaultId: string): Promise<Item> {
    const from = await this.cachedVault(item.vaultId);
    const to = await this.cachedVault(toVaultId);
    if (!["manage", "edit"].includes(from.role) || !["manage", "edit"].includes(to.role)) throw new Error("You can't change that vault.");
    const cached = await this.store.getItem(item.id);
    if (!cached || cached.dirty || !cached.revision) throw new Error("It hasn't been saved to your server yet. Try again in a moment.");
    const oldKey = await this.vaultKey(from);
    const newKey = await this.vaultKey(to);
    const newId = randomUuid();
    const carry = (body: ItemBody): ItemBody => {
      const out = carryAttachments(body, { vault: from.id, item: item.id });
      // Folders are in the vault it leaves.
      delete out.folderId;
      return out;
    };
    const versions = [];
    for (const row of await this.api.versions(from.id, item.id)) {
      try {
        versions.push({ revision: row.revision, blob: b64u(await encryptItem(newKey, to.id, newId, carry(await decryptItem<ItemBody>(oldKey, from.id, item.id, fromB64u(row.blob))))) });
      } catch {
        /* one nobody can read any more */
      }
    }
    const blob = b64u(await encryptItem(newKey, to.id, newId, carry(item.body)));
    await this.api.request("POST", `/vaults/${from.id}/move`, {
      to_vault: to.id,
      from_generation: from.generation,
      to_generation: to.generation,
      items: [{ id: item.id, base_revision: cached.revision, new_id: newId, blob, versions }],
    });
    this.onMoved?.(item.id, newId);
    // It's done on the server. A sync that fails now is the next sync's business: called a failure,
    // they'd share it again.
    await this.sync().catch(() => undefined);
    return this.get(newId) ?? { ...item, id: newId, vaultId: to.id, body: carry(item.body) };
  }

  /** An item goes on under another id. For whatever counts or remembers by id. */
  onMoved?: (oldId: string, newId: string) => void;

  // ---- A trusted person (CRYPTO_SPEC.md section 14) ---------------------------

  trustedList(): Promise<EmergencyOut[]> {
    return this.api.request<EmergencyOut[]>("GET", "/emergency");
  }

  /** The only way someone becomes one: this person, on one of their own devices. */
  async trustedInvite(userId: string): Promise<void> {
    await this.pin(userId);
    nameContact(this.ownership.contacts, userId);
    await this.saveTrustBook();
    await this.api.request("POST", "/emergency", { grantee_id: userId });
  }

  /** Saying yes. Their keys are remembered now: at the end they have to be the same ones. */
  async trustedAccept(row: EmergencyOut): Promise<void> {
    await this.pin(row.grantor_id);
    await this.api.request("POST", `/emergency/${row.id}/accept`);
  }

  /** End it, from either side. Where they could still read a vault from before (D189), it gets a
   *  new key first. */
  async trustedEnd(row: EmergencyOut): Promise<void> {
    const s = this.need();
    if (row.grantor_id === s.userId && (row.state === "opened" || row.state === "ended")) {
      for (const vaultId of row.opened_vaults) await this.removeMembers(vaultId, [row.grantee_id]);
    }
    await this.api.request("DELETE", `/emergency/${row.id}`);
    // Removed for good: the counter beats any device's older list.
    if (row.grantor_id === s.userId) removeContact(this.ownership.contacts, row.grantee_id);
    await this.saveTrustBook();
    await this.sync();
  }

  /** Whether everything's done for them to be able to help: they said yes, and the words match. */
  isVerified(userId: string): boolean {
    return !!this.book.people[userId]?.verified;
  }

  /** At the end of a sync: make the key for whoever said yes since, and note when this device
   *  first heard of someone asking for help. */
  async refreshTrusted(): Promise<void> {
    const s = this.need();
    const rows = await this.trustedList();
    for (const row of rows) {
      if (row.grantor_id !== s.userId || row.state !== "accepted") continue;
      // A row in this list is only the server's word. It goes to someone this person named, on the
      // keys they compared words for, and to nobody else, ever: it's the key to everything.
      if (!this.book.contacts.includes(row.grantee_id)) continue;
      const known = this.book.people[row.grantee_id];
      if (!known?.verified) continue;
      const live = await this.api.userKeys(row.grantee_id);
      if (known.ed25519 !== live.ed25519_pub || known.x25519 !== live.x25519_pub) continue;
      const kit = await makeKit({ userId: s.userId, accountId: s.accountId, keyset: s.keyset }, { userId: row.grantee_id, x25519: fromB64u(known.x25519) });
      await this.api.request("PUT", `/emergency/${row.id}/kit`, { keyset_box: b64u(kit.keyset_box), share: b64u(kit.share), signature: b64u(kit.signature) });
    }
    if (rows.some((r) => r.grantee_id === s.userId && r.state === "ready")) await this.helpAsked();
  }

  /** The trusted person's side: who's asking for help, and since when this device knows. */
  async helpAsked(): Promise<HelpAsked[]> {
    const rows = await this.api.request<BackinForMe[]>("GET", "/backin/for-me");
    const before = (await this.store.getMeta<Record<string, string>>(BACKIN_SEEN)) ?? {};
    const seen: Record<string, string> = {};
    for (const r of rows) seen[r.id] = before[r.id] ?? new Date().toISOString();
    if (JSON.stringify(seen) !== JSON.stringify(before)) await this.store.setMeta(BACKIN_SEEN, seen);
    return Promise.all(
      rows.map(async (r) => ({ ...r, ...waitOf(r, seen[r.id]), known: !!this.book.people[r.owner_id], words: await backinWords(fromB64u(r.device_pub), r.owner_id, r.id) })),
    );
  }

  /** After the two people compared the words. `shown` is what was compared. */
  async giveHelp(requestId: string, shown: string[]): Promise<void> {
    const s = this.need();
    const row = (await this.helpAsked()).find((r) => r.id === requestId);
    if (!row) throw new Error("That's already over.");
    if (row.words.join(" ") !== shown.join(" ")) throw new Error("Those words have changed since they were shown. Compare them again.");
    if (!row.over || !row.share || !row.signature || !row.account_id) throw new Error("The wait isn't over yet.");
    // The keys this person knew when they said yes, not whatever the server says they are now.
    const owner = this.book.people[row.owner_id];
    if (!owner) throw new Error("You haven't agreed to help this person.");
    const r = await openShare({ userId: s.userId, keyset: s.keyset }, { userId: row.owner_id, accountId: row.account_id, ed25519: fromB64u(owner.ed25519) }, fromB64u(row.share), fromB64u(row.signature));
    const payload = await sealAnswer(fromB64u(row.device_pub), row.id, r, owner);
    r.fill(0);
    await this.api.request("POST", `/backin/${row.id}/give`, { payload: b64u(payload) });
  }

  refuseHelp(requestId: string): Promise<void> {
    return this.api.request<void>("POST", `/backin/${requestId}/refuse`);
  }

  // The owner's side. All of it works with the vault locked, and on a device that never had it.

  backinState(): Promise<BackinMine> {
    return this.api.request<BackinMine>("GET", "/backin");
  }

  async askBackin(helper: { id: string }, deviceName: string): Promise<void> {
    const sk = randomBytes(32);
    const out = await this.api.request<BackinAsked & { poll_secret: string }>("POST", "/backin", { emergency_id: helper.id, device_pub: b64u(x25519Public(sk)), name: deviceName });
    await this.deviceKey();
    await this.putDeviceSealed(BACKIN_MINE, { id: out.id, poll: out.poll_secret, sk: b64u(sk) });
    sk.fill(0);
  }

  stopBackin(requestId: string): Promise<void> {
    return this.api.request<void>("POST", `/backin/${requestId}/stop`);
  }

  /** What this device asked for, and how far it is. Null when it didn't ask. */
  async pollBackin(): Promise<{ request: BackinAsked; words: string[]; ready: boolean } | null> {
    const mine = await this.getDeviceSealed<BackinSecret>(BACKIN_MINE);
    if (!mine) return null;
    let out: BackinPoll;
    try {
      out = await this.api.request<BackinPoll>("POST", `/backin/${mine.id}/poll`, { poll_secret: mine.poll });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        await this.store.deleteMeta(BACKIN_MINE);
        return null;
      }
      throw e;
    }
    const userId = (await this.api.prelogin()).user_id;
    const words = await backinWords(x25519Public(fromB64u(mine.sk)), userId, mine.id);
    return { request: out, words, ready: out.state === "given" && !!out.payload && !!out.keyset_box };
  }

  async forgetBackin(): Promise<void> {
    await this.store.deleteMeta(BACKIN_MINE);
  }

  /** The new vault password, with a new Secret Key. The vault's open afterwards. Returns the key
   *  for a new recovery sheet; the old sheet is no good any more. */
  async finishBackin(password: string): Promise<Uint8Array> {
    await this.mustBeGood(password);
    const mine = await this.getDeviceSealed<BackinSecret>(BACKIN_MINE);
    if (!mine) throw new Error("This isn't the device you asked from.");
    const out = await this.api.request<BackinPoll>("POST", `/backin/${mine.id}/poll`, { poll_secret: mine.poll });
    if (out.state !== "given" || !out.payload || !out.keyset_box) throw new Error("Your trusted person hasn't let you back in yet.");
    const keyset = await openAnswer(fromB64u(mine.sk), mine.id, out.account_id, fromB64u(out.payload), fromB64u(out.keyset_box));
    const pub = publicKeysOf(keyset);
    const cached = await this.store.getAccount();
    if (cached && (cached.accountId !== out.account_id || cached.ed25519Pub !== b64u(pub.ed25519) || cached.x25519Pub !== b64u(pub.x25519))) throw new Error("These aren't the keys this device knows. Nothing was changed.");
    const pre = await this.api.prelogin();
    this.minKdf = pre.min_kdf;
    const kdf = this.strongerKdf(cached?.kdf ?? KDF_FLOOR, pre.kdf ?? undefined);
    const secretKey = newSecretKey();
    const salt = randomBytes(16);
    const { unlockKey, authKey } = await deriveRoot(password, secretKey, salt, kdf);
    const wrapped = await wrapKeyset(unlockKey, out.account_id, keyset);
    await this.api.request("POST", `/backin/${mine.id}/finish`, {
      poll_secret: mine.poll,
      new_kdf: kdf,
      new_salt: b64u(salt),
      new_auth_key: b64u(authKey),
      new_wrapped_keyset: b64u(wrapped),
      signature: b64u(ed25519Sign(keyset.ed25519, finishInput(out.account_id, mine.id, kdf, salt, authKey, wrapped))),
    });
    keyset.x25519.fill(0);
    keyset.ed25519.fill(0);
    // Kept before anything else can go wrong: from here on only this opens the vault.
    await this.saveSecretKey(secretKey);
    await this.store.deleteMeta(BACKIN_MINE);
    await this.store.deleteMeta("passkey_unlock");
    await this.unlock(password, secretKey);
    await this.keepJoin(password).catch(() => false);
    await this.onRekey?.(password);
    return secretKey;
  }

  // ---- What this device notes for itself (CRYPTO_SPEC.md section 16) ----------

  private noteKeys = new WeakMap<object, { key: CryptoKey; id: string }>();

  private async noteKey(): Promise<{ key: CryptoKey; id: string }> {
    const s = this.need();
    const known = this.noteKeys.get(s);
    if (known) return known;
    const id = await this.personalVaultId();
    const raw = await this.rawVaultKey(await this.cachedVault(id));
    try {
      const out = { key: await aesKey(await hkdf(raw, utf8(id), "promptly-pw/v1/device-notes")), id };
      this.noteKeys.set(s, out);
      return out;
    } finally {
      raw.fill(0);
    }
  }

  async putNote(name: string, value: unknown): Promise<void> {
    const { key, id } = await this.noteKey();
    await this.store.setMeta(`note:${name}`, b64u(await seal(key, pad(utf8(JSON.stringify(value))), aad(id, "", `notes:${name}`))));
  }

  async getNote<T>(name: string): Promise<T | null> {
    const blob = await this.store.getMeta<string>(`note:${name}`);
    if (!blob) return null;
    try {
      const { key, id } = await this.noteKey();
      return JSON.parse(fromUtf8(unpad(await open(key, fromB64u(blob), aad(id, "", `notes:${name}`))))) as T;
    } catch {
      // From another vault that was on this device. Only a convenience, so it starts again.
      return null;
    }
  }

  // ---- New devices (CRYPTO_SPEC.md section 8) -------------------------------

  /** On the unlocked device: answer a request. Returns the words to compare. */
  async beginApproval(requestId: string, devicePub: string): Promise<{ words: string[]; approverSk: Uint8Array; approverPub: string }> {
    const approverSk = randomBytes(32);
    const approverPub = x25519Public(approverSk);
    await this.api.deviceRequestApprover(requestId, b64u(approverPub));
    return { words: await deviceSafetyWords(fromB64u(devicePub), approverPub), approverSk, approverPub: b64u(approverPub) };
  }

  async finishApproval(requestId: string, devicePub: string): Promise<void> {
    const secretKey = await this.loadSecretKey();
    const s = this.need();
    if (!secretKey) throw new Error("This device doesn't hold the Secret Key");
    const payload = JSON.stringify({ secret_key: b64u(secretKey), account_id: s.accountId });
    const sealed = await sealTo(fromB64u(devicePub), utf8(payload), aad(requestId, "", "device_payload"));
    await this.api.deviceRequestApprove(requestId, b64u(sealed));
  }

  /** On the new device. Poll with ``poll``, compare the words, then ``collect``. */
  async requestDevice(name: string): Promise<DeviceJoin> {
    const sk = randomBytes(32);
    const pub = x25519Public(sk);
    const created = await this.api.deviceRequestCreate(name, this.platform, b64u(pub));
    return new DeviceJoin(this, created.id, created.code, created.poll_secret, sk, pub);
  }

  // ---- Export helper --------------------------------------------------------

  /** Everything a person's own export covers, decrypted, in memory. */
  exportable(): Item[] {
    // A fill-only member isn't meant to see those secrets, so they don't go in a file.
    return this.allItems({ includeSystem: false, includeDeleted: false }).filter((i) => this.canReveal(i.vaultId));
  }

  /** Small secrets for this device only, under the same device key as the Secret Key. */
  async putDeviceSealed(name: string, value: unknown): Promise<void> {
    const key = await this.store.getMeta<CryptoKey>(DEVICE_KEY_META);
    if (!key) throw new Error("This device isn't set up");
    const iv = randomBytes(12);
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as Uint8Array<ArrayBuffer> }, key, utf8(JSON.stringify(value)) as Uint8Array<ArrayBuffer>);
    await this.store.setMeta(name, { iv: b64u(iv), ct: b64u(new Uint8Array(ct)) });
  }

  async getDeviceSealed<T>(name: string): Promise<T | null> {
    const stored = await this.store.getMeta<{ iv: string; ct: string }>(name);
    const key = await this.store.getMeta<CryptoKey>(DEVICE_KEY_META);
    if (!stored || !key) return null;
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64u(stored.iv) as Uint8Array<ArrayBuffer> }, key, fromB64u(stored.ct) as Uint8Array<ArrayBuffer>);
    return JSON.parse(fromUtf8(new Uint8Array(plain))) as T;
  }

  fingerprint(): string {
    const s = this.need();
    return hex(publicKeysOf(s.keyset).ed25519).slice(0, 16);
  }

  encodedKeyset(): Uint8Array {
    return encodeKeyset(this.need().keyset);
  }

  newItemBody = newBody;
}

export type EmergencyOut = {
  id: string;
  grantor_id: string;
  grantor: string;
  grantee_id: string;
  grantee: string;
  wait_days: number;
  /** "opened" and "ended" are from before D189, when it gave read access. */
  state: "invited" | "accepted" | "ready" | "opened" | "ended";
  opened_vaults: string[];
};

export type BackinAsked = {
  id: string;
  helper: string;
  helper_id: string;
  device_name: string;
  state: "waiting" | "given" | "done" | "stopped" | "refused" | "expired";
  asked_at: string;
  opens_at: string;
  expires_at: string;
};
type BackinPoll = BackinAsked & { account_id: string; payload: string | null; keyset_box: string | null };
type BackinSecret = { id: string; poll: string; sk: string };
export type BackinMine = { helpers: { id: string; user_id: string; name: string; wait_days: number }[]; request: BackinAsked | null };
type BackinForMe = {
  id: string;
  owner_id: string;
  owner: string;
  device_name: string;
  device_pub: string;
  state: BackinAsked["state"];
  asked_at: string;
  opens_at: string;
  expires_at: string;
  account_id: string | null;
  share: string | null;
  signature: string | null;
};
export type HelpAsked = BackinForMe & {
  /** By this device's own clock too. */
  over: boolean;
  /** This device heard of it long after it says it was asked. */
  heardLate: boolean;
  opensAt: number;
  known: boolean;
  words: string[];
};

export class KeyChangedError extends Error {
  constructor(
    public userId: string,
    public username: string,
  ) {
    super(`${username}'s keys have changed since you last shared with them`);
  }
}

export class DeviceJoin {
  words: string[] | null = null;

  constructor(
    private client: VaultClient,
    public id: string,
    public code: string,
    private pollSecret: string,
    private sk: Uint8Array,
    private pub: Uint8Array,
  ) {}

  /** For the QR on the new device's screen: the same exchange, with the key to expect. */
  get qrText(): string {
    return `pwdev:${this.id}:${b64u(this.pub)}`;
  }

  /** Returns "pending" until approved. Words appear as soon as the approver has
   *  posted its key, so the person can compare before approving. */
  async poll(): Promise<{ status: string; words: string[] | null; secretKey?: Uint8Array }> {
    const state = await this.client.api.deviceRequestPoll(this.id, this.pollSecret);
    if (state.approver_pub) this.words = await deviceSafetyWords(this.pub, fromB64u(state.approver_pub));
    if (state.status !== "approved" || !state.payload) return { status: state.status, words: this.words };
    const plain = await openSealed(this.sk, fromB64u(state.payload), aad(this.id, "", "device_payload"));
    const { secret_key } = JSON.parse(fromUtf8(plain)) as { secret_key: string };
    const secretKey = fromB64u(secret_key);
    await this.client.saveSecretKey(secretKey);
    return { status: "approved", words: this.words, secretKey };
  }
}
