# Using Promptly Passwords

**This is a preview.** Try it with logins that matter less first, and keep your important passwords somewhere else as well until you've used it for a while.

## Getting started

Open Passwords in Promptly. You choose a **vault password**, and you're in. After that the app helps you save your **recovery sheet**, a page with your **Secret Key** on it.

- **Your vault password** has 10 characters or more and isn't easy to guess. A few random words work well. You'll type it often. Nobody can look it up for you, not even whoever runs your server.
- **On a new computer, browser or phone** you sign in to Promptly and type your vault password. That's all. For this your server keeps your Secret Key, locked with your password and with a key that's in no backup.
- **Wrong passwords on a new device:** the first four are free, then each means a longer wait, and ten lock it. Your other devices go on working. Lift it in Settings on one of them, or ask your admin, who gives you a new Promptly password to sign in with. Your vault password stays the same.
- **Would you rather your server held nothing?** Settings, Devices, and turn off "Add devices with my vault password". A new device then also needs one of your other devices, or the recovery sheet.
- **In Promptly for Windows** there's one vault for the whole app. It connects by itself once you're signed in.

## Four places

- **Vault**: everything you've saved.
- **Check-up**: what's worth changing, the worst first.
- **Family**: what you share, and with whom.
- **Settings**: everything else. The tools you need now and then are under **More tools**.

**Two looks.** Settings, **Look**: **Quick list** is a list with a search box, and **Wallet** shows cards you can flick through. They do the same things. Your choice goes along to your other devices.

## Finding and copying

Start typing anywhere in the vault: that's the search. Enter copies the password of the first one found, Shift and Enter its username, Ctrl and Enter its one-time code, and the arrow keys walk through the list.

- When you've copied a password from a login with a one-time code, the code is offered next.
- A ring shows when what you copied will be cleared from the clipboard. You choose the time in Settings.
- **A web page can only clear the clipboard while it's in front of you.** If it couldn't, it says so and clears it when you come back. If you close the page first, what you copied stays.
- Click the dots to see a password. Hold them to see it only while you press.

## Adding things

Press **New**. A login needs a website and a username; a strong password is made for you. A code, a note and everything else wait behind "Add a code or a note" and "More choices". Cards, IDs, notes, Wi-Fi, bank accounts and keys have forms of their own.

**From a browser or another manager:** Settings, **Bring in passwords**. Your file is read on your device and never uploaded. Afterwards delete the plain copy, and the passwords in the old place.

## Filling on websites

Promptly for Windows and Promptly for Android fill in websites and apps. On a sign-in page in the Windows app's browser:

- Click a box and a small key shows at its end. Press it, or the down arrow, to see your logins for that site. **The list never opens by itself.**
- **The key button in the browser's bar is the safest way:** a page can't touch or cover it.
- Right-clicking a box and choosing Fill from Promptly Passwords, or Ctrl+Shift+L, fills this site's first login straight away.
- If a form is filled wrong, open the key button, then This page, then "Show me which boxes to fill here". It remembers.
- It can also fill sign-in pages as they open. That's off until you turn it on in Settings, **Filling and this browser**. You still press Sign in yourself. Pages on your home network without https have a setting of their own, for addresses like 192.168.1.10 and not names like nas.local, because on somebody else's network a computer with the same address could get that password.
- If it warns that a site looks like another one you have a login for, believe it and look at the address. Nothing is offered there.
- Logins for different services on one domain stay apart. On zyx.example.org you get the zyx login, and the one for abc.example.org is under "Other logins for example.org".
- **An address saved with a port counts only for that address and port.** One saved with no port works on any port of that host, so `nas.home` covers `nas.home:5001`.
- To change how a login matches, edit it, open More choices and pick "How this login matches websites".
- Cards and addresses always ask first.

**When a page asks for a new password**, a strong one is offered. It's saved before you use it.

## Bookmarks, tabs, history and the reading list

These belong to the browser in Promptly for Windows, encrypted so your server can't read them. Turn each one on in Settings, Filling and this browser. The first sync only adds, so nothing in a browser goes away by turning it on. If you delete a lot at once, it stops and asks first. History is kept for 90 days unless you change that, and private windows are never included. [BOOKMARKS.md](BOOKMARKS.md) and [SYNC.md](SYNC.md) have the details.

## On your phone

Open P Passwords in Promptly for Android and type your vault password. Then it can be your **fingerprint**: say yes when it asks once, or turn it on in Settings, Open without the password.

