# Tabs between your devices: the contract

For the browser in Promptly for Windows, the Android app, and the server (`backend/app/browser_sync/`). The test vectors are in `browser-sync-vectors.json` beside this file; every client must pass them. The reference client is `frontend/src/passwords/core/tablink.ts`.

Two things travel here:

- **A tab sent** from one of a person's devices to another. Always possible, a deliberate act.
- **What is the same on their computers**: pins, tab groups, browser settings, and a list of what else is open. Off until the person turns it on, per computer. A phone only reads the list.

The server stores and passes on ciphertext. It never learns an address, a title, a group's name, or how many tabs there are.

## 1. Who you are to the server

A device is a **vault device** (`pw_devices`): the one that got its `pwd_…` token when the person connected it to Promptly Passwords. There is no other list. Its name is the one on the Devices screen of Passwords.

Every request here carries that token and nothing else:

```
Authorization: Bearer pwd_…
```

No vault session (`X-Vault-Session`), so it works while the vault is locked. A signed-in web page's token gets 403, except for renaming.

| Answer | Means |
|---|---|
| 401 | The device was removed, or signed out everywhere. Forget the tabs key, and stop asking. |
| 403 | Passwords is off on this server (or, on a `PUT /shared`, `not_sharing`). |
| 404 on any path | A server older than this. Hide the feature. |
| 429 | Wait `Retry-After` seconds. |

## 2. The key

```
tabs_key = HKDF-SHA256(ikm  = personal vault key (32 bytes),
                       salt = utf8(personal vault id),
                       info = "promptly-pw/v1/browser-tabs", L = 32)
```

The personal vault's key and id are the ones `CRYPTO_SPEC.md` section 13 uses for the older browser sync; only `info` differs. Only take a vault the device itself has confirmed as the person's own (`isOwn` in `vault.ts`), never the server's word for it.

**The device keeps `tabs_key` when the vault locks.** That is what lets a tab arrive at any time. It is made whenever the vault is opened, so an existing device has it from its next unlock on. Keep it wrapped by the system, never in plain:

- Windows: DPAPI (`hello.rs`), in the browser's own folder.
- Android: an AES key in the Keystore that does **not** ask for the person, `setUnlockedDeviceRequired(true)` where the phone has it. It wraps `tabs_key` in the app's private storage, out of backups.

It opens the records on this page and nothing else: no item, no history, no reading list. Delete it when the person signs out of Passwords on the device, when the token is refused (401), and when the vault belongs to somebody else than before.

## 3. A record

```
blob = base64url( 0x01 || 0x01 || nonce(12) || AES-256-GCM(tabs_key, nonce, pad(utf8(json)), aad) )
aad  = "PWAD" || 0x01 || lp(personal vault id) || lp("<kind>:<device>:<slot>") || lp("browser-tabs")
```

The symmetric blob, `pad` and `lp` are `CRYPTO_SPEC.md` section 3, as in `Primitives.kt` and `Format.kt`. The nonce is 12 random bytes, new for every blob. Base64url without padding.

| `kind` | `device` | `slot` | Blob at most |
|---|---|---|---|
| `sent` | the id of the device it is **for** | the record's own id | 64 KiB padded |
| `open` | the id of the device whose tabs they are | empty | 256 KiB padded |
| `shared` | empty | `tabs` or `settings` | 512 KiB padded |

Ids are lowercase UUIDs with dashes. A record that doesn't open is ignored, never shown as an error: say nothing, or "Open your vault once on this phone" when the device has no key at all.

### `sent`

```json
{ "v": 1, "from": "Kitchen PC", "at": 1766600000000,
  "tabs": [ { "url": "https://example.org/", "title": "Example" } ],
  "group": { "name": "Trip", "colour": "5" } }
```

`at` is milliseconds. `from` is the sender's name when it sent. 1 to 50 tabs, in order. `group` is there when a whole group was sent; a phone may ignore it. `colour` is `"1"` to `"6"` (clay, ochre, moss, teal, blue, plum); take anything else as `"1"`. Titles at most 512 characters, addresses 4096.

**Check every address before opening it**, though it came from the person's own device: `http` or `https` with a host, and nothing else (`isWebAddress`). Never `intent:`, `javascript:`, `file:`, `content:`.

### `open`

```json
{ "v": 1, "name": "Kitchen PC", "at": 1766600000000,
  "groups": [ { "name": "Trip", "colour": "5" } ],
  "tabs": [ { "url": "…", "title": "…", "used": 1766599990000, "pinned": true, "group": 0 } ],
  "left": 12 }
```

`used`: when it was last looked at. `group`: an index into `groups`. `left`: how many didn't fit. Prefer the server's name for the device; `name` is for when there is none.

### `shared`

Between computers only. A phone doesn't read or write it. Its format is in `app/shell/src-tauri/src/web/sync/`.

## 4. Endpoints

All under `/api/browser-sync`.

**`PUT /me`** `{ "kind": "phone", "install": "0123456789ab" }` → 204
This device can be sent tabs. Say it when the key is first made, and again when `install` changes. `install` is the 12 hex characters the phone puts in the user agent when it registers for notifications (`/api/notifications/native`), so the server can wake that phone and no other. Leave it out when notifications are off. (`shares` is for computers.)

**`GET /?since=<rev>`** → everything at once

```json
{ "rev": 41, "me": "<this device's id>",
  "devices": [ { "id": "…", "name": "Kitchen PC", "platform": "chromium", "kind": "computer",
                 "ready": true, "shares": true, "last_seen_at": "…", "current": false } ],
  "sent": [ { "id": "…", "blob": "…", "created_at": "…" } ], "more": false,
  "shared": [ { "part": "tabs", "rev": 40, "blob": "…" } ], "parts": { "tabs": 40 } }
```

