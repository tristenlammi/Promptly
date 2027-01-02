// Runs in the page's own world, the only place navigator.credentials can be wrapped.
// The page can tamper with anything here, so this file decides nothing: every trust
// decision (origin, RP ID, Permissions-Policy, who's asking) is taken in the isolated
// world and the background. All this does is carry the request and shape the answer.
// The native API stays available as the fallback, and a request we can't carry always
// ends up there rather than hanging.
declare const __ENGINE__: string;
(() => {
  // A web view of Apple's has no passkeys of its own for an app that isn't a browser by Apple's
  // leave, and may not even have their names. A site looks for those before it offers any.
  const BARE = typeof __ENGINE__ !== "undefined" && __ENGINE__ === "safari";
  if (BARE && window.isSecureContext) {
    const named = globalThis as unknown as Record<string, unknown>;
    for (const name of ["AuthenticatorResponse", "AuthenticatorAttestationResponse", "AuthenticatorAssertionResponse", "PublicKeyCredential"]) {
      if (name in named) continue;
      const made = { [name]: class { constructor() { throw new TypeError("Illegal constructor"); } } }[name];
      Object.defineProperty(named, name, { value: made, configurable: true, writable: true });
    }
    if (!navigator.credentials) {
      const none = () => Promise.resolve(null);
      Object.defineProperty(navigator, "credentials", { value: { create: none, get: none, store: none, preventSilentAccess: () => Promise.resolve() }, configurable: true });
    }
    (PublicKeyCredential as unknown as Record<string, unknown>).isConditionalMediationAvailable = () => Promise.resolve(true);
    PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.resolve(true);
  }
  if (!navigator.credentials || typeof PublicKeyCredential === "undefined") return;

  const native = {
    create: navigator.credentials.create.bind(navigator.credentials),
    get: navigator.credentials.get.bind(navigator.credentials),
  };
  if (BARE) {
    const no = () => Promise.reject(new DOMException("The request wasn't allowed.", "NotAllowedError"));
    const [create, get] = [native.create, native.get];
    native.create = (o) => (o?.publicKey ? no() : create(o));
    native.get = (o) => (o?.publicKey ? no() : get(o));
  }
  const origPost = window.postMessage.bind(window);
  // The bridge answers straight away if it's there. It may not be: on-click mode, a page
  // that loaded before the mode changed, an extension that's been updated or removed.
  const ACK_MS = 750;
  // Longer than browsers keep their own WebAuthn prompts up.
  const ANSWER_MS = 6 * 60 * 1000;

  const b64u = (b: ArrayBuffer | ArrayBufferView): string => {
    // Not ``instanceof``: a buffer made in a frame isn't one of this window's, and read that way it came out empty.
    const u = ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(b);
    let s = "";
    for (const x of u) s += String.fromCharCode(x);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  const unb64u = (s: string): ArrayBuffer => {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  };

  // A computer with no fingerprint, face or Windows Hello says it can't hold passkeys, and sites
  // then hide the button. This one can: the vault is the authenticator.
  if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === "function") {
    PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.resolve(true);
  }

  let seq = 0;
  const waiting = new Map<number, (m: Record<string, unknown>) => void>();

  window.addEventListener("message", (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const d = e.data as { __pk?: string; id?: number };
    if ((d?.__pk !== "res" && d?.__pk !== "ack") || typeof d.id !== "number") return;
    waiting.get(d.id)?.(d as Record<string, unknown>);
  });

  function ask(op: "get" | "create", options: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
      let timer: ReturnType<typeof setTimeout>;
      const finish = () => {
        clearTimeout(timer);
        waiting.delete(id);
      };
      const goNative = () => {
        finish();
        origPost({ __pk: "cancel", id }, location.origin);
        resolve({ ok: false, native: true });
      };
      signal?.addEventListener("abort", () => {
        finish();
        origPost({ __pk: "cancel", id }, location.origin);
        reject(new DOMException("Aborted", "AbortError"));
      });
      timer = setTimeout(goNative, ACK_MS);
      waiting.set(id, (m) => {
        if (m.__pk === "ack") {
          clearTimeout(timer);
          timer = setTimeout(goNative, ANSWER_MS);
          return;
        }
        finish();
        resolve(m);
      });
      origPost({ __pk: "req", id, op, options }, location.origin);
    });
  }

  function failure(res: Record<string, unknown>): DOMException {
    return new DOMException(String(res.message ?? "The request wasn't allowed."), String(res.name ?? "NotAllowedError"));
  }

  function makeCredential(id: string, response: object, results: Record<string, unknown> = {}, attachment = "platform") {
    const rawId = unb64u(id);
    const cred = Object.create(PublicKeyCredential.prototype);
    for (const [k, v] of Object.entries({ id, rawId, type: "public-key", response, authenticatorAttachment: attachment })) {
      Object.defineProperty(cred, k, { value: v, enumerable: true });
    }
    Object.defineProperty(cred, "getClientExtensionResults", { value: () => results });
    Object.defineProperty(cred, "toJSON", {
      value: () => ({ id, rawId: id, type: "public-key", authenticatorAttachment: attachment, clientExtensionResults: results, response: (response as { toJSON?: () => unknown }).toJSON?.() }),
    });
    return cred as PublicKeyCredential;
  }

  function attestation(r: Record<string, string>) {
    const obj = Object.create(AuthenticatorAttestationResponse.prototype);
    const clientDataJSON = unb64u(r.clientDataJSON);
    const attestationObject = unb64u(r.attestationObject);
    for (const [k, v] of Object.entries({ clientDataJSON, attestationObject })) Object.defineProperty(obj, k, { value: v, enumerable: true });
    Object.defineProperty(obj, "getAuthenticatorData", { value: () => unb64u(r.authenticatorData) });
    Object.defineProperty(obj, "getPublicKey", { value: () => unb64u(r.publicKey) });
    Object.defineProperty(obj, "getPublicKeyAlgorithm", { value: () => Number(r.publicKeyAlgorithm) });
    Object.defineProperty(obj, "getTransports", { value: () => ["internal"] });
    Object.defineProperty(obj, "toJSON", {
      value: () => ({ clientDataJSON: r.clientDataJSON, attestationObject: r.attestationObject, authenticatorData: r.authenticatorData, publicKey: r.publicKey, publicKeyAlgorithm: Number(r.publicKeyAlgorithm), transports: ["internal"] }),
    });
    return obj;
  }

  function assertion(r: Record<string, string>) {
    const obj = Object.create(AuthenticatorAssertionResponse.prototype);
    const vals: Record<string, unknown> = {
      clientDataJSON: unb64u(r.clientDataJSON),
      authenticatorData: unb64u(r.authenticatorData),
      signature: unb64u(r.signature),
      userHandle: r.userHandle ? unb64u(r.userHandle) : null,
    };
    for (const [k, v] of Object.entries(vals)) Object.defineProperty(obj, k, { value: v, enumerable: true });
    Object.defineProperty(obj, "toJSON", { value: () => ({ clientDataJSON: r.clientDataJSON, authenticatorData: r.authenticatorData, signature: r.signature, ...(r.userHandle ? { userHandle: r.userHandle } : {}) }) });
    return obj;
  }

  const list = (l?: readonly PublicKeyCredentialDescriptor[]) => (l ?? []).map((c) => ({ id: b64u(c.id as ArrayBuffer), type: c.type }));

  navigator.credentials.create = async function (options?: CredentialCreationOptions) {
    const pk = options?.publicKey;
    if (!pk) return native.create(options);
    const req = {
      rp: { id: pk.rp.id, name: pk.rp.name },
      user: { id: b64u(pk.user.id as ArrayBuffer), name: pk.user.name, displayName: pk.user.displayName },
      challenge: b64u(pk.challenge as ArrayBuffer),
      algs: (pk.pubKeyCredParams ?? []).map((p) => p.alg),
      exclude: list(pk.excludeCredentials),
      residentKey: pk.authenticatorSelection?.residentKey ?? (pk.authenticatorSelection?.requireResidentKey ? "required" : "discouraged"),
      userVerification: pk.authenticatorSelection?.userVerification ?? "preferred",
      attachment: pk.authenticatorSelection?.authenticatorAttachment,
      hasExtensions: !!pk.extensions && Object.keys(pk.extensions).length > 0,
    };
    const res = await ask("create", req, options?.signal ?? undefined);
    if (res.native) return native.create(options);
    if (!res.ok) throw failure(res);
    const r = res.result as Record<string, string>;
    // The one extension with an answer here: whether it can sign in without a username.
    const wants = (pk.extensions as { credProps?: boolean } | undefined)?.credProps === true;
    return makeCredential(r.credentialId, attestation(r), wants ? { credProps: { rk: req.residentKey !== "discouraged" } } : {});
  } as typeof navigator.credentials.create;

  /** The browser's own answer runs as usual, and a person can use one of ours instead from the
   *  toolbar or the menu, whichever comes first. Nothing comes back from this side unless they
   *  do, so a page can't tell from this whether there's a passkey here. With nothing listening,
   *  it's just the browser's own request. */
  function browserOrOurs(options: CredentialRequestOptions, req: unknown): Promise<Credential | null> {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const signal = options.signal ?? undefined;
      if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
      const stop = new AbortController();
      let done = false;
      const finish = (then: () => void) => {
        if (done) return;
        done = true;
        waiting.delete(id);
        origPost({ __pk: "cancel", id }, location.origin);
        then();
      };
      signal?.addEventListener("abort", () => {
        stop.abort();
        finish(() => reject(new DOMException("Aborted", "AbortError")));
      });
      waiting.set(id, (m) => {
        // Someone cancelling our window isn't an answer: the browser's request is still open.
        if (m.__pk !== "res" || !m.ok) return;
        finish(() => {
          stop.abort();
          const r = m.result as Record<string, string>;
          resolve(makeCredential(r.credentialId, assertion(r)));
        });
      });
      origPost({ __pk: "offer", id, options: req }, location.origin);
      // With none of its own there is nothing else to wait for.
      if (BARE) return;
      native.get({ ...options, signal: stop.signal }).then(
        (v) => finish(() => resolve(v)),
        (e) => finish(() => reject(e)),
      );
    });
  }

  navigator.credentials.get = async function (options?: CredentialRequestOptions) {
    const pk = options?.publicKey;
    if (!pk) return native.get(options);
    const req = {
      rpId: pk.rpId,
      challenge: b64u(pk.challenge as ArrayBuffer),
      allow: list(pk.allowCredentials),
      userVerification: pk.userVerification ?? "preferred",
    };
    // A quiet request, for a sign-in box's suggestions. Nothing shows until someone picks.
    if ((options as { mediation?: string })?.mediation === "conditional") return browserOrOurs(options!, req);
    const res = await ask("get", req, options?.signal ?? undefined);
    // Asked with no click behind it: our window won't open by itself, but it can be chosen.
    if (res.native && res.offer) return browserOrOurs(options!, req);
    if (res.native) return native.get(options);
    if (!res.ok) throw failure(res);
    const r = res.result as Record<string, string>;
    return makeCredential(r.credentialId, assertion(r));
  } as typeof navigator.credentials.get;
})();