- **A list for setting up** shows what's left: filling, passkeys, your fingerprint. Chrome needs one extra setting, and the app takes you to it.
- **What you copied is cleared after the time you set**, also when you've gone to another app. If the phone refuses, the app says so.
- What you were typing is kept, encrypted, when the vault locks halfway.
- Without a connection everything can be read, added and changed. It goes along later.

## On Windows

Passwords has its own place in Promptly for Windows, and a small list for filling. There's also the separate Passwords app for the whole computer: press Ctrl+Shift+Space anywhere to search, then Enter to copy the password, or Ctrl+Enter to type it into the window you were in.

## One-time codes

Edit a login, then "Add a code or a note". Scan its square, paste its setup key, or take it from a picture. The code then stands beside the password, with a ring that shows how long it's good for. The filter **Codes** shows them all.

The setup key behind a code is only shown on purpose, under the login's "…" menu. Whoever sees it can make that login's codes for ever.

## Passkeys

Promptly for Windows and for Android can make and use passkeys for you, and they go along to your other devices. You can always choose your browser's or a hardware key instead.

Each time you sign in with a passkey or make one, Promptly asks for your **passkey PIN**. The first time, it asks you to choose one: 4 to 12 digits, and not an easy one like 1234. It's the same PIN on all your devices. Change it in Settings, Passkey PIN. Five wrong PINs in a row lock your vault, and then you need your vault password. If your vault is locked when a passkey is wanted, you're asked for your vault password, and that's all: no PIN after it.

**On an Android phone it can be your fingerprint**, in one step, whether the vault was locked or open. "Use PIN" is there if you'd rather. If you add a new fingerprint to the phone, this turns itself off, and you turn it on again.

A site decides when it asks for a passkey, and nothing can make it ask. If you have a passkey for a site that hasn't asked yet, the panel says so. Press the site's own button, such as "Use a passkey", and our window opens.

## Sharing

**One login:** open it, press **Share**, and pick who. They get exactly that login and can use and change it. Its history, notes and files go along.

**A shared vault** is for more than one thing, like everything for the house: Family, New shared vault.

- The first time you share with somebody, both of you see six **safety words**. Compare them, in person or by phone. That's what proves your server isn't sitting in between.
- They get a question first, and nothing lands in their vault without a yes.
- **Taking it back** stops anything new from reaching them. It can't make them forget: Sam may have seen it. So the app offers to change the password, and that's the part that counts.
- "Can fill it in, not see it" is a convenience, not a lock. Someone determined can still get at a password their browser fills.

**Send once** (More tools) is for one password or file to anyone, even without an account. Set how long it lasts and how often it opens. If you post the link through Rooms or Mail, the link passes through your server, so add a password and tell them that some other way.

## Someone you trust

If you forget your vault password, someone you trust can help you back in. **They never see your vault**, then or ever.

1. **Now:** Family, Trusted person. Pick somebody, and compare the six words with them, in person or by phone.
2. **If you've forgotten it:** on the lock screen, "Forgot it?". Your server waits 3 days and tells all your devices and theirs straight away. Any device that's signed in as you can stop it.
3. **After 3 days** you call each other and compare six words. If they're the same, they press one button, and you choose a new vault password.

Agree with them that they always hear your voice first. Your server and your trusted person together could open your vault without you, so if the person who runs your server is the only one you could name, write your vault password on your recovery sheet instead and lock that away.

## Aliases on your own domain

An alias is a different email address for each login, like `shop.k7m2@yourdomain.com`. If a site leaks or sells it, you'll see who, and you can turn that one address off without changing the rest.