A phone passes a very large `since` (`9007199254740991`) to leave the shared parts out. `sent` is what waits for this device, 25 at a time; `more` says others wait behind them. `kind` is `computer`, `phone` or `browser` (one that only has the Passwords extension). `ready: false` can't be sent to this way.

**`POST /sent`** `{ "id": "<new uuid>", "target": "<device id>", "blob": "…" }` → `{ "rev", "before" }`
The same `id` again is fine, so a send with no answer is simply repeated. 404: that device is gone. 409 `older_device`: not `ready`. 409 otherwise: too many are waiting there (100 for a device, 300 in all).

**`DELETE /sent/{id}`** → 204
"I have it." Only the device it was for. Send it **after** the tab is safely shown or stored.

**`GET /open`** → `{ "rev", "open": [ { "device", "blob", "updated_at" } ] }`
Tabs open on the person's other computers that keep in step. Ask when the person looks, not before.

**`PATCH /devices/{id}`** `{ "name": "Study" }` → 204. Also with a signed-in page's token.
Removing a device is `DELETE /api/passwords/devices/{id}`; a device may remove itself, others need the person signed in to Promptly.

For computers: `PUT /open`, `PUT /shared/{part}` `{ "base", "blob" }` (409 `moved_on` if somebody wrote since `base`; look, merge, try again), `DELETE /mine`.

Sent tabs nobody collected go after 30 days. So do open lists of a device that has said nothing for as long.

## 5. Being told

**A phone** gets a push when a tab is sent to it, category `sent_tab`:

```json
{ "title": "A tab from Kitchen PC", "body": "Tap to open it.", "category": "sent_tab",
  "tag": "sent-tab-<id>", "kind": "sent_tab", "id": "<record id>" }
```

It holds no address and no title of a page, since this server writes it. What to do with it:

1. Fetch `GET /`, open the record with `id` with the tabs key, and check the address.
2. Show the notification. The phone may put the page's title in it, as it has just opened it itself. On a locked screen show only "A tab from Kitchen PC" (`VISIBILITY_PRIVATE`).
3. Keep the tab in the app's private storage, encrypted like the key, until it is opened or put away. Then `DELETE /sent/{id}`.
4. No key yet: show it as it came. Tapping opens Promptly, which asks for the vault, makes the key, and opens the tab.

The push can be lost or late. So also look when the browser part of the app opens, and in the existing 30-minute round. The older way (`/api/passwords/browser-sync/sent`) stays for browsers with the extension.

**Anything that stays open** can listen on `/api/passwords/live`: first message `{ "token": "pwd_…", "tabs": true }`, no session. It hears `{ "t": "hello", "tabs": <rev> }`, then `{ "t": "tabs", "rev": <rev> }` whenever something changed, and a ping every 25 seconds. A phone should only do this while its browser is on screen.

**Remember the ids of tabs you have taken for 31 days**, and pass over one you have seen. Otherwise a dishonest server could make the same tab arrive twice.

## 6. What a phone has to do, in order

1. At every unlock: make `tabs_key`, store it wrapped. If it is new, `PUT /me`.
2. On a push, and when the browser opens: `GET /`, take `sent`, thank for each.
3. "Send to…": `GET /`, list `devices` without `current`, with `ready`; seal a `sent` record **for the target's id**; `POST /sent`. Offline: keep it, sealed, and repeat with the same id.
4. "On my other devices": `GET /open`, one heading per device, newest first, `updated_at` as "2 hours ago".
5. On signing out, on 401, on another person's vault: delete the key and everything stored.

## 7. What a dishonest server could do

The server, or whoever runs or breaks into it, holds the blobs, the device list and the times.

**It can't:**

- Read an address, a title or a group's name, or tell how many tabs a record holds. It would need the vault's key, which it never has.
- Make a tab of its own arrive, or change one. AES-GCM fails without the key.
- Give a tab to another device than the sender chose, pass one kind off as another, or put one person's under another's. Kind, device, slot and vault are part of what is authenticated.
- **Swap a device's key.** No device has a public key here, so there is nothing to swap: all of a person's devices derive the same key from their vault. A device the server invents gets the blobs and can't open them. How a real device gets the vault's key is the vault's own matter (`SECURITY.md`), and not changed by this.
- Bring back tabs by serving an old shared copy. Computers merge what they get with what they know, and an old copy holds nothing new.

**It can:**

- Withhold or delete records, or say a device is gone. Tabs then don't arrive.
- Give a tab again. Devices remember what they took, for longer than a sent tab lives.
- Serve an old `open` list. It carries its own time inside, which is shown.
- Lie about a device's **name**, so that a person picks the wrong one of *their own* devices. A device that doesn't have the vault's key still can't open it.
- See which device sends to which and when, rough sizes (powers of two from 256 bytes), and when somebody's pins, groups or open tabs change.

**A device that was stolen or removed.** The server refuses its token at once. Until then, somebody who can use the unlocked Windows account or phone can get at the tabs key and so read tabs waiting for it, even with the vault locked: that is the price of tabs arriving while it is locked. They can't get at anything in the vault with it. A removed device that kept the key *and* gets blobs from a dishonest server could go on reading tabs until the vault's owner starts a new vault; the same holds for the vault's own keys.

**Google's push service** carries the notification encrypted for the phone. It learns that something came, not from whom.
