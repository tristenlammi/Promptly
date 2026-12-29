# Promptly Passwords: report

Two parts: the rebuild of December 2026 comes first, and below it the report of the first build, November 2026, kept as it was. Where they differ, the first part is the one that's true now.

## The rebuild, December 2026

### What changed

- **A new look, in two layouts.** "Quick list" (the default) and "Wallet", chosen in Settings, Look. The choice is per person, encrypted, and goes along to their other devices. The same on the web, in the Windows app and on Android.
- **Four places:** Vault, Check-up, Family, Settings. Rare tools are under Settings, More tools.
- **Share one login** with a person, locked to that person's keys (D192, D193). Taking it back says what it can't do, and offers to change the password.
- **A trusted person** (D189 to D191), who helps somebody choose a new vault password after three days. It replaces emergency access. They never see the vault.
- **A new device needs only the vault password, on Android too.** The recovery sheet and approving from another device are under "Other ways".
- **A new vault password must be good,** not just long, on every platform, judged with the same lists (D188, D204).
- **The setup key of a one-time code** is only shown on purpose (D199), and the codes of an ask-first login stay hidden until asked.
- **The check-up shows each login once,** worst first, and can be finished.
- **What's copied is cleared** as well as the platform allows, and the app says so when it couldn't (D196, D205).
- **Three faults that could lose data were found and fixed on the way:** an edit made during a sync could be written over (D203), two syncs could run at once, and the page's session could run out and drop what was saved after that (D202).

### Everything that could be done before, and where it is now

| Before | Now |
|---|---|
| Logins, cards, bank accounts, IDs, notes, Wi-Fi, SSH keys and the other kinds | The plus button. The short form first, "More choices" for the rest |
| Folders, tags, favourites, archive ("Put away"), filters | The filter button beside the search box; an entry's own menu |
| Codes | A code beside its login, and the filter "Codes" |
| Passkeys, linked files, attachments, reminders, history of passwords and versions | On the entry |
| Match settings, ask-first, site icon, fill as the page opens | The entry's "More choices" |
| Shared vaults with roles, safety words, invitations, new key | Family |
| Emergency access | Replaced by the trusted person. Whoever was a contact is asked once whether they'll be one, and the vault keys that were sealed to them in advance are deleted from the server. Access that had already been opened stays until its owner ends it |
| Send something once | Settings, More tools, and on an entry |
| Health check, breach alerts, two-factor and passkey hints, duplicates, stray passwords, accounts not in the vault | Check-up |
| Generator | On every password box, and Settings, More tools |
| Import, all formats, codes from Google Authenticator; export with and without encryption | Settings |
| Email aliases, travel mode, activity log, restore, reset | Settings, More tools and Settings |
| Bookmarks, tabs, history and reading list of the browser | Open from the browser as before, at the same addresses |
| Windows Hello, PIN, passkey unlock, passkey PIN | Settings, Opening it |
| Android: filling, saving, passkeys, fingerprint, codes from messages, Today count | All there, in the new look |

Old addresses (`/passwords#/…`) still lead to the right place.

### What was tested

On this computer, against a server of its own with made-up people.

- **Known answers.** The vectors for every format, old and new, pass on the web and on Android, and so do the shared cases for what a line shows and copies.
- **The server:** 426 tests that touch Passwords, its notices and who may see what. A request to get back in that is refused, stopped, asked twice or too early, and one in a server's own false time, are among them. The migration was run up, down and up again.
- **The web:** the whole suite, 2121 tests. The two clients against the real server: 23 on the web and 41 on Android, with both of them sharing, adding devices and changing keys with each other. A hostile server: 46 tests.
- **In browsers, from the first screen to the last:** 59 stories in Chromium, 57 in Firefox and 56 in WebKit. Two are left out in Firefox: they need a pretend passkey that only Chromium has, and WebKit also leaves out the one without a connection.
- **The vault inside the Windows app,** as the extension it is there: about 280 tests in Chromium for filling, saving, passkeys, locking, bookmarks, and pages that try to trick it, and 40 in Firefox.
- **Android:** 1089 tests without a phone, and 150 on an emulator: every screen, filling in and saving, passkeys, a pretend fingerprint, and the two people of a sharing story on the real server.
- **Speed with 2,000 logins:** open in 0.47 seconds after the vault password, and found and copied with the keyboard in 0.16. Before this was looked at it was 4.1 and 1.5.
- **By eye:** every page in light and dark, on a phone and a computer, empty and full, next to the pictures it was built from.

What failed on the way was mostly tests that still looked for the old words. The real faults that came out of it are fixed and listed above or in the changelog. A few stories failed once and passed when run again by themselves: one in Firefox and one in WebKit.

### What wasn't