You need a domain you own (a subdomain like `mail.yourdomain.com` is fine, and keeps your main domain's mail as it is) and a mailbox connected in Promptly Mail.

**1. At your mail provider**, add the domain and turn on a **catch-all**, so mail to anything at that domain lands in your mailbox. The provider tells you which DNS records (MX, and usually SPF and DKIM) to add at whoever sells you the domain. Some common setups, in general terms:

- **Google Workspace**: add the domain to your Workspace, then set up a catch-all route to your user in the Admin console's Gmail routing settings. To reply from an alias, add the domain as a "send mail as" address in Gmail.
- **Microsoft 365**: there's no simple catch-all switch. It takes a mail flow rule in the Exchange admin centre. A subdomain at another provider can be easier.
- **Fastmail**: add the domain and turn on its catch-all. Add a sending identity for the domain (a wildcard one if offered) to reply from aliases.
- **Proton Mail, Zoho Mail, iCloud+ custom domains**: paid plans let you add a domain and turn on catch-all, or "allow all incoming". Sending from an alias usually needs each address added.
- **A forwarding service** (Cloudflare Email Routing and similar): a catch-all rule that forwards to your mailbox works. Replying from an alias then needs your mailbox provider to allow that domain as a sender.
- **Your own mail server**: a catch-all mapping for the domain to your user, and permission for that user to send as the domain.

**2. In Settings, More tools, Email aliases**, add the domain, pick the mailbox it lands in, and press **Run the check**. Promptly sends a test from that mailbox to a random address on the domain and waits for it. It also notes whether your provider kept the alias as the sender. The test goes to Trash by itself.

**3. Make an alias** with **New alias** under the username in a login, or from the key button in the browser while you're on a sign-up page, which also fills it in. Choose how aliases start in the domain's settings: a random word (the default), the site's name (easier to read, but it names the site to anyone who sees it), a word you type, or no word.

**In Mail**, an email sent to an alias says which alias and links to its login. Each alias shows how many emails it's had and when the last came. A warning appears when an alias gets mail from a sender that doesn't look like its site. That's often a sign it was sold or leaked, but it can be the site's newsletter service. Press **This sender is fine**, or turn the alias off.

**Turning an alias off** moves its new mail to Trash, or a folder you choose for the domain. Mail clients can't refuse mail, so the sender won't know, and your provider still gets it. Forgetting an alias doesn't stop its mail either.

**Replying** to mail that came to an alias sends from that alias, if your provider allows it. If it doesn't, Mail says so and replies from your mailbox's own address. Even from an alias, hidden headers can show your real address.

## Staying safe

**How long it stays open** is your choice in Settings, from 1 minute to never. Never means no password after a restart, and it also means anyone who can open that browser has your passwords. It's reasonable on a computer only you use, with its disk encrypted and its own login. It stays open until you press Lock, and removing the device from another one locks it the next time it's online.

**Check-up** looks at your logins once a day, on your device, and shows each one that's worth changing once: leaked, easy to guess, used more than once, or old. Press Start. A new password is made and saved first, the site opens, and then you say whether it took. When you're through, it says so. For leaks, only the first few characters of a hash leave, through your server.

Under the list are the other checks:

- **Saved twice** finds the same login more than once. You see them side by side and pick which to keep. **Merge** brings everything across (websites, notes, codes, passkeys, files, old passwords), and the others go to Trash for 30 days.
- **Accounts without a login** lists sites your Promptly Mail says you have an account with. That comparison happens on your device. Add the login, say it's not an account, or get help closing it. Nothing is sent for you.
- **Passwords lying around** looks through your own Mail, Files and Photos for passwords, Wi-Fi keys and recovery codes in plain text. Your server does the looking, in your things only, and keeps just where it found something. You can save one to your vault and move the original to its Trash. A password that sat in plain text is worth changing too.
- **Runs out soon** lists IDs, licences and cards that expire in the next three months. A reminder in Calendar or Tasks is your choice, and those aren't end-to-end encrypted, so the wording and the date go on your server in plain text.
- **Leaks with your email address** tells you when one of your addresses turns up in a data breach. Your admin has to add a Have I Been Pwned key first, and then it's off until you turn it on.

**A backup now and then**: Settings, Save a backup. That's the copy that survives if your server doesn't. The Windows Passwords app can make one on a schedule.

Every six months or so you'll be asked whether you still have your recovery sheet. Check, and mean it.

**Travel mode**, in More tools, takes chosen vaults off a device until you're back. It only helps if you don't turn it off for whoever's asking.

## If something goes wrong

- **Forgot your vault password?** On the lock screen, "Forgot it?" shows what's possible: a device that still opens with Windows Hello, a passkey or your fingerprint (choose a new password there), your trusted person, or your recovery sheet if you wrote the password on it. **The Secret Key on the sheet alone doesn't open your vault.**
- **None of those?** Then the vault is gone, and "Destroy my vault and start again" is the only way on. It asks twice.
- **"Someone wants to get into your vault"**, and it isn't you? Press **Stop it**, then change your Promptly password.
- **A new device won't open after you made a new Secret Key?** Type your vault password there once more.
- **"Their keys changed":** they may have started their vault again, or something may be wrong with the server. Ask them before going on.
- **A warning that the server showed an older state:** your device kept its newer copy. If your server was restored from a backup, that's why. If not, ask whoever runs it.