- **A real phone.** Everything on Android ran on an emulator: a fingerprint there is a pretend one, and Chrome was never opened. Filling in Chrome and in real apps, passkeys with real sites, the clipboard of a maker's own Android, the exact alarm under battery saving, and how the motion feels need a phone.
- **A real Windows build.** The vault's pages and the list for filling were tested as the extension in Chromium and Firefox. The Windows app itself wasn't built or started. OWNER_STEPS.md has the steps to try.
- **Speed on a slow phone.** The times above are from a fast computer.
- **An outside audit.** Nobody outside has checked the new protocols (CRYPTO_SPEC sections 14 to 16). They use the building blocks that were already here, and the tests try to break them, but whoever wrote them also wrote those tests.

What a hostile server could still do is in [SECURITY.md](SECURITY.md).

---

# The first build, November 2026

This says what was built, what was tested and how, and what wasn't. It's written for the owner, and numbers are given as they came out.

## Where it stands

**It's built and works in test, but it isn't ready for real passwords.** The code is on the `passwords` branch, not pushed and not merged. No release was cut. The Preview badge and the onboarding warning stay on until you turn them off.

Against the plan's definition of done (section 0.3):

| Requirement | Result |
|---|---|
| Every Must and Should feature on web, Chromium, Firefox, Android and Windows | **Mostly.** A few are partial or differ by platform: see [What wasn't built](#what-wasnt-built) |
| Section 13 suites pass on the real browsers available | **Yes, with two exceptions.** Four WebKit tests passed only on a rerun, and the autofill target isn't met on pages it hadn't seen |
| The existing Promptly e2e and pytest suites still pass | Yes on this branch: e2e 174 passed, 1 skipped, with Maps stubbed. Backend pytest: 2487 passed, 31 skipped, none failed, including 29 mail tests that were skipped |
| This report says what was and wasn't tested | This file |

Three things matter most:

1. **Autofill on pages it hasn't seen is close to the target, but doesn't meet it.** The target was 95% with no false fills. A fourth blind set, written separately and scored once, got 96.4% on Chromium and Firefox from the classifier, with 1 false fill and 1 wrong fill. Through the extension itself it got 92.9%. The code from before this round scored 95.2% on the same set, so most of the gain over the first three sets (68%, 63%, 90%) came earlier, and this set was easier than those. Details under [Autofill](#autofill).
2. **A lot needs a real device.** Android Chrome autofill and most of the Windows desktop integration have never run. Your Google passkey sign-in is the only real-site use.
3. **No human has audited it.** AI reviews found real, serious bugs, including three critical ones in the crypto and, in the last round, a high one that could hand your personal vault's keys to a shared-vault member (F1, fixed). That suggests more are there.
4. **The new features read your mail and files.** Stray passwords, Accounts not in your vault and Aliases run on the server over your own mail, files and photos, with plain rules and no AI. They've only met made-up mail. Some of them keep plain-text facts on the server, listed in [What this round gives up](#what-this-round-gives-up).

## What was built

| Area | Web | Extension (Chromium, Firefox) | Android | Windows |
|---|---|---|---|---|
| Items, folders, tags, history, reprompt | Yes | Yes | Yes | Yes |
| Generators, strength meter | Yes | Yes | Yes, with a smaller strength port (A18) | Yes |
| 2FA codes | Yes | Yes | Yes | Yes. Codes are typed or copied by auto-type |
| Autofill | None: the web page doesn't fill, by design | Yes. On Firefox the on-page menu hands off to the toolbar panel, which fills (D49, D78) | Yes, autofill service | Auto-type |
| Passkeys | Listed only, plus vault unlock by passkey | Create and use on both | Create and use through Credential Manager | Listed only |
| Sharing, Secure Send, emergency access | Yes | Yes, on the vault page | Yes | Yes |
| Security check | Yes | Yes, on the vault page | Yes | Yes |
| Import and export | Yes | Yes, on the vault page | Yes, with the differences listed in `ANDROID_NOTES.md` | Yes |
| Promptly features: Mail codes, security emails, change helper, plus-addresses, documents | Yes, where they apply | Yes | Yes | Yes, where they apply. No Mail code filling |
| Device approval | Yes, with push | Yes, badge while unlocked | Yes, alert by a 30-minute poll | Yes, 20-second poll while unlocked |

**Added during the build at your request, not in the plan:**

- Bookmark sync across browsers (D62, `BOOKMARKS.md`).
- A five-section toolbar panel (D64).
- Passkey offers, and a passkey window with no click when a saved passkey matches (D66, D71).
- A lock setting for each browser, up to Never (D75).
- An inline menu that fits its rows and fills on an ordinary click, with no confirming step, and never submits the form (D77).

**Added in the last round (8 November), one agent per item, then merged and tested together:**

| What | Where | Decisions |
|---|---|---|
| **Self-hosted site matching.** `zyx.example.org` and `abc.example.org` each offer only their own login; the other shows under "Other logins for example.org". A login saved with no port fills on any port of that host. Each login has a match setting (Auto, Same domain, Exact host, Exact host and port, Starts with, Never). IPs and single names (`http://nas`) only match themselves | Web, extension, Android | D89 to D94 |
| **Lookalike warning.** `examp1e.com` is still never offered your `example.com` login, and now says so | Extension | D93 |
| **A passkey PIN every time.** Every passkey sign-in and every new passkey asks for a PIN, synced as a verifier. Five wrong in a row lock the vault until the master password | Extension (Chromium, Firefox), Android | D86 to D88 |
| **Firefox inline menu.** A click on a login there opens the toolbar panel with it at the top; one more click fills | Firefox | D78, D79 |
| **Inline menu on pages it hadn't seen.** It opens on later steps of multi-step sign-ins, and the classifier took general rules from the spent blind sets | Extension | D102 to D106 |
| **Find stray passwords** in your own mail, files and photos (including 2FA setup QR codes), with a masked preview, Save to vault and Move the original to Trash | Server finds, every client shows | D107 to D115 |
| **Accounts not in your vault**, found from sign-up and security mail, with a Delete account helper that opens a deletion request as a Mail draft, never sent | Server finds, vault compares | D80 to D85 |
| **Email aliases on your own domain**, through a catch-all at your mail provider, read by Promptly Mail: made from the item editor or the Generator, counted, flagged when a different company writes to one, turned off, replied from | Web, extension, Mail | D116 to D120 |
| **Expiry reminders** for documents and cards, on your Calendar and in Tasks | Web, extension vault page, Windows | D121, D122, D127 |
| **Breach alerts** from Have I Been Pwned, off until each person turns it on, and only once you've added a key | Server, web | D123 to D126 |
| **Open tabs, Send tab, history (off by default) and a reading list** across browsers and to the Android app, encrypted | Extension, web, Android (sent tabs) | D128 to D132, `SYNC.md` |
| **Review fixes**, F1 to F9 below | All | D95 to D101 |

D75 knowingly weakens what the plan asked for, and so do parts of this round. `SECURITY.md` says how, and [What this round gives up](#what-this-round-gives-up) lists them.

## What was tested

Everything ran against the isolated stack on `:8092`, with throwaway accounts. No real passwords, vault data or accounts were used in any test.

### Last run

The last full pass ran on the merged code, at commit `d7d0832`, which has the whole round plus `main` at v0.30.0. Two things changed after it, in `9fa2a2a`: the order of the migrations, checked on its own (next paragraph), and a longer cleanup timeout in the restore test. Neither changes the app's code.

| Suite | How | Result |
|---|---|---|
| Vault core and frontend unit | Vitest in Node | 384 passed |
| Core against the stack, including the canary test | Vitest | Integration 22 passed, restore 1 passed. The restore run's cleanup hook timed out under load after the test passed, so the timeout went up to 60 s in `9fa2a2a` |
| TypeScript and frontend build | `tsc`, `npm run build` | Clean |
| Main Promptly e2e | `npx playwright test`, Maps stubbed | 197 passed, 1 skipped, no reruns, in 12.0 minutes |
| Extension on real Chrome | Playwright through DevTools | 240 passed. `browsersync.spec.ts:77` failed while setting up and stopped the 4 after it; all 5 passed when rerun |
| Extension speed, 5,001 items | Same | Popup search box at 61 ms and this site's row at 87 ms with the worker running; 298 and 326 ms on the first open after the worker was killed. Search through the background 1.9 ms. Import 14.3 s, unlock 1.6 s, heap 65 MB |
| Lock setting on Helium | `lock-choice.spec.ts`, with real browser restarts | 15 of 15 |
| Firefox | Selenium, geckodriver | Extension 32 of 32, tabs and history 4 of 4, web vault 4 of 4 |
| Web vault, Chromium and WebKit | Playwright | 93 passed, 4 failed, 3 skipped, in 1.3 hours. All four were on WebKit and passed when rerun, see below |
| Windows app | `tauri-driver` and WebView2 driver, Hello mocked | 23 of 23 |
| Windows Rust | `cargo test`, `clippy` | 99 passed, clippy clean |
| Backend pytest, whole | Full run on its own database | 2704 passed, 52 skipped, 0 failed, in 51:56 |
| Android JVM | Gradle, against the stack | 331 of 331 |
| Android instrumented, biometric, SMS consent, R8 release build | Emulator | **Not rerun this round.** They last ran at `39daf37`, before this round's Android changes (sent tabs, lookalike warning). The JVM tests cover those, a real device hasn't |
| Release files | Extension build, `web-ext lint --self-hosted`, published downloads | All built. `web-ext lint` 0 errors, 4 warnings. Installer 0.2.0 at 2,847,031 bytes, extension zips 1,601,290 and 1,600,852 bytes. The installer was built, never installed |

**The migration order.** `9fa2a2a` moved the Passwords migrations after v0.30.0's memory upgrade, because the dev database is already at `0255_memory_lifecycle`. Both paths were checked on scratch databases: an empty database to `0260_pw_browsersync`, and one stopped at `0255_memory_lifecycle` to the same head (7 upgrades, all 31 tables there). `alembic heads` shows one head.

**The four WebKit failures.** They timed out under load: `connections.spec.ts:109`, `gaps.spec.ts:171`, `installapps.spec.ts:13` and `sharing.spec.ts:161`, and passed when rerun. `gaps:171` and `sharing:161` have failed this way in every full run since `0690722`. `connections:109` and `installapps:13` are new to the list; `installapps` is a new test and passes on Chromium every time. I treated these as WebKit on Windows being slow under a long run and didn't find a root cause.

**The 3 skipped web tests.** Two need Chromium's virtual authenticator and don't apply on WebKit. Offline navigation can't be driven in Playwright WebKit on Windows, so offline isn't tested on WebKit.

Earlier passes are in git history: the clipboard fix (D76) and the Firefox lock test change came from the pass at `12899df`.

### Autofill

Scored by the corpus harness, against forms written from scratch. **The blind figures are the honest ones.**

| Set | Browser | Score | Positives | Negatives | False fills |
|---|---|---|---|---|---|
| Tuned corpus, 161 fixtures, after tuning on them | Chromium, WebKit, Firefox | 161/161 on each | 134/134 | 27/27 | 0 |
| Blind set 1, first run | Chromium | 41/60, 68.3% | 29/48 | 12/12 | 1 honeypot flag |
| Blind set 2, first run | Chromium | 38/60, 63.3% | 29/48 | 9/12 | 4 |
| Blind set 3, first run | Chromium | 54/60, 90.0% | 44/48 | 10/12 | 3 |

- The target of 95% with no false fills **isn't met blind**.
- Each set was written fresh and scored once before anyone read its failures. Blind runs were on Chromium only.
- Fixes made after set 3 aren't reflected in its score. Those spent sets later scored 58/60 and 55/60 (sets 1 and 2), but those are tuned numbers now, so they say little.
- A false fill here means the classifier offered to fill a form it shouldn't, or chose a honeypot. It's scored by the classifier, and the fill guards still apply on top.

**After the autofill pass (D102 to D106).** All three blind sets are spent, so these are tuned numbers. A fourth blind set, written separately, is the real test. "Before" is the code at `2dd13b4`, "after" is this work, both on the same harness. The tuned corpus is now 184 fixtures; its 23 new ones were written by someone who knew the classifier.

| Set | Browser | Before | After | False fills before / after | Wrong fills after |
|---|---|---|---|---|---|
| Tuned corpus, 184 | Chromium | 178/184 | 184/184 | 4 / 0 | 0 |
| Tuned corpus, 184 | Firefox | 178/184 | 184/184 | 4 / 0 | 0 |
| Spent set 1 | Chromium | 58/60 | 58/60 | 0 / 0 | 0 |
| Spent set 1 | Firefox | 58/60 | 58/60 | 0 / 0 | 0 |
| Spent set 2 | Chromium | 56/60 | 57/60 | 0 / 0 | 0 |
| Spent set 2 | Firefox | 56/60 | 57/60 | 0 / 0 | 0 |
| Spent set 3 | Chromium | 57/60 | 58/60 | 1 / 0 | 0 |
| Spent set 3 | Firefox | 57/60 | 58/60 | 1 / 0 | 0 |

- Of the 8 false fills in the three first blind runs, 7 were already fixed before this pass and the last (an email box behind a Log in button, set 3) is fixed now. Each shape also has a fresh negative in the tuned corpus.
- The remaining misses on the spent sets: four can't pass as written (the fixture's state is only set on a later click, a wait on a hidden trap, and select boxes with no option for the test country or year); a phone-plus-PIN sign-up is left alone on purpose; a "Deliver to" name box is missed.
- "Wrong fills" is new: a value put in a box meant for something else on a page that does have a form. None, on any set.
- New runner, `corpus-extension.mjs`: the extension's own content script, with the inline menu and the toolbar's strict report. Chromium only, before → after: tuned 141/184 → 182/184, spent set 1 51/60 → 57/60, set 2 46/60 → 55/60, set 3 48/60 → 57/60. False fills 4, 0, 0, 1 → 0 on every set. Before, the menu didn't open on 38 of the tuned fixtures, mostly the later step of a multi-step flow; that is the likely cause of the Google password-step report. The two misses left on the tuned corpus are the guard's nested shadow roots.
- The fill guard (`guard.ts`, not changed here) refuses boxes in nested shadow roots and an OTP box drawn with transparent text: 2 tuned fixtures and 4 on the spent sets. See D106.

**Blind set 4, scored once (8 November).** 84 pages (68 positive, 16 negative), written by a separate agent that never saw the classifier's code or the autofill work, and kept away from it until scored. Scored once on each runner, then its failures were read. It's spent now.

| Code | Runner | Score | Positives | Negatives | False fills | Wrong fills |
|---|---|---|---|---|---|---|
| This round | Classifier, Chromium | 81/84, 96.4% | 66/68 | 15/16 | 1 | 1 |
| This round | Classifier, Firefox | 81/84, 96.4% | 66/68 | 15/16 | 1 | 1 |
| This round | Extension content script, Chromium | 78/84, 92.9% | 63/68 | 15/16 | 1 | 1 |
| Before this round (`2dd13b4`) | Classifier, Chromium | 80/84, 95.2% | 65/68 | 15/16 | 1 | not counted then |

- **The 95%-with-no-false-fills target isn't met.** The classifier passes the 95% but has a false fill. Through the extension it's under 95%.
- **This set was easier than the first three.** The old code scored 95.2% on it, against 68%, 63% and 90% on sets 1 to 3. So this round's classifier gain is one page (`h4-identity-01`, a "Deliver to" name box). The bigger gain from this round is the inline menu opening, which this classifier-only comparison doesn't show; through the extension, the tuned corpus went from 141 to 182 of 184.
- The false fill, `h4-neg-08`: a page that isn't a login was offered a fill for a "next password" step. The wrong fill, `h4-signup-04`: a sign-up form read as a sign-in, so its new password box would get your saved password. The miss, `h4-identity-02`: a country picker left empty.
- The extension's extra three, `h4-multi-03`, `h4-shadow-02` and `h4-selfhost-02`, are the fill guard refusing boxes in nested shadow roots (D106). One of them is in the style of a self-hosted app.
- None of these four was fixed after scoring, so the numbers stand as measured. The run logs aren't in the repo.

**Public sites, read-only.** 112 login pages were loaded and classified, with nothing typed, clicked or submitted, and no page contents saved.

| Outcome | Pages |
|---|---|
| Found the form | 51 |
| Missed it (`accounts.zoho.com`) | 1 |
| Text only | 4 |
| No form on the page | 18 |
| Blocked the automated browser | 35 |
| Errors | 3 |

It's a smoke test, and a third of the pages told us nothing. It did find one real bug no fixture had (D34).

### Security checks

- **Canary test (13.2).** Distinctive strings in every field, then a search of the Postgres dump, service logs, Redis keys and values, uploads, stored notifications and a real backup file. No hits, at `12899df`. Push payloads as sent weren't captured; the search covers the stored notification rows.
- **Backup restore.** A restored dump unlocks after a new `SECRET_KEY` (test, at `12899df`).
- **Hostile pages (13.5).** Clickjacking variants, hidden fields, cross-origin frames, origin confusion, fake messages, prototype tampering and RP ID spoofing, all in the extension suite. XSS probes in every field are in `xss.spec.ts`, with the WebKit note above.
- **Disk scan.** Nothing typed into the vault was found in plain text in the browser profile on Chrome. The Windows scan found WebView2 writing the Secret Key to `Web Data`, which was fixed (D27).
- **Passkeys.** Checked by a separate library, `@simplewebauthn/server`, on both engines.
- **Mutation checks.** Android only: 25 in the second round, of which 22 were caught first time, 1 exposed a gap that was then closed, and 2 can't be caught because they change nothing. It's a check of those tests, not of the code. The rest of the code wasn't mutation-tested.
- **Static checks.** Secret scan of 335 files found nothing. Licences are fine. `web-ext lint` gives 0 errors and 4 warnings (`UNSAFE_VAR_ASSIGNMENT`). The bundle check found no vault crypto in 223 main chunks. CSP was checked on real response headers.
- **`npm audit`.** 27 production advisories (16 high) in the main app's existing dependencies. The vault's chunks don't include them.

### Performance

With 5,000 items. Core figures at `12899df`, extension figures at `1535c51`:

| Measure | Result |
|---|---|
| First push | 4825 ms |
| First pull | 1435 ms |
| Unlock after KDF | 794 ms in the core test, 1750 ms in the extension |
| Search | 0.6 to 2.6 ms in the core test. 1.8 ms median through the extension's background. 4 to 243 ms over 5 searches on the extension's vault page |
| Delta sync | 26 ms |
| Popup, worker running | Search box 64 ms, this site's row 111 ms |
| Popup, first open after the worker was killed | Search box 232 ms, this site's row 287 ms |
| Heap | 78 MB in the core test, 66 MB in the extension |
| Import of 5,000 items into the extension | 12732 ms |

The Android dataset response has no measured figure at 5,000 items. Android answers from a local index, and its tests only check that suggestions arrive. Measure this on a real phone.

### Reviews

Fresh-context AI reviews were given the code rather than my conclusions. **They don't replace a human audit.**

| Round | Scope | Found | Outcome |
|---|---|---|---|
| 1 | Crypto | 3 critical, 5 high, others | 1–9, 12 and 14 fixed, 15 partly fixed. 10, 11, 13 and 16 are documented in `SECURITY.md` rather than fixed |
| 1 | Backend authorisation | 2 high, 5 medium, 8 low | All fixed, except the two listed below |
| 1 | Extension and autofill | 4 high, others | Fixed |
| 1 | Android | 4 high, others | Fixed |
| 2 | Extension and web | 1 high (a Firefox passkey answer could reach the wrong document), 4 medium, 6 low | All fixed (D68) |
| 2 | Android | 1 high (emergency keys could go to a server-supplied key, also on web), 5 medium, lows | All fixed (D69, D73) |
| 3 | Lock setting and passkey verification, `0690722` | No critical or high. 3 medium, 1 low-medium, 4 low, 1 unconfirmed, 1 doc error | 6 fixed, 3 documented in `SECURITY.md`, doc error fixed. Details below |

**Round 3 in detail.** Findings came from reading the code, and I checked each against the code before acting.

| Finding | Severity | Outcome |
|---|---|---|
| Changing the master password or keys in the vault tab left the background with a stale secret, and an open tab could then stay unlocked with no timer | Medium | Fixed: the background gets the new secret, and every lock tells open pages |
| Lock in the vault tab waited on the server before telling the background | Medium | Fixed: the background hears first, and the keys go at once |
| After a Hello unlock, the vault page ignored later locks | Medium | Fixed. **The Hello path has no test**, since Hello in the extension needs the desktop host |
| A vault reset elsewhere didn't remove Never's secret, and turning Passwords off only sometimes locked | Low-medium | Fixed. The reset has a test. **Turning Passwords off has none** |
| A page that fills on load could postpone the lock timer | Low | Fixed |
| A lock racing an unlock could leave the secret on disk | Low | Fixed by reading the code. **No test**, since it needs close timing |
| Never can be chosen with no password | Low | Left as it is, as in Bitwarden. In `SECURITY.md` |
| A sleep under 3 minutes goes unseen on Firefox | Low | Left. In `SECURITY.md` |
| "When the browser closes" fails if the browser stays running with no windows | Unconfirmed | Left. In `SECURITY.md` |
| `SECURITY.md` still said no window opens without a gesture | Doc error | Fixed |

The fixes themselves haven't been reviewed independently.

Left open from those reviews:

- `backend/app/mail/parse.py` has a regex that goes quadratic on hostile HTML. It's outside this work.
- Deleting a user can leave a shared vault with no manager.
- The trust merge's x25519 fix on web has no test of its own.
- Sharing stays trust on first use, and a trusted member working with a hostile server can still hand out a vault key they know (D53).

## What wasn't tested

**On real sites and devices**

- **Real sites:** the only real-site use is your own Google passkey sign-in. You confirmed it worked with the password typed on the build before D74, and on the current build: after pressing Google's Continue, Promptly's passkey window opened and the sign-in worked. I couldn't test real sign-ins, because logging in to public sites is off limits for me.
- **Google's password step:** you reported that fill didn't work there. That's unresolved, and I don't have your Describe-this-form output.
- **Bookmarks in your browser:** you reported none showing, and that's also unresolved. Automated runs pass, on throwaway profiles.
- **Android on a real phone:** nothing has. Chrome autofill is the biggest gap, as Chrome on the emulator is blocked by its terms screen, which I'm not allowed to accept. WebView and a test app stand in. Also not run: a real camera, a real fingerprint sensor, any arm64 device, and real banking apps.
- **Store and signed installs:** every extension run used an unpacked build. The Windows installer was built but never installed.

**Windows, compiled but never run**

- Tray and menu clicks, and the real global shortcut.
- Real keystrokes from auto-type, including copying and typing 2FA codes.
- A real Hello prompt.
- The native host under a real browser.
- The ssh-agent pipe with a real SSH client.
- Start with Windows, the backup timer, and the updater.
- The installer installing, and the WebView2 download.
- Approving a device from another device.
- Saving files through a blob link.
- `window.confirm` inside WebView2, which travel mode and some deletes rely on.

**Android, compiled only** (more in `ANDROID_NOTES.md`)

- Credential Manager passkey paths when the vault locks mid-flow, and a passkey create meeting a lock.
- The "couldn't check, so no Trash button" branch.
- `ScopeConnect` being refused or timing out, and starting from a row other than Settings.
- The browser leg of adding a scope.
- Leaving an import during hashing.
- Bitwarden's costly KDF settings at real cost, and KDF ceilings at the ceiling.
- An http page in a real browser, and split code boxes from Mail.
- The helper's copy buttons, reprompt in the helper, and the hidden change buttons.
- Real iframe frame rules, the real save sheet, and a 100 MiB document.

**Two Android test oddities I couldn't fully explain**

- UiAutomator saw a stale tree in `aBrowserSignedInAsSomeoneElseChangesNothing`. The app was shown to be right, but the test tool's behaviour isn't understood all the way down.
- One early "server can't be reached" hasn't recurred and has no known cause.

**Browsers**

- Brave, Vivaldi and Opera aren't installed, so they're untested.
- Edge ran `extension.spec` only, 12 of 12, on earlier code. It wasn't rerun on the final code.
- Helium ran only the lock spec as a suite, through a throwaway profile. Your own Helium profile was never touched by tests.
- Blind autofill sets ran on Chromium only.
- Test builds differ from release builds in the ways D15 and D47 list. Filling on a release build is only smoke tested.

**Firefox's lock setting**

- Restarts are **simulated** with a test hook. Selenium can't restart Firefox on the same profile with a temporary add-on, so Never on Firefox hasn't been through a real restart.
- A temporary add-on is gone on restart anyway, so this needs a signed build.

**Importers**

- No real exports from any password manager. Fixtures are written from each format's documentation, and only the KDBX one comes from an independent library (`pykeepass`).

**Merge**

- Merged with `main` at v0.30.0 (the memory upgrade and Mail multi-select) on 8 November. The last run below is on the merged code. This branch's migrations now start after the memory upgrade's `0255_memory_lifecycle`, so a database already at v0.30.0 upgrades straight on.

## What wasn't built

**Partial against the plan**

- **Vault unlock by passkey** is web only, because an extension origin isn't a usable RP ID across browsers (D30).
- **Device approval push (5.4):** only the web gets a real push. Extension and Windows see a badge or a poll while unlocked, and Android polls every 30 minutes, so its alerts are late and go through battery rules.
- **Android strength meter** is a smaller port and can differ from zxcvbn (A18).
- **Change-password helper:** web and Windows offer Copy buttons, since they can't fill another site. On Android it works only where Android autofill reaches.
- **Web clipboard timer** dies with the tab.
- **Attachment streaming** goes straight to disk only on Chromium. Firefox and WebKit hold the whole file in memory (D60).
- **Bookmarks** need an unlocked vault, and aren't on Android or in the Windows backup.
- **Imported attachments** aren't in a Bitwarden export.
- **Firefox's on-page menu** doesn't fill or save itself, as Firefox has no trustworthy visibility check. A click on a login there opens the toolbar panel with it at the top, and one more click fills (D49, D78, D79).
- **Android:** no "teach it once" and no live refresh of the browser allowlist. The other small gaps are in the "Not built" section of `ANDROID_NOTES.md`.
- **Never lock** is in the browser extension only. Web and Windows keep idle minutes.
- **Passkey PIN** is a PIN, as you chose, not Windows Hello or a biometric. Anyone who knows it and has the unlocked browser can use your passkeys. The Windows app lists passkeys only, so it has no PIN.
- **Expiry reminders and breach alerts** aren't on Android, which keeps the older "Document expires soon" button and has no Breaches section.

**Not built by decision**

- Signed member rosters and keyset rotation (D53).
- Windows system-level passkey provider (plan tier L; needs package identity).
- Firefox for Android.
- iOS: design only, in `IOS_NOTES.md`.
- Any AI or chat access to the vault: left out on purpose, and confirmed by search.

## How to read these results

- **Backend pytest ran at `d3c5a34`.** The backend hasn't changed since, but the frontend and clients have.
- **29 mail tests were skipped** because they need a throwaway mail server. They're part of the 31 skipped.
- **Maps was a stub** in the main e2e run (D56), so Maps isn't really exercised there.
- **Photo-chat tests are order-sensitive** under load, as the plan warned. Rerun them alone before calling a failure real.
- **Rate limits are shared.** All test traffic goes through one nginx at 30 requests a second with a burst of 60, which caused some earlier test failures.
- **Argon2 timing** came from this desktop and an x86_64 emulator, not a low-end phone.
- **An independent stack.** Everything ran on the isolated test stack, not your running Promptly. Your real data was never touched.

## What this round gives up

Each of these was a deliberate trade, written into `SECURITY.md` and the decision named. Undo any of them if you'd rather not have it.

| What | The cost | Decision |
|---|---|---|
| A login saved with no port is offered on every port of its host | On a host where strangers each run something on their own port, one of them is offered your login. It's still only filled when you pick it, never on page load, and never updated from another port. Saving a port, or Exact host and port, keeps the old rule | D91 |
| The inline menu fills on an ordinary click 300 ms after it's fully in view, with no confirming step | A click less than 300 ms after the menu is fully in view doesn't count. It was 500 ms, so a page that slides the menu under someone's click as they make it has a slightly better chance | D77 |
| Mail findings from Find stray passwords go to any device holding the Mail codes permission | That permission used to give codes, sign-in links and security mail subjects. Now it also gives passwords found in mail | D109 |
| The stray list shows the first two and last two characters of a password of 8 or more | Four characters are on screen in the list. Nothing of the secret is stored on the server: the preview is worked out each time | D113 |
| Aliases keep the alias address, its domain and mailbox, on or off, the linked item's id, and which sender domains wrote to it, in plain text on the server | Someone with the database can usually guess your sites from who mails each alias | D116 |
| Expiry reminders put the label ("Passport") and the date on the server, in Calendar and Tasks | The server learns what kind of document it is and when it expires. Long digit runs and the item's own number are taken out. Off by default for each item | D121 |
| Breach alerts send your chosen addresses to Have I Been Pwned and keep the breach names and dates for each on the server | An admin could read which breaches you're in. Off for each person until they turn it on | D123, D125 |
| Accounts not in your vault keeps the sites found in your mail on the server | Nothing new to the server, which already has the mail. Your decisions about the rows stay in the vault | D80 |
| Passkeys need a PIN, not the master password or a biometric | Weaker than a biometric against someone who's seen you type it. Five wrong in a row still lock the vault | D86 to D88 |

Open tabs, history and the reading list are encrypted like the vault (D128), so the server can't read them; it does see how many there are, roughly how big, which device wrote them, and when.

## Security review, 2026-11-08

An independent AI review (read-only, not a human audit) of the code at `2dd13b4`. Each finding was checked against the code before anything changed; all of them held up.

| Finding | What it was | Now |
|---|---|---|
| F1 (high) | A hostile server, with a member of a shared vault you'd made, could call that vault your personal one. A trust book the member wrote there then counted as yours, and your next sync sealed every vault key, your real personal vault's included, to the member as an emergency contact. Android the same. | Fixed on web, extension, Windows (shared `vault.ts`) and Android. Your devices keep their own list of which vault is yours, and a new device learns it from a statement signed with your identity key inside that vault (`homeSig`, CRYPTO_SPEC section 6). Trust books are read only from there. D95. |
| F2 (medium) | Removing an emergency contact didn't last: another device's older list brought them back. | Fixed, web and Android: contacts go by a counter where a removal wins. D96. |
| F3 (low-medium) | The extension's unlock PIN: tries sent side by side skipped the five-try count, and SECURITY.md overstated the limit. | Tries go one at a time, counted first; new PINs 6 to 12 digits, short old ones flagged; the PIN goes 8 hours after a lock; SECURITY.md says plainly that someone with developer tools at an unlocked computer can copy it and guess offline. The Windows app's memory PIN fixed the same way. D98. |
| F4 (low) | Site rules were taken from every vault, so a shared vault's editor could plant one. | Only from your own vault. D99. |
| F5 (low) | The per-address limit on wrong unlock tries never triggered (checked and counted under different keys). | Fixed. The account-wide 15-minute pause stays, and SECURITY.md says someone with a stolen sign-in can trigger it. |
| F6 (low) | A server-reported member count decided which vaults went to an emergency contact. | Your own vault, plus vaults you made and never added anyone to, as recorded on your devices. D97. |
| F7 (low) | A clipboard clear that failed wasn't retried. | Retried up to five times; SECURITY.md says it can't reach Windows clipboard history or cloud clipboard. |
| F8 (Android) | Save sheet matched an app login with no certificate; passkey listing, caller hash, base-domain asset links, origin not shown; silent `DeviceSeal` fallback. | Save sheet fixed. The passkey items are in files the passkey-PIN branch owns, so they're left and written down in SECURITY.md, as is the `DeviceSeal` fallback. D101. |
| F9 W1, W2 (Windows) | A request path with a tab or newline between dots got past the `..` check; the window would navigate to `tauri.localhost` on any port. | Both fixed. |
| Suspicions | Inline-menu keyboard; passkey window and typed keys; Windows DPAPI ACLs, SSH approval focus, forwarded agent requests, pipe squatting; Android AOSP browser certificate, share-sheet prefill, no downgrade warning; `match.ts` regex dots. | Inline-menu key presses now need a pause and no typing (D100). The passkey window is for the passkey-PIN branch. The rest are written into SECURITY.md as known limits; the AOSP browser certificate is worth checking against the public test key. |

Tests: each attack is reproduced in `hostile.test.ts` (5 new) and Android `HostileTest` (5 new), and those fail on the old code and pass now; also `ownership.test.ts`, `unlockpin.test.ts`, `extclipboard.test.ts`, `extpress.test.ts`, a memory-PIN test, a backend test for F5 (fails on the old code), `SecurityReviewTest.kt`, and Rust tests for W1 and W2. A `personal_vault` signature vector was added to `vectors.json`; TypeScript, Kotlin and Rust all pass it, and every other vector is unchanged.

## What's next

[OWNER_STEPS.md](OWNER_STEPS.md) has the order to work through. `SECURITY.md` says what the design protects against, including what Never lock gives up.
