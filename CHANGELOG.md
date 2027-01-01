# Changelog

All notable changes to Promptly are recorded here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## How this works

- Work locally against the **[Unreleased]** section — add a line under the
  relevant heading (`Added` / `Changed` / `Fixed` / `Removed`) as you go.
- When a patch is tested and ready, cut a version: run
  `scripts/release.ps1 <version>` (Windows) or `scripts/release.sh <version>`
  (Linux/macOS). That bumps `VERSION` + `frontend/package.json`, stamps today's
  date onto a new release heading, and empties `[Unreleased]` again.
- Then rebuild, do a final local test, and commit/push as that version
  (optionally `git tag v<version>`).

The in-app version tag (in the You menu) reads the injected
`frontend/package.json` version, so it always reflects the built release.

## [Unreleased]

### Added

- Promptly for Mac: Promptly in its own window, with Projects for AI coding agents, an icon in the menu bar, notifications and the Mac's own shortcuts. For Macs with an Apple chip and macOS 14 or newer. It has no browser side, and doesn't update itself yet. Download it under Install apps, which also says how to open it the first time.

### Changed

- Install apps shows every way to have Promptly on one page, the same on every device: Windows, Mac, Android, iPhone and iPad, and any other computer. The steps for each are one click away.

## [0.81.0] - 2027-01-02

### Added

- Forgot your password? A phone or computer where you're still signed in can let you back in: it asks if it's you, and you type the number that's on the other screen.
- People: a link for somebody who forgot their password. Send it or let them scan it, and they choose a new one themselves. It works once, for a day, and they're told about it.
- Settings, Passwords and devices: add, change or remove your own email address, so you can get yourself back in.
- Today: somebody new sees who's here and says hi with one tap, adds a first photo and gets a few things to ask. Each part goes when it's done, and all of it after a week.
- Inviting somebody: choose which groups in Rooms they join, and whether they can read what was said before.

### Changed

- The place where you talk with Promptly's AI is now called Ask. Rooms, where you talk with each other, is in the phone's bottom bar. "Ask or find" beside it has a magnifying glass now.
- Joining is shorter: your picture, notifications, and saying hi. Keeping your photos safe and the password vault are offered on Today some days later, one at a time.
- "Forgot password?" shows the ways that work on your Promptly, in plain words.
- When the AI isn't set up, Promptly says who to ask, and whoever runs it gets a button to where it's set up.

### Fixed

- Chat: a message's menu, the model list beside Regenerate and a reply's details are no longer cut off by the message box.

## [0.80.1] - 2027-01-01

### Changed

- Health: everything you measure is on the page, without a button for the rest. In "Choose what's here" you can still change the order or switch something off; it's then off the page and still recorded.

## [0.80.0] - 2027-01-01

### Added

- Health: your night as it went. When you were in deep, REM and light sleep and when you were awake, next to what's usual for you, with your heart rate, its variability, breathing and skin temperature while you slept, and arrows to the nights before. Needs the new Promptly for Android.
- Health: your heart rate through the day, minute by minute, with your sleep and walks marked in it. Slide over it to read any moment. Below it the lowest, highest and resting rate, and the time in each zone.
- Health: steps by the hour, and tiles for heart rate and variability.
- Today and "Read me my day" can tell you in the morning how you slept, and Health's tile on the board shows it. Only if your night was really recorded: if you didn't wear your watch, nothing is said about it. A switch for reading it out is in Settings, Talking with Promptly.
- Ask how you slept, what your heart rate did or how you're going, and the answer comes from what your watch recorded. What wasn't recorded, it says it doesn't know.
- Promptly for Android 1.26.0: sends the detail of the last month from your watch, and asks once whether it may also read variability, breathing and skin temperature.

### Changed

- Health: a heart rate of every minute and steps of every hour now go to your own Promptly, where before only the day's totals did. They stay out of shared files and out of Macros.

## [0.79.1] - 2027-01-01

### Fixed

- Chat on a phone: a long message in a new chat no longer disappears behind the keyboard. The message box keeps its place above it, and the suggestions step aside while you write.
- Rooms: a chat always opens at the latest message, however much is new, and stays there while pictures and previews load. Where the new ones begin is still marked further up.
- Rooms: a link to an older message goes to that message, also when it is far back in the chat.

## [0.79.0] - 2026-12-31

### Added

- Rooms: call somebody from their Messenger chat. If they're in your contacts, the phone at the top (and in their panel) offers their number or a call on Promptly, and says which is which. When only the name matches, it asks once whether it's the same person.
- Rooms: a right click on somebody you searched for has the same menu as in the list, with "Save as contact".
- Mail: drag a receipt or a newsletter out of its folded line onto a label.
- Give any app the colour you like: right-click it in the dock or under All apps (hold it on a phone), then Colour. Pick one of fourteen, any other colour, or go back to the usual. All of them together are in Settings, Look, and it's the same on every device.
- Android 1.25.0 and 1.25.1: the app from Google Play can connect a watch too. Until now only the one from your own server could.

### Changed

- Health opens with your last night, large: how long, from when to when, and how much was deep, REM and light. Under it today, in tiles with a small picture of the week: steps, resting heart, weight, mood and whatever else you follow. Tap one for its history (nights hang on the clock, so you see when you went to bed), or "Your week" to see all of it lined up day by day. It no longer says how many more days it needs, and things you never wrote down take no room. Records moved to the folder at the top.
- The apps' colours say what belongs together: terracotta for Promptly itself, blue to purple for people, blue for your day, teal for what you keep, red and pink for body and food, green for going out, purple and pink to learn and play, amber for the house. Each app has its own shade.
- Rooms: voice rooms are back. A group can have places to talk that are always there: one click and you're in, nobody's phone rings, and everybody sees who's in it, who's talking, who's muted and who shares a screen. Whoever looks after the group makes the first one behind the group's name; voice rooms from before the new Rooms are there again.
- Rooms: a group with topics or voice rooms has them listed in a column beside the chat, in place of the tabs. On a phone the group opens with that list. A group with only its one chat stays as it was.
- Macros: steps, walks, heart rate and burned calories from a watch or phone stay out of it, also when you ask its assistant. Only Workout tells it when you trained.

### Fixed

- Android: the clock is called P Clock on the home screen, like the other apps.
- Rooms: "Save as contact" knows the people in House, instead of making them twice.
- Health: a reading that came through Google's app says "From Google Health", not "From Health".
- Health: in an Android app that can't read a watch yet it says to update the app, instead of to open the app you're already in.

## [0.78.0] - 2026-12-30

### Added

- Rooms: your chats from Messenger, in the same list as your own (a trial, off until an admin turns it on in Settings, This Promptly, Rooms). A row of app marks at the top shows or hides an app with one press, each app and each chat can be Show, Quiet or Hide. Nothing goes in Quiet unless you put it there, and a chat you muted in Messenger is in the list without alerts. Only real chats come over: message requests and Marketplace stay in Messenger. Only you see them, and Promptly's AI never reads them. The server needs one more part for it: put `bridges` in `COMPOSE_PROFILES` in `.env` and run the update.
- Rooms: something from Messenger that can't be shown here leaves a quiet line saying so, instead of nothing, and a photo that is sent again takes its place. A chat with nothing in it yet stays out of the list, and search still finds it.
- Rooms: one person in two apps can be one chat. Promptly proposes it, you decide, and it can be split again. You choose beside the box which app your answer goes to.
- Rooms: "Save as contact" on a chat from another app, with the name, picture and profile link it knows. A photo you picked yourself is never replaced.
- Board: "Waiting for you", the people who wrote last and haven't had an answer, by email, in Rooms and in chats of other apps. At most three, the longest first. "No reply needed" takes somebody off.

### Changed

- Rooms: search puts whoever is called what you typed first. A group that is there because of somebody in it comes after, and says who ("John Smith is in it").
- Board: somebody under "Waiting for you" isn't said again under "Needs you" or counted under Rooms.

### Fixed

- A right-click menu no longer closes by itself when a message arrives or the list moves under it.
- What you search for no longer ends up in the server's own log.

## [0.77.1] - 2026-12-30

### Fixed

- Workout, Health, Budget, Habits, Tasks and the other added apps open again from their own icon (Android and installed apps). They said "This couldn't be opened. Can't reach Promptly".

## [0.77.0] - 2026-12-30

### Added
- Promptly for Windows: hold Ctrl and scroll to make things larger or smaller, in Promptly, in Projects and in the browser. Each of the three keeps a size of its own until you change it, also after a restart. The size shows for a moment in the top bar; press it to go back to 100%. Ctrl with plus, minus and 0 does the same.
- Rooms: a small picture of who has read your message, left of "Seen". It glides down to the newest message they've read. In a group the faces of everyone who has read it are there; press them to see who.

### Changed
- Promptly for Windows 0.13.0: with a size for each side. The app offers the update by itself.
- The browser in Promptly for Windows has one size for all sites, instead of one for each site. The sizes you had set for single sites are not carried over.

### Fixed
- Rooms: "Seen" stays under your message when somebody writes after it. Before, it was gone as soon as there was an answer.
- Rooms: messages that fit on the screen as a chat opens count as read. Before, the sender could be left at "Delivered".
- Rooms: a message you read while the connection drops for a moment is told as read once it is back.
- Rooms: a new topic shows Sent, Delivered and Seen from the first message.

## [0.76.0] - 2026-12-30

### Added
- Booking: ask Promptly in a chat for an appointment ("book me a haircut at Harbour Hair next week after 3") and it looks at your calendar, opens the place's website on your own computer, offers you a few times and fills in the form. Then you get a card with the place, the day, the price, the cancellation terms and anything the site wants you to agree to. Nothing is booked before you press Book it, and afterwards it's in your calendar. It works from any phone or computer; the computer with Promptly for Windows has to be on, with booking turned on there. Paying and showing that you're a person stay yours.
- Promptly for Windows can book appointments: turn on "Book appointments from this computer" in Settings, General. It works out of sight in a browser of its own, stops at every button that books or pays, and can sign in with your saved logins.
- Booking: press Watch on the card to see the page live while Promptly works, on your phone too. The pictures go from your computer to you, are never kept and are never shown to the AI; saved passwords are covered. At the computer you can open the booking window and look on while it works: it only waits for you once you click on the page or press Take over.
- Settings, About you: the name, email and phone Promptly books with. The AI never gets to see them.
- Settings, Models (admins): which model books appointments. A person's own Claude goes first.
- Notifications: Your bookings, for when a booking needs you or is done.
- A Suggestions widget, in Promptly for Android: what Promptly noticed (a dinner, a bill, a birthday), each with "Add" or "Remind me" and "No thanks". Small it shows one, tall up to five. Answer one and the next comes up, with a moment to undo, also with no signal.
- Home: graphs. A temperature, humidity, power or other sensor shows its last 24 hours on its card; move along the line to read any moment. Press it for 24 hours, a week or a month. Lights, doors and TVs show when they were on or open.
- Home on your board: in Customise on Today, "From your home" puts a lamp, a room, a temperature with its graph, scenes, music or doors among your other tiles. They work right there. Every card in Home also has "Show on Today".
- Home: new cards for doors and locks and for batteries.

### Changed
- Promptly for Android 1.24.0: with the Suggestions widget. The app offers the update by itself.
- Promptly for Windows 0.12.0: with booking. The app offers the update by itself.
- All apps opens right above its button and grows out of it, instead of in the middle of the window. It lists your apps in alphabetical order.
- The dock is the same size on every page, so its icons stay where they are. Before, it was shorter in Chats and lessons, and longer while an app was open that you don't keep in it.
- Today is a grid you lay out yourself. In Customise, drag a tile to where you want it and it stays there, gaps too; pull any corner to make it larger or smaller; only what is in the way moves. Undo and Escape take it back, and the arrow keys work as well. Phones and computers each keep their own layout. Until you change something, the board arranges itself as before.
- Tiles on Today show as much as their size has room for, and one you put somewhere stays there when it has nothing new.
- Home is a grid you lay out yourself, like Today: drag a card anywhere, pull a corner to change its size, with Undo, and phones and computers each keep their own. The page you had made is carried over.
- Home: every card shows what its size has room for, from a glance to its controls to its graph or list, and a home with only a few devices looks finished too. The same lamp is no longer there twice.
- Home: a device, a room or a list opens in a window over the page. Escape, the X or a press beside it closes it.
- Home: how things are is one line at the top now, not a large headline.
- Suggestions on Today shows one to five at once, by how large you make its tile. Add one or say No thanks, and the next comes up.

### Fixed
- Sheets: restoring an older version now always holds. If the sheet was being saved in the same moment, that save could put the newer content back.
- Get apps: an app you get is in All apps, the dock and your apps at once, and one you remove is gone at once. Before, it could take a minute or a reload.
- Home: a TV or speaker that is switched off is just off. It is no longer reported as not answering. A lamp switched off at the wall is only mentioned small.

## [0.75.0] - 2026-12-30

### Added
- Watch and phone, in Promptly for Android: your sleep, steps, heart rate, resting heart rate and exercise fill in Health by themselves, from any watch that shares with Google's Health Connect. Weight, body fat, blood pressure, blood oxygen, glucose and temperature too, if you turn them on. It only reads, and it goes to your own server and nowhere else. The app from Google Play gets this later.

### Changed
- Promptly for Android 1.23.0: with the clock, the new widgets, the new look and everything else 0.74.0 says about Android. The app offers the update by itself.
- P Browser on Android: the menu button is three dots again.

### Fixed
- The board no longer suggests putting Promptly on this device when you're in Promptly for Windows.
- Windows app, Projects: on the start page the bars for your subscriptions keep their full length in a smaller window. This comes with the next version of the app.

## [0.74.1] - 2026-12-30

### Changed
- Promptly for Windows 0.11.0: everything 0.74.0 says about the Windows app. The app offers the update by itself.

## [0.74.0] - 2026-12-30

### Added
- Passwords: two looks to choose from in Settings. Quick list: type, press Enter, copied. Wallet: your everyday logins as tiles and your cards in a stack. Your choice goes along to your other devices.
- Passwords: copy with one click from the list. A ring shows when it's cleared, and the next thing you need, the code or the username, is offered at once.
- Passwords: share one login with somebody, without making a vault for it. Taking it back is honest: they may have seen it, so it offers to change the password.
- Passwords: a trusted person can help you back in if you forget your vault password. You wait three days, all your devices are told and any of them can stop it, and then the two of you compare six words. They never see your vault.
- Passwords: forgot your vault password on a device that still opens with Windows Hello, a passkey or your fingerprint? Choose a new one right there.
- Passwords: a red band with Stop it on every device when somebody asks to get into your vault. That warning can't be turned off.
- Passwords: sites are coloured letters. Real icons are there if you turn them on.
- Passwords on Android: the check-up you work through, sharing one login, a trusted person and the wallet, as on the web.
- Rooms: one list of chats. People, groups and the family are in one list, newest first, with the last thing said and how much is new. Up to three chats stay at the top, larger, with what's coming up in them.
- Rooms: groups with a name, a picture and people. Whoever started one decides who may add people and rename it, and hands it on when they leave. Starting a group with the same people offers the one you have.
- Rooms: when you add someone to a group, you choose whether they can see earlier messages. The line in the chat tells everyone if they can.
- Rooms: a big group can have topics, like Holidays or School, as tabs over the chat.
- Rooms: swipe a message to answer it, tap it twice for a heart, or hold it: it lifts up with everything you can do with it. Send it on to another chat, make it a task, keep it for everyone, ask Promptly about it. With a mouse or the keyboard too.
- Rooms: a call in a group rings nobody. It's on, everyone sees who's in it, and whoever has time joins. You can still ring somebody from the call.
- Rooms: tap a chat's name for all its photos, files, plans and kept messages. Swipe through every photo, save one to your own Photos, or post one to the Porch.
- Rooms: when everyone has voted in a poll, one button makes the winner a plan everybody can answer. Planning from a message picks up words like Saturday and 6pm.
- Rooms: the plus button has your newest photos right there, then a file, a GIF, a poll, a plan and where you are: one spot, or live until you arrive. Live says so clearly, stops with one tap, and ends by itself.
- Rooms: one search finds people, chats, messages, polls, plans and files.
- Rooms: people have the name you gave them in your Contacts, also in notifications, calls and when you mention them. Nobody sees what you call them.
- Rooms: a message is on your screen the moment you send it. Without a connection it waits, also when you close the page, and goes out later, once and in order.
- Study is new: one thing at a time. Pick 5, 10 or 20 minutes and press Start. Each step fills the screen, and the teacher waits behind one button.
- Study: start a new subject in seconds. Type what you want to learn, answer two quick questions, and your first lesson is ready while the rest of the plan is made. What you already know is asked, not tested.
- Study: more to do, less to read. Type a number, cut and shade fraction bars, find a place on a number line, build a sentence, tap notes, or play along on your own instrument (the microphone listens only when you ask it to, and nothing is recorded or sent).
- Study: homework from a photo. It finds the questions and does them with you one at a time, or checks what you've already written. The answer comes only after two real tries, and then there's one like it to do alone.
- Study: add a file, a photo, a note or a link to a course at any time. All of it is read, a lesson says which page it's from, and what can't be read is said.
- Study: say "too easy", "slow down" or "another way" and the lesson changes on the spot. On the course page, type what you want more or less of, see the plan change, and undo it if you like.
- Study: "That doesn't look right" under an answer has the teacher look again. If the teacher was wrong, it never counts against you.
- Study: ask in Chats or by voice: "teach me this", "quiz me on Spanish", "what am I forgetting?". A finished lesson can be kept as a page in Notes.
- Study: let somebody at home see how it goes, if you want to. They get one line a week with what you learned and what's tricky, never your answers. You see the same line, and can stop it at any time.
- Settings, This Promptly, Models: Study can use two models, one that writes the lessons and one that marks. Leave the second empty to use one for everything.
- Health opens with one sentence that says how you're going ("Weight is easing down, blood pressure is steady. Sleep has been shorter this week."). Tap a word and its chart opens right there. The sentence comes from fixed rules on your own numbers, with no AI, and it says so when there is too little to go by.
- Health: type "75.4, slept 11 to 6:30" or "128/82" and it's written down, also without signal. Weight is on a ruler you slide with your thumb. Everything you save can be undone.
- Health: every test result shows where you are in the range of the lab that did it, with your earlier values and the original report. One box finds any result, visit, medicine or doctor.
- Health: a result or a chart becomes a question for your next visit in one tap, and before the visit there is one page to show or print.
- Health: the usual line for blood pressure is the one of the country you live in, with where it comes from. A target from your own doctor goes before it.
- Health: Taken and Skip on the reminder for a medicine itself and in the bell, on Android too, and a reminder a month before a vaccination is due.
- Health: under an answer in Ask you can show what it's about, keep it as a question for your doctor, or be reminded.
- Health: how you feel is asked once for Health and Journal.
- Health is ready for watches: your own phone may bring steps, sleep, heart rate and more, marked with where they came from and never counted twice. You allow it for each phone in Settings, Phones and apps. The Android app can't send them yet.
- One Settings for everything: you, how it looks, notifications, your apps, the browser, Projects, your passwords and devices, and for an admin the server. The list is at the left and one part at the right; on a phone one after the other. Search at the top finds a single setting and takes you to it, and so does Ctrl+K.
- One bell. Messages, reminders, invitations, missed calls, Projects that need you, pages sent from your phone and mail that waits are in one list, newest first, with their buttons right there: Done, Later, Join, Yes. What you deal with in its own app leaves the list by itself.
- Read on one device is read on all, at once, and the notification goes from your other screens too. "Mark all as read" can be undone.
- Settings, Notifications: one table for who may tell you and how: with sound, without sound, or only in the list. Your own choices are as you left them.
- Ask: with one mailbox chosen in Mail it knows which, and looks there first.
- Macros: meals with a name. Make one from foods, from what you had today or from a recipe, then log half, one, one and a half or two of it. Changing a meal never changes the days you already logged.
- Macros: "log my usual breakfast" works at once in the app, in any chat and by voice. It says what it logged and for which day, "undo that" takes it back, and if two meals could be meant it asks which.
- Macros: one box for everything. Type or say "two eggs, toast and a burger", change each amount with plus and minus, or add a photo. A guess says that it is one, and a photo asks the one thing it can't see.
- Macros: what you usually eat, tonight's dinner from Recipes and a shake after a workout wait in your day in pencil. Nothing counts until you tap it.
- Macros: every meal has its own drawn plate.
- Macros on the board, and the Macros widget on Android: your usual meal for this time, logged in one tap without opening the app.
- Mail: a sorted inbox. People who wait for your answer come first, then what's new; newsletters and receipts are one line each that you open. It works without AI, and nothing moves in your mailbox because of it. Sorted wrong? One tap on the email puts that sender right for good.
- Mail: Later is one thing now, for "not now" and "remind me". Pick when, and the email comes back on top.
- Mail: Waiting on others shows who hasn't answered you yet, with a friendly line ready to check and send.
- Mail: drafts follow you, files and all. Start on your phone, go on at your computer. They're in your mailbox's own Drafts too.
- Mail: pick a time for an email to go. It's in Drafts until then, you can stop it, and if it can't go you hear about it.
- Mail: days, bills, phone numbers and files in an email are listed above it. One tap puts them in your Calendar, Tasks, Contacts or Files, and another takes them out again.
- Mail: "Stop these" ends a newsletter and puts its old emails away. "It's spam" has its own button, and Spam its own place.
- Mail: short ready answers to start from, and help to make your own words shorter or warmer. Nothing goes until you press Send.
- Mail: on a phone, swipe right for Done, left for Later, further left to delete.
- Mail: a notification from a person has Done, Later and Reply, also on Android.
- Mail: give a mailbox a short name of your own, such as Work. You see it in Mail, in Ask and in the bell.
- Mail: if you'd like AI to help sort, it asks you once and says what is read and by which model.
- Workout: a new screen for in the gym. One exercise at a time, the weight and repetitions large, what you did last time beside it, and one big button that is always in the same place. All warm-ups are one tap.
- Workout: train without a plan. Pick an exercise, say how many sets, do them, and it asks for the next one until you finish. If you like, keep it to do again.
- Workout: "Taken?" Do it later, or swap for an exercise that trains the same muscles with what is there, just for today or always.
- Workout: say where you are (gym, home, a hotel) and how long you have. The workout fits itself at once, also without signal, and each place remembers its equipment.
- Workout: runs, swims, rides and classes in a few seconds: what, how long, easy, steady or hard.
- Workout: two short tips in plain words for every exercise, written by AI. They're off until you turn on "Exercise tips" in Workout's settings.
- Workout: when you finish, you see what went better than last time and which habit was ticked. Health shows what you trained today.
- Workout: the coach shows what it would change, before and after, and one tap does it. "I've got half an hour", "my shoulder hurts" and "I can't do Saturday" are good things to say.
- Clock: a gentle timer that buzzes, makes one short sound and ends by itself. The rest between two sets uses it, on Android also with the screen off, and it follows your phone's silent setting.
- Windows app, Projects: a start page. What needs you, what's being worked on, what's new, what to go on with, all your projects (also those on your other computers) and how much of your subscriptions is used.
- Windows app, Projects: the box (Ctrl+K) comes up from the dock, and its last line starts a new chat with what you typed.
- Ask is one conversation beside every page. Ask about a note, go to Calendar, carry on: it comes along. Open it from the dock, with Ctrl+J or with an app's Ask button; on a phone it comes up from the bottom. The page makes room, and you can drag how wide it is.
- Ask shows what it's looking at ("Looking at: Shopping list"), and one tap takes that off. It can't see Rooms, the Porch or your passwords, and says so.
- What Ask changed can be undone from its answer, in Chats too: an event, a note, a task, anything in an app.
- "Start fresh" begins again with one click. Earlier questions are kept under More, and "Open in Chats" turns the conversation into a normal chat.
- Beside a document or a sheet you can add what you selected to your question, and put an answer in where your cursor is.
- Promptly has a new frame. Your board is the first page, a dock at the bottom takes you everywhere, and the old sidebar is gone, so every page has the whole window.
- The board: Today, as living tiles. Each shows what matters from one app, as big as it needs to be, and still ticks, logs, reads your day aloud and offers what it did before. Press one and it grows into its app; go back and it shrinks into its place. Your order and the tiles you took off are as you left them, and Customise can make a tile one or two columns wide.
- The dock: your apps, the box, all your apps and you. Drag an icon to its place, right-click it for more. It starts with names under the icons and asks once, when you know your way, whether you want only the icons (also in Settings, "Dock & apps"). It never lies over a page. For a document, a sheet, a whiteboard, a map or a lesson it steps aside, and the small grey line at the bottom brings it back.
- One box to find, ask or do, from the dock or with Ctrl+K. It opens apps and settings, finds your chats, files, notes, people, trips and more, adds a task or an event from your words, and its last line asks the assistant. Type a question and Enter asks it; type "cal" and Enter opens Calendar. What it finds is only shown to you, never sent along.
- All apps: everything you have in one place, with what's new above it. On a phone you find yourself there too.
- Chats is a page of its own: all your chats and folders beside the one you're in, with archived chats and chats that aren't kept under More.
- Projects opens inside the frame like every other page, with the dock under it. The project you had open is still there when you come back.
- On a phone the same bar is at the bottom of every page. In a chat its place goes to the box you write in.
- The board can show the weather at your Home.
- Android: the Clock app. One living clock face for everything: pull its edge to start a timer, see each running timer as an arc round it, your alarms, a stopwatch with laps, and the time where your people are. Or type "eggs 7 min" or "6:15 weekdays". It has its own icon.
- Android: slide to stop an alarm, tap to snooze. After a morning alarm your day comes up in a few lines, and it can be read to you. On a locked phone only after you unlock it.
- Android: soft sounds of our own for alarms (Marimba, Kalimba, Harp, Piano, Handpan) and timers.
- Android: other apps, and the phone's assistant, can set timers and alarms in Promptly.
- Clock: your timers and alarms are on all your devices, and stop everywhere when you stop them. You can share one timer with a group; nobody else sees any of it, admins included.
- Clock: an alarm can start one of your own Home routines when it rings. Never one that touches a lock, a door or the garage.
- Clock on the web, at /clock: the same face, timers, alarms for your phone, stopwatch and world clock. A timer started in the browser rings on any page of Promptly, and on your phone.
- Android: when a second alarm or timer goes off while one is ringing, the screen lights again and says what else is done.
- For who builds screens: one set of shared parts (page top, buttons, rows, tiles, dialogs, sharing, the box you write in) with a page that shows them all in every state, `/dev/parts`.
- Android: Promptly has its own timers and alarms. They ring without your server or a connection, start softly and get louder, show over the lock screen with big Snooze and Stop buttons, and set themselves again when the phone restarts, even before it's unlocked. A running timer counts down in your notifications, with Pause, 1 more minute and Stop. Without permission for notifications and exact alarms, the phone's own clock app is used as before.
- Talk: ask about your timers and alarms. "How long's left on the pasta?", "add five minutes", "pause it", "cancel all timers", "what alarms have I got", "skip tomorrow's alarm", "wake me at six every weekday". On a locked phone too.
- Talk: timers, alarms and the weather are answered at once, without the AI model. "Set a pasta timer for nine minutes", "wake me up at half past six", "will it rain tomorrow", "what's the weather this week". An alarm at a clear time is set straight away and said back with its day; one that could be morning or evening is still asked about. The weather is for your Home place in P Maps, with the hours or days on the phone's screen.
- Android widget: Clock, with four faces: a dial with a second hand, Orbit (the hour and minute as two balls going round), big digits, and the time in up to six other places.
- Android widget: Timers count down live, with pause, a minute more and stop. With none running, one tap starts a timer; you pick which lengths it offers.
- Android widget: Alarms shows your next alarm large, with a switch, and the others under it.
- Android widget: Weather at your Home, on the sky as it is outside: now, the next hours, when the rain comes, and the week. It works without signal and says when a forecast is old.
- Android: the phone's widget picker shows a picture of every Promptly widget, light and dark. Before, phones older than Android 15 only saw the logo.
- Android widget: Habits shows today's as circles in their own colours. A tap ticks one, or adds one glass of water, also without signal; a second tap takes it back. Each has the same line picture as in Habits, which turns white when it's done, and says how it's going ("26 of the last 30 days") where there's room.
- Android widget: Month shows the month with a dot in your events' colours, and what's coming up when there's room.
- Android widget: Dinner says what's planned tonight and the days after, from P Recipes, with your grocery list one tap away.
- Android widget: Budget shows what's free to spend until payday, what that is a day, and the next bills. The plus opens Budget ready to type what you spent.
- Talk: timers, alarms and the weather are answered at once, without the AI model. "Set a pasta timer for nine minutes", "wake me up at half past six", "will it rain tomorrow", "what's the weather this week". An alarm at a clear time is set straight away and said back with its day; one that could be morning or evening is still asked about. The weather is for your Home place in P Maps, with the hours or days on the phone's screen. Asked to check or cancel a timer, it says it can't, instead of making something up.
- Android: the assistant has a new look, and there are two to pick from in Phone assistant (the cog on it opens that). The bar, which everyone starts with, is a small panel that floats over what you're doing and is only as tall as the answer; its line moves with your voice. The light goes dark all over, with words large enough to read from across the room and a warm light that rises as you talk.
- Android: the assistant shows the real thing beside its answer: your day as a list, a timer counting down, and a message whole, with who it's for, above Send and Don't send.
- Today starts with your day in a few plain sentences: what's on, two things at the same time, when to leave, who is waiting for an answer, what is due when there's no time left for it, a birthday without a present, a trip without a packed bag. Every name opens its own thing, and a quiet day is quiet: "Nothing until Dentist at 3."
- Under it at most one button, for something one tap settles: Directions, Reply to Kate, Move to tomorrow, Remind me to get one. Moving and reminding can be undone. "Not now" puts it away for good.
- If you like, a model you pick can put those sentences in better words (Customise, "How your day is written"). It gets the lines and nothing else, normally once a morning, and what it writes is checked against them: a wrong name, time or amount and you see Promptly's own words. Off until you turn it on.
- Morning summary: you can have the whole of it in the notification. Off unless you tick it, because it also shows on a locked phone.
- Invite someone: in Settings, This Promptly, People, type a name, say whether it's an adult, a child or a guest, and send a link or let them scan the code. No email address needed. They choose their own password and are in. The link works once, for a week, and you can take it back. You see who has joined and which steps they've done, never what's in them.
- Joining sets up the phone too, one thing on a page: a picture, the app, photo backup, notifications, their own password vault, the calendar, and a first message to you. Every page can be left for later, and what's left waits as one card on their Today. Started on a computer? It shows a code, and the phone carries on where they were.
- A child you invite starts with your default model only, so much of the assistant a day, no making pictures, and Study at a child's level. A guest gets messages and a little of the assistant. All of it can be changed under Edit.
- The assistant can tell an admin who has joined and what they still have to set up. It never makes or shows an invite link.
- Everything about a trip in one place: a trip now opens on an Overview with what's next and, below it, the emails, events, tasks, files, notes, saved places, photos and spending that belong to it, without you filing anything. Each says in a few words why it's there, like "Has booking number QX7K2P".
- The same for an event (in its details) and for a person (on their page): their emails, what's coming up, trips, tasks, notes and files with them.
- "Might belong": things Promptly isn't sure about wait at the bottom with Add and Not this. A no is remembered, for you only.
- On a shared trip or event everyone sees their own things only. Nobody sees your emails, files or photos there, and Add says who will see it.
- Ask the assistant "what do I need for the trip?" and it looks at all of that in one go. Rooms, Porch, Journal and Health stay out of it.
- Ctrl+K finds trips and people and opens their page.
- Chat: ask for your tasks the way you'd say it. "Paid the rego", "move the overdue ones to Monday", "remind me to ring the plumber tomorrow at 9": it finds the task by its words, and asks which one when two fit.
- Chat: "tell Sam I'm running late" writes Sam a message in Rooms, shows it to you and sends it when you press Send. It always asks first, also when posting in a room. Someone who isn't on your Promptly gets an email written for you to check and send, or you're given their number. If a name fits more than one person, it asks which.
- Chat: "cancel swimming" finds every swimming event in the next four months and asks which one, "paid the rego" ticks it off, and a reminder is written in the language you asked in.
- Chat: writes a new email for you to check and send, not only replies.
- Chat: puts things on a trip's packing list, and tells you what's still on it.
- Notes is a board now: the notes you're using, each as a card you can tick, play and read right there. What you keep at hand comes first, then what changed last. A note nobody touched for two weeks goes into a drawer (Home, Family, Trips: your own labels), and older ones fold into one line for each month.
- Notes: one line to write anything. "Oat milk and limes" offers to put them on the shopping list, "call the vet Thursday 3pm" offers a reminder, "Packing: passport, charger" makes a list, and anything else is a note.
- Notes: one shopping list. Recipes, the assistant, your voice and the Shopping list in Tasks all add to it, and what was still on the one in Tasks has moved over. Share it and you see who has it open and who got what.
- Notes: "Start shopping" fills the screen with one aisle at a time and keeps it on. Tick with your thumb, and the next aisle comes by itself. It works without reception: your ticks wait on the phone, and nothing two people do at the same moment is lost.
- Notes: things to buy find their aisle by themselves, soap and batteries too. Put one in another aisle and the list remembers. What you often buy is one tap away.
- Notes: ticks inside any note, between the words.
- Notes: ask your notes. Type "what's the gate code?" in the search box and press Enter: the answer comes from your own notes, with the note beside it. Nothing goes to a model before you press Enter.
- Notes: a date, a phone number, an address or a recipe in a note gets a button: Add to calendar, Save the contact, Save the place, Save to Recipes, Make tasks. It is found without AI. "Look closer" lets AI read that one note.
- Notes: "Earlier versions" in a note's menu, to look at them and put one back.
- Chat: change a note, take something off a list, be reminded about a note, put a label on it, and share it (it always asks you first). What it changed can be undone from its card.
- Notes: Ask stands beside an open note, and both can be used at once. "Ask about this note" is in the note's menu.
- Habits is one page now: today's habits as circles, and the last five weeks underneath. Tap a circle and it fills like water from under your finger. Tap a name for its month, where a tap puts a forgotten day right.
- Habits: the same circles stand above your tasks, on the board and in Tasks. Hold one to take it off there. The tile on the board is as high as its circles need.
- Habits: add one in a line, "read 20 minutes every evening". The picture, colour, days, time and the rest are one tap away.
- Habits: some tick themselves. Finish a workout, write in your journal, finish a lesson, or reach your protein, water, steps or sleep. Promptly offers it when you add the habit, and you can still tick it yourself.
- Habits: do one together. Ask the people you live with (not guests), and everyone gets a piece of the circle. They see that habit only, who's done it today and the days you all did; never who missed one.
- Habits: say it and it's ticked. "Did my vitamins and two glasses of water" works in any chat and out loud, and you can undo it.
- Habits: when one keeps slipping, Promptly offers one small change with a button, such as ten minutes at weekends. On Sunday it looks at whether any needs one. Ask "why does reading keep slipping?" for the same in a chat.
- Habits: rest one, or all of them, until a day you choose. A habit can have a smaller goal at weekends.
- Habits: a reminder has Done and Later on it. For something you count, Done adds one.
- Tasks: a repeating task has one choice, what happens if you miss it: keep it waiting, or start fresh next time. Starting fresh makes it a habit and brings the days you've ticked along. It goes back the same way.
- A habit you delete goes to the Trash.
- Contacts: everything about a person on one page, whichever app you come from: what's coming up, what's worth remembering, your last calls, emails and plans, your photos together and their details. Only you see it, and you can hide any part.
- Contacts: one Message and one Call button. Message opens a chat on Promptly if they're here, and otherwise a text or an email; it says which before anything is sent. Hold it for the other ways.
- Contacts: add someone by typing or pasting a line, such as "Nina, 0412 555 777, met at swimming". On an Android phone you can pick people from your phone, and only those are brought in. Someone you already have is added to, not added twice.
- Contacts: House, one group of people everybody at home sees and can add to, such as the plumber and the school. What you write about them stays yours. Guests don't see it.
- People, for admins: "Lives here", one switch per person. It opens what everybody at home shares, such as House in Contacts. Off for people invited as a guest.
- Contacts: groups are tabs on the list, each with Message all and Plan something.
- Contacts: "Priya is here twice" shows once at the top, with Join and an undo.
- Chat: ask "what should I know before I see Sam?" and it looks at your calendar, your email and what you wrote about them.
- Budget starts with one number: what's free to spend until payday. It's your pay, less your bills, what you save and what you've spent. Tap it to see how it was made, line by line.
- Budget: one box. Type "lunch 14.50", say it, or take a photo of the receipt. It works out the kind, adds it at once, also without a connection, and Undo takes it back.
- Budget: ask in the same box. "Can we afford tyres at 480?" is answered right there from your own numbers, without AI.
- Budget: set up in three questions. What you're paid, when the next one comes, and what has to be paid. A bank statement or Up Bank can fill it in, and neither is needed.
- Budget: one for the house. Ask someone in, and you both open the same budget, see everything in it and who added it. Your own budget waits for you if you leave.
- Budget: when a pay comes with money left over, it asks once. One tap saves it; otherwise it carries over.
- Budget: Up Bank's Savers, Covers, Forwards and round-ups count as what they are. Moving your own money is never spending.
- Budget: ask in a chat or out loud how much is free, or say what you spent. On a locked phone only after you unlock it.
- Budget: pays every week, fortnight or month, on the last working day, or more than one at once. One that's late or a different amount is taken as it comes.

### Changed
- Passwords has a new look, on the web, in Promptly for Windows and on Android. Four places: Vault, Check-up, Family and Settings. Tools you need now and then are together in More tools.
- Passwords: the check-up shows each login once, under its worst reason, and you work through it one at a time until you're done. It used to show the same login up to four times.
- Passwords: hold a line in the list, or right-click it, to copy its username, password or code, or share it, without opening it.
- Passwords: what you delete is in the Trash, and Restore brings it back, as in the other apps.
- Passwords: adding a login asks for the website and your username. The password is made for you, and the rest is behind More choices.
- Passwords on Android: a new phone needs only your vault password, then your fingerprint. Approving from another device and the recovery sheet are behind Other ways.
- Passwords: emergency access is now a trusted person, who helps you back in and never sees your vault. Whoever you had chosen is asked once whether they'll do that.
- Passwords no longer calls itself a preview. An admin can turn that back on in Settings.
- Health: notifications no longer name the medicine, doctor or vaccine on a locked phone, also if you used Health before. You can turn the names on again in Health's settings.
- Passwords: the setup key behind a one-time code is only shown when you ask for it.
- Passwords speaks of Promptly for Windows and Android and no longer of a browser extension, always says "vault password", and gives its preview warning once.
- Calendar, Chats, Clock, Files, Flashcards, Forms, Home, Journal, Maps, Photos, Places, Porch, Recipes, Tasks & Reminders, Trash, Trips, Workspaces and the store have the same calm top as the other apps: the name, its parts in one grey switch, one orange button for the main thing, and the rest under More.
- What you chose, or are on, is grey everywhere. Orange is for the one main button and small marks.
- Menus, dialogs, search boxes, buttons and empty pages look and move the same in every app, and grow from where you tapped.
- What you delete goes to "the Trash" in every app, and "Restore" brings it back. Before, some said "Recently deleted" or "Undelete".
- Deleting or archiving asks less and offers Undo instead, where it can be taken back.
- Files: Export, Star, Make a copy and Open in workspace are under More at the top of a document or a sheet, so the page itself has the room.
- Forms: Star, Share, Make a copy and Download are under More while you build one. The ready-made forms are in "New form".
- The travel app is called Trips and the board game app Games, everywhere. Your file and folder take the new name with them, unless you had named them yourself.
- Files: the top of the page says which folder you're in. In the Trash, under Devices and under Links there is no New button in the way.
- Workspaces: plainer words. "Chats read it" and "Keep chats out of it" instead of "context" and "indexing", and a whiteboard is always called a whiteboard.
- Recipes: sharing your groceries is the Share button of the page, no longer a second line in the menu.
- Clock: say the alarm or the timer you want with the microphone in the box, also in the browser.
- The list of AI models looks and works like every other menu.
- Hold a chat in the list, or a comment in Porch, on a phone: it comes forward, the rest steps back and the menu is beside it, as in Rooms.
- Signing in, choosing a new password, the second step and setting up a server have the look of the rest of Promptly, with larger fields on a phone.
- Tiles on the board ask only for the height they need.
- Plainer words and shorter sentences all through the app.
- Promptly for Android: its own screens (photo backup, the camera, offline maps, widgets) are in Promptly's colour, with darker small words that read better.
- Rooms: spaces became groups. The main room is the group's chat and the other rooms are its topics; voice rooms became group calls. Everything said, every photo and who can see it stayed as it was, and old links and notifications open the right place.
- Rooms: sending from another app of Promptly (a file, a photo, an event, a form) picks from your chats, newest first.
- Rooms: asking Promptly in a chat says beforehand exactly what it will see. If it can't answer, only you are told.
- Study: a wrong answer gets a nudge and another go, and the way is shown if you ask or miss twice. Nothing turns red and no score falls.
- Study: sums are worked out by Promptly itself, not by the AI. 0.5, 0,5, 1/2 and 2/4 are the same answer.
- Study: a whole small lesson is written at once, so the next step is there right away. If the AI can't be reached you still get something sensible to do.
- Study: reviews are the first minute of a lesson, not a separate pile. The entry quiz and the course map are gone; the course page shows the plan as a simple list. Your courses and everything you've learned are kept.
- Body & Health is now just Health, with two parts (Now and Records) instead of four tabs. New people pick two or three things to follow, and nothing has a goal until you ask for one.
- Health: one reading on its own is never called high or low any more. Only your average is held against the usual line. The warnings for a real emergency are as they were.
- Water is written down in Macros. What Health had moves along by itself, and Health still shows today's. Without Macros it stays in Health.
- The board's "Needs you" and the number on All apps come from the bell, so they always say the same.
- Every setting has one place and a plain name. What nobody should have to set has a good standard and is under More. An app's own settings are in the app, and linked from Settings.
- What an admin sets for everyone is in Settings, This Promptly. Links to the old Account and Admin pages lead to the new places.
- Projects tells your server when something that waited for you is answered, so it leaves the bell. Still only what kind of news, its title and the project's name, never code or paths, and Settings says so.
- Macros: Meals & Macros is now just Macros, everywhere. A diary you named yourself keeps its name.
- Macros: three calm pages. Today is a timeline of what you ate, Meals is what you eat often, and Progress starts with one sentence about your week.
- Macros: targets are three choices: lose, keep or gain, how fast, and how much protein. Every number is one tap further.
- Macros: the day ends at three in the morning, so a late snack still counts for the evening.
- Mail has a new screen: on a phone one bar with your places, search and Write instead of five, and an open email with Done, Later, Delete, Forward and Reply.
- Mail only makes a sound for people. Newsletters and receipts arrive quietly.
- Mail: one box to search or ask. Half a word is enough, each email says which folder it's in, and an answer always shows the emails it came from.
- Mail: after Done the next email opens on a computer; on a phone you're back at the list.
- Mail: the number on its icon no longer counts newsletters and receipts.
- Workout has three places now: Today, Plan and Progress. Your history is part of Progress, settings are under More, and old links still work. Progress opens with a sentence, such as "Stronger on four of your five big lifts"; the expert numbers are one tap further.
- Workout: the ready-made plans fit your days and your equipment, and an earlier plan can be put back.
- Windows app: Promptly, Projects and Browser look like one thing. The strip at the top is the same above all three and stays where it is when you switch, and the mark of the side you're on glides over.
- Windows app, Projects: the page lies on the same ground as Promptly's, with a dock under it: Start, your projects with how many chats wait for you, New, the box to find or ask, Plugins and You. In a chat the dock steps aside and leaves the room to your work; the small grey handle at the bottom brings it back, and "Keep the dock while working" keeps it there. The list of projects and chats is where it was.
- Windows app, Projects: the app opens on the start page, no longer in the last project. "Go on with" there leads back to it.
- Windows app: settings are lists of rows like in Promptly, and buttons, menus, dialogs, switches and fields have the same shape and movement everywhere.
- Windows app, browser: the same colours, corners and buttons as Promptly, and Ask is a sheet beside the page that says what it's looking at. Your tabs, bookmarks and the four layouts are as they were.
- Projects: a conversation with an agent is called a chat everywhere now, also in the browser's Ask and in what the app tells you. "Thread" is gone.
- Phone: Promptly, P Projects and P Browser have the same bar at the bottom, floating and round. In Projects it has the search and your own menu (light or dark, log out), and in a chat the message box lies in its place.
- P Browser: the bar has new corners, colours and movement and still does all it did. A long address keeps its end, which says whose site it is, and menus come up as a round sheet.
- Windows app, Projects in a narrow window: the start page with that same bar, everything else one tap away at the right, and the settings fit.
- The Ask panels inside the apps, Files, documents and Mail are now that one panel. It can do what each of them could. What you asked in an app before is under its ⋯ menu, "Earlier questions".
- Files: "Ask about this" and "Summarize" answer beside your files instead of taking you to a new chat.
- Ask finds the right email more often: it also looks for other words for the same thing, and between two dates.
- Everything is called the same everywhere: Ask, Trash, Settings, Apps. The Item Store is simply Apps, and every app says in plain words what you get.
- Every page starts the same way: its name, its parts, and on the left the way back to the board.
- Opening Promptly brings you to the board. Before, it was a new chat.
- Admin, settings, archive, trash, invites, feedback, light and dark, installing and logging out are in one menu behind your picture.
- "Item Store" is now "Get apps", and the page Account is called Settings.
- Unread and due counts are on the icons in the dock.
- Inside Promptly the parts of Photos, Porch and other apps are at the top on a phone, so there is one bar at the bottom, not two. An app opened from its own icon keeps its own bar.
- Recipes: timers in cooking mode are now real ones. They go on when you close the recipe, ring on any page, and show on your phone and in the Clock.
- A new look, first step: buttons, switches, lists, menus, dialogs and short messages are drawn the same everywhere. Buttons are softly rounded, plain ones are grey, and what you chose is marked in grey.
- Dialogs come up from the bottom on a phone, everywhere. Pull them down to close them, and they stay above the keyboard.
- Short messages at the bottom are one dark line with one button, such as Undo.
- Empty pages say so without a box around it, and grey waiting shapes only show when something takes longer than a moment.
- The colours of the web app, the Windows app and the Android browser come from one place (`design/tokens.json`), so they can't drift apart.
- Android widgets: all of them redrawn as one family. Each now has a shape for every size, down to a single place on the home screen: an icon and the number that matters, a line, a small list, or the whole thing. Nothing is cut off any more, also with large text.
- Android widget: Today shows what comes after the next event too, and the hours ahead when it's tall enough.
- Android widget: Macros (it was Meals & Macros) shows calories and protein as two rings, one in the other. The phone's widget picker shows Macros and Budget as they look now.
- Android widgets: Rooms and Porch and Mail list up to eight, P Maps shows Home and Work with their own pictures, Health's line grows with the widget, and Countdown's number fills it.
- Android widget: Notes puts cards of different heights side by side without gaps, and a card that's too tall shows its title.
- Android widgets: ticks in Tasks and Notes are round, and the pencil on widgets is gone. A widget's settings are in the menu when you hold it.
- Talk on a locked phone: everything that's yours now needs an unlock, not only email, files, photos and your timeline. That covers your day, calendar, tasks, notes, contacts, what it remembers, your own commands and every message it sends. It asks for the unlock when it needs one, and then carries on with what you asked. Timers, alarms, the shopping list, lights and music at home, and general questions work without. Locking the phone halfway through a conversation counts too, and clears it from the lock screen. Needs the new Android app for that last part.
- "Read me my day" reads the same sentences you see on Today, instead of counting things up.
- Today no longer says the same thing twice: what the sentences at the top say is left out of the rows under them.
- Today: "Finish setting up" and "Install Promptly" moved under the sentences about your day.
- Signing in with your name no longer minds capitals: "sam" finds "Sam".
- A trip's photo album now sits in its Overview. The itinerary and ideas are one tap away, and links to a trip open that trip.
- Chat: each message is sent with only the tools it needs, picked by its words without asking a model, instead of all fifty every time. Answers start sooner, cost less and mix tools up less often. If the pick was wrong, the model can bring in the rest itself.
- Chat: moving, changing or cancelling something in your calendar works from its name ("move the dentist to Thursday"). Days are read in your own time zone, the length is kept, and when two events fit it asks which one instead of picking. It also asks when the only one that fits is already over.
- Chat and the car's voice assistant: a yes to a change it asks about is for that exact event, task or person, named in the question.
- Chat: the line under an answer says what was done ("Moved Dentist and told Sam") instead of "ran 2 tool calls".
- Chat: small models, such as ones on your own computer, get a set share of tools, and long chats and looked-up text are shortened to fit, oldest first, and the model is told something was left out.
- Windows app, browser: a tab you drag stays on the bar and slides along it, into groups and among the pinned ones, instead of floating anywhere. Pull it clearly away, onto the page or the bookmarks, and it comes off as before.
- Windows app, browser: a bookmarks folder has no scroll bar. It is as tall as it needs to be; one longer than the window moves with the wheel and fades out where there is more.
- Notes: tap a line anywhere to tick it. It is crossed out and slides into the basket under the list. Changing, moving and removing lines is behind the pencil, and everything you remove can be undone.
- Notes: the search box marks the words it found.
- Notes: the long menu of a note is short now, with the rest one step further.
- Recipes: "Send to list" goes to your shopping list or another list in Notes. Sending it to Tasks is gone, so there is one list.
- Habits: what counts is how many of the last 30 days you did it. A missed day is one small gap; nothing goes back to zero, and part of the goal shows as part.
- Habits: a day of something you're giving up counts when you've ticked it. The clean days you had before are ticked for you.
- Habits: line pictures instead of emoji. Yours were matched where one fits, and kept where none does.
- Contacts: what you want to remember, questions for next time, gift ideas and notes are one short list with one box to write in. Everything you had is in it. Gift ideas come up before a birthday, questions before you meet.
- Contacts: calls, emails and plans together count as having been in touch by themselves, and so does the day of your last message in Rooms (only the day, and the assistant doesn't get it). You get a gentle line at the top, only for people you chose. The Keep in touch tab is gone.
- Contacts: a first name is never enough to say someone is on Promptly. It asks once if it's them, and remembers your answer.
- Contacts: people and their page are side by side on a computer, and the picture glides from the list onto the page.
- Budget: one page instead of four tabs. Bills, Where it went and Savings are one tap away; all purchases, charts, accounts, rules and the budget by month are in the menu. Nothing you had is gone.
- Budget: ten kinds for a new budget instead of forty. An older one keeps its own, with an offer to tidy them.
- Budget: a bank statement says what's new in it before anything is added, and only asks about its columns when it can't tell. What it doesn't know it asks one at a time, with four likely answers.
- Budget: bills are one calm list, by date. A bit goes aside from every pay, so a yearly bill is no surprise.
- Budget: line pictures instead of emoji, and no red.
- Today: the Budget tile and the brief say the same number. The brief speaks of money only on payday or when you're over.

### Fixed
- Passwords: a password saved in the very moment your vault was syncing could be replaced by the older one, and something you deleted could come back. Neither happens now.
- Passwords: a new vault password has to be a good one everywhere. Changing it used to take ten times the same letter, and Android took eight characters.
- Passwords: Back on a phone goes back one step and no longer leaves the vault, what you were typing survives a lock, and without a connection there's a Try again.
- Passwords: when what you copied couldn't be cleared, it says so and clears it as soon as it can. Notes and hidden fields are cleared too.
- Passwords: a login that asks for your vault password first no longer shows its one-time code in the list of codes.
- Passwords: with the phone on its side the list has room again.
- Passwords: with the wallet you can start typing to find something, as in the list. Closing the form for a new login only asks "Throw this away?" when you typed something.
- Passwords: when somebody who shares with you has new keys, Family shows the warning for it at once on Android, and no empty vault named "(can't open)" any more.
- Passwords: a vault with thousands of logins opens and searches at once. The check-up now works in small steps beside you, stops the moment the vault locks, and goes on where it was.
- Passwords: when the folder, tag or vault you were looking at is gone, you see everything again and not an empty list. The check-up of an empty vault on Android no longer looks for ever.
- Passwords: the vault no longer locks in the middle of your work because its sign-in ran out.
- Passwords: a wrong password for a file you bring in asks for the password again, not for the file.
- Settings: a short explanation above a list without a heading shows again.
- Notes: opening a shared note just as its owner took you off it said "isn't on this device yet"; it says what happened, and you can keep a copy.
- Notes: a title typed into a new note while it was still opening could land in its text.
- Chat: "No reply yet, send again" did nothing if you pressed it before the models had loaded.
- The last four questions that still came up as a browser's own pop-up (deleting feedback, a group, a connector or a search provider) are asked in Promptly's own window.
- Maps: a place without a date no longer says "Invalid Date".
- Maps: "3D buildings" no longer jumps back when you tap it while the map is still loading.
- On a phone, the bar of a running voice conversation shows once, on every page.
- Today no longer counts muted chats.
- Rooms: a video is called a video, not a file.
- Rooms: "Plan" from a message keeps the day that was named in it.
- Rooms: when somebody answers a plan, or it moves, everyone in the chat sees it at once. It used to need a reload.
- Contacts: a group you share with somebody is listed once, not once for every topic.
- A group call nobody joined isn't shown as a missed call.
- Macros: food always lands on today in your own time zone, unless you clearly name another day. The answer always says which day it used, and a wrong date from the assistant is put right.
- Macros: "same as yesterday" copies yesterday's food onto today.
- Macros: undoing a message takes back only what that message logged, and leaves the rest of the day alone.
- Macros: with years of days in the diary, logging by words takes about half as long as before.
- Mail: Send is always on the screen, also on the smallest phone with the keyboard open.
- Mail: the dot that says which mailbox an email is in has its own colour and place, so it's no longer mistaken for the one that says unread.
- Mail: coloured parts of some newsletters were missing, so white words stood on white.
- Mail: plain emails are easy to read in the dark.
- Mail: two mailboxes with nearly the same address no longer have names that look the same, and the bell says which mailbox an email is in when you have several.
- All apps: the button under what's new says how much more there is, instead of a lonely "Earlier".
- Mail: when a mail server says no to an address, you hear it right away, and an email that's being tried again says so above your list.
- Today never noticed that somebody was waiting for an answer to a real email, and missed bookings in them.
- Macros: with years of days in the diary, logging by words is as quick as in the first month, and the app opens at once. Days from long ago are fetched when you go to them. Going back to an earlier version, undo and "Keep a copy" still have every day.
- Macros: a meal you made a moment ago is known by its name straight away.
- Every app that keeps its things in a file: opening, saving and looking for changes from elsewhere take less work, most of all with years in it.
- Every app that keeps its things in a file: two changes at the same moment, such as one on the page and one from the box, go one after the other. A change whose answer got lost, or that was saved just as you closed the app, is never put in twice or on top of something newer.
- The dock marks the app you're in, also when you opened it from Files or a search. It used to mark Files. An app you open for the first time shows there at once.
- Promptly no longer pauses for half a second now and then while the server tidies its memory.
- With no reception, a page that is open stays open: Promptly no longer reloads itself when a part of it can't be fetched.
- **"Read me my day"** no longer ends with "That's it" when there was more than it had room for. It then says "The rest is on Today." Asked just after midnight, it now reads the whole new day.
- In every app kept in a file: what you change is on your device at once, and a change made without a connection finds its place again when another device changed the same list.
- Workout: no more "Rest day" on a day you trained, and a run without a plan shows on Today and in Calendar.
- Workout: a warm-up no longer marks an exercise as done, runs and classes don't count as sets for the legs, and yoga can be logged.
- Without a connection there is one message at the top of an open app, not three, and none over the buttons at the bottom.
- **"Read me my day"** no longer ends with "That's it" when there was more than it had room for. It then says "The rest is on Today."
- Windows app, Promptly side: in a low window Passwords no longer lies over the top edge of the dock.
- **Phone: calls ring on Android 16 even with other Promptly notifications waiting.** Android put the call in a bundle with them, which can silence it and keep the screen dark.
- Apps: Undo on one of the assistant's messages takes back only what that message changed. It used to put the whole app back to how it was then, so anything added since went too.
- Apps: an example in the assistant ("BP 128/82 this morning") goes into the box for you to change. Tapping it used to send it, which could log something that never happened.
- Every app that keeps its things in a file (Habits, Tasks, Meals and the rest): closing the page just as a change was being saved could add it a second time on the next visit, or take out the wrong entry. It's in there once now.
- Today: ticking a counted habit adds one, as it does in Habits, and unticking takes one off. It used to jump to the whole goal, then wipe the day.
- Budget: the amount a day counts every bill on its way, also after the end of the month, and it's the same number everywhere.
- Budget: a shop you go to often is no longer taken for a subscription. A charge that looks regular is a question, and counts after your yes.
- Budget: "27 dec" in what you type is a day, never an amount.
- Contacts: someone whose first name happens to be a username here is asked about ("Is this @ben on Promptly?") before Contacts says it's them or offers to call them. Importing people you already have fills in what's missing instead of adding them twice.
- Mail: on a phone, Send no longer runs off the edge of a reply.
- Rooms: when @promptly can't answer, the room no longer sees a technical error.
- On a phone, finding something works from Rooms, the Porch and Maps too.
- Faint backgrounds that never showed, such as the selected folder in Mail, are there now, in grey.
- Android widgets: App panel, Favourite people and Countdown have a real preview when you pick a widget.
- Talk: on a locked phone, an automation you had let open a door by voice could still run when the assistant picked it itself. A locked phone opens nothing now, however it's asked.
- Talk: asked what's on, it said the rest was on your screen when nothing was. Now it is, except on a locked phone.
- Settings where you pick a model (Suggestions, sorting mail) no longer have a big empty space in them: the list opens over the window.
- Today: when one part can't be read, the others still show, and it says so instead of calling the day empty.
- People, for admins: the menu of someone low on the screen opens upwards, so Delete can be reached.
- Windows app, browser: the icons of websites are there again from the start. They were saved all along, but the tabs and bookmarks could be drawn before the app had read them, and then stayed letters.
- Windows app, browser: bookmarks no longer lose their icons when old history is removed just after the app starts.
- Rooms: changing your answer in a poll right after voting counts. The second tap used to be lost.
- Without a connection, something that can't be loaded no longer reloads the page you're on and takes it away.
- Settings changed quickly one after another are all kept, such as three apps put in the dock in a row. One could undo another.

### Removed
- The sidebar, its narrow strip of icons, and the menu that slid in on a phone. Everything in them has a new place: see All apps and the menu behind your picture.
- Habits: the Stats and Review tabs, the scores and runs, and the warning after two missed days. The weekly reviews you wrote are still there to read, under More.
- Budget: the calendar of the next five weeks of bills. The list has the days, and bills are in Calendar.

## [0.73.0] - 2026-12-29

### Added
- Windows app, browser: a quick look at a link. Hold Shift and click it, or right-click it and choose Quick look, and its page slides up over the one you're on. Close it to carry on where you were, or keep it as a tab.
- Windows app, browser: a whole page can be translated where it stands, with one button in the address bar on pages in another language, or from the menu. Links and buttons keep working, one press shows the original again, and only what you scroll to is translated. Uses your Promptly's chat model.
- Windows app, browser: what's playing in a tab you're not looking at is shown under the tabs, with its name, pause, next where there is one, and a way to that tab.
- Promptly for Windows, Projects: a **Promptly** plugin. Your agents can use your own notes, tasks, calendar, files and other apps, with no key to give. A change is put to you first, also in a chat with full access, until you allow it. Agents never get Passwords, Rooms, Porch, Mail, Journal, Contacts, Body & Health or your browsing history. Your Promptly server needs this version too.
- Promptly for Windows, Projects: plugins for **Home Assistant**, **Unraid**, **GitLab** (also your own GitLab server) and **Databases** (Postgres, MySQL, SQLite and others; it only reads). You give the address of your own server on the same screen, and are told when a key would travel unencrypted.

### Changed
- Windows app, browser, and the browser extension: pages load faster, above all long ones and ones with many boxes. Passwords looks for boxes to fill when the page has a moment, and reads far less of it.
- Windows app, browser: a card or an address is filled right from the icon in the box, also in shops whose card boxes come from a payment company. It asks first and says what goes to which site. Before, you had to finish in the Passwords panel.
- Windows app, browser: links lose the bits that only follow you around (utm, fbclid and the like) when you open them in a tab or copy them. With ad blocking on, "Tracking in links" is now on from the start. Addresses on your home network, and links that are signed, are left alone.

### Fixed
- Windows app, browser: "The connection was cut" no longer covers a page that is fine. It came up when a load was only replaced by the next one, for a download, and for a link that answers with nothing. The page you were on now stays, and its address with it.
- Windows app, browser: a page whose connection really breaks off is tried once more by itself before you are told. A form you sent is never sent again that way.
- Windows app, browser: a tab that was opened only for a download says so, with a button to close it.
- Windows app and browser extension: the text in the Passwords menu and in the bar that offers to save was a quarter smaller than meant.

## [0.72.0] - 2026-12-28

### Added
- Home: a PIN for unlocking and opening. Off to begin with; whoever looks after a home sets it in Home settings. Then every unlock, and opening a garage door, a gate or an entrance door, asks for it, also in a scene. Locking and closing never do. It is kept as a slow hash, and five wrong tries bring a wait that grows to an hour.
- Home: an automation can unlock or open something, in a home with a PIN and only once someone who looks after the home allows it by typing the PIN. It then runs from its button, at a time or when a device changes. Starting one by voice, or through the assistant, stays off until you allow that too: a switch of its own that says which door and which words, and asks for the PIN again. It goes back to off when the automation changes, and a locked phone can never use it. The assistant itself still never unlocks or opens anything.
- Home: connect the Home Assistant you already have, with its address and an access token. The page shows how to make one, tries it, and says in plain words what's wrong when it doesn't work. It can be on the same machine, elsewhere on your network, or at an https address. Promptly only reads it and switches what you ask for; nothing in it is ever changed. It reconnects by itself, and devices and rooms you add there appear by themselves.
- Home: you choose what each card shows. While customising, tap a card: which sensor is this room's temperature, which speaker, which lights its lamp switches, and at the top of the page which doors, sensors and batteries to warn about. It's the same for everyone in the home, and for the assistant. Promptly never guesses between two sensors.
- Home: "This is a door", for a garage door or gate that's wired as a plain switch. From then on it's treated as one everywhere: held to open, asked for the PIN, and never switched by a scene, an automation or the assistant by accident.
- Home: Undo after a scene, and after switching a room's lights or every light. It puts lights, fans and plugs back and never unlocks or opens anything.

### Changed
- Home has a new page. It opens with how your home is in a few words ("All is well", or "Garage door is open" with the button that closes it), then your scenes, air con, doors, music and rooms. Each room is lit by its own lamps, in their colours and brightness: tap it to go in, tap its lamp for all its lights, or drag along it to dim them. Every device has a new panel with big, simple controls, and there is a search for finding one. If your home can't be reached, the page says so and shows how things were.
- Home: unlocking, and opening a garage door or a gate, takes holding the button down.
- Home: customising is by hand. Drag a widget to move it, pull its corner to resize it, and add from a gallery that shows your own devices as they are now. New widgets: every light at once, and your automations. The page you had set up is kept.
- Home: playing music by name now goes through Home Assistant's own Music Assistant integration, with the music services linked there. Without it, play, pause and volume still work.
- Home: automations have the new look, with what you say to start each one shown first and easy to change, also on a phone, and Run one tap away.

### Fixed
- Home: a scene that can unlock or open something asks "are you sure?" first, as the lock itself does.
- Home: an automation whose devices are gone says which ones and doesn't run, instead of failing halfway. Open it to point it at another device.

### Removed
- Home: the Home Assistant that came with Promptly, and its Music Assistant. The update stops and removes them; no other container is touched. Your home, its people, everyone's page, the PIN and your automations stay. What to do: open Home and connect your own Home Assistant, then point your automations at its devices, as anything that belonged to the old one is gone. The folder `data/home` is no longer used; the update leaves it for you to delete. `--with-home`, `--no-home` and the `HOME_…` settings for it do nothing any more.
- Home: adding and removing brands, and renaming or making rooms, from Promptly. Do that in Home Assistant, and it shows here. Linking Tidal in Promptly is gone too.
- Home: boxes for other homes, with a claim code. Connect a home elsewhere at its https address instead.

## [0.71.0] - 2026-12-28

### Added
- Promptly for Windows, Projects: **Plugins**. Connect other apps to your agents from one screen, such as Blender, Unreal Engine, Unity, Godot, Figma, GitHub, Linear and Notion, or add any MCP server yourself by its address or command. You sign in (or give a key) once, and it stays locked on your computer: agents never see it. For each plugin you choose the projects it is used in, and for each of its tools whether agents may use it, ask first, or not at all. Codex can't use plugins yet.
- Today: Suggestions. Promptly notices a dinner or an appointment in your email, a bill to pay, or a birthday coming up, and offers it with one button: into your calendar, or a reminder in Tasks. Nothing is added until you press it, and every one can be undone. Off until you turn it on and choose which model reads the email; only email in your inbox that names a day is read.
- Automations can start when an email arrives (from someone, or with words in the subject) and when a calendar event is coming up. Because other people write those, AI steps in such a run can't use connectors or open links they were sent.
- Projects: a repeat job can be one that only looks into something. It changes nothing and leaves a report to read, with nothing to merge, and it knows its earlier reports, so it does not tell you the same twice.
- Projects: you choose which other websites a repeat job may open. Ones it was refused can be allowed for the next time with one click.
- Projects: work on the projects of any of your computers from any other. In Promptly for Windows they are listed under the computer they are on, with the one you are at on top; a click opens one, and the work goes on where the project is. A computer that is off folds away and says since when.
- Projects on the phone and the web open on one list of all your computers' projects, and the way back from a project leads to it. It shows what each is doing and which needs you, and has a search.
- Projects: a new device or computer can be let in from any that already is, such as your phone. You get a notification, compare a number, and say yes; that counts at all your computers.

### Changed
- Promptly for Windows, Projects: a project's "Connectors" card is now "Plugins", with a switch for each one. Connectors you set up there before keep working.
- The orange outlines are gone, in Promptly and in Promptly for Windows: what you type in, choose, drag to or reach with the keyboard now has a quiet grey line. Terracotta stays for buttons, ticks and small marks.
- Promptly for Windows, browser: the Passwords icon shows a small grey dot when something is saved for the site, instead of an orange number that looked like a warning.
- Promptly for Windows, browser: a middle click (or Ctrl+click) on Back, Forward or Load again opens that page in a new tab behind the one you are on.
- Projects: letting in a device is safer. The number is now made from the keys of both sides, so nothing in between can pass for one of them. Devices you let in before stay let in.

### Fixed
- Meals & Macros, Health, Habits, Workout and Journal: the assistant logs on today, and on another day only when your message names one ("yesterday", "on Friday"). In a conversation that had been going for days it could take the day from an older message. When something is logged on another day, it says which.
- Promptly for Windows, browser: with the Full height layout the page no longer disappears while a menu is open.
- Photos: "Understanding your photos" no longer sits at 99% when only descriptions are left and they are paused (this month's limit is reached, or no model is chosen), or when a damaged photo can never have a preview. While it waits for something, the card says what.
- Automations: a run that came soon after an update or a restart could stop at once and stay "running".
- Today: the page could stop with "This page hit a problem" when a card appeared or disappeared at the wrong moment.
- Promptly for Windows: the app could stand still for up to half a minute when a device asked to open its projects, because it waited for Windows to show the notification. Nor does it any more while the disk is busy, such as with a big copy: logs and small saves no longer hold up its connections.

## [0.70.1] - 2026-12-27

### Changed
- Passwords in the browser: the list of logins on a page never opens by itself any more. There's only the icon in the box, and the logins show when you press it.

### Fixed
- Passwords in the browser: "Fill sign-in pages when they open" did nothing on a site with several saved logins until you had used one of them there. It now fills the one that fits best, and after that the one you last used.
- Passwords in the browser: a page is filled each time you come back to it. It used to be filled only once per tab, so a pinned tab was never filled again.

## [0.70.0] - 2026-12-27

### Added
- Desktop app, Browser: a fourth layout, "Full height". The tabs take the whole height of the window, like Chrome's vertical tabs, with the address and the bookmarks beside them.
- Desktop app: the browser's layout, the side of its tabs, the bookmarks bar and what a new tab shows can be chosen in the settings too, with a small picture of each layout.
- Themes: Promptly, Graphite, Midnight, Ocean, Forest, Plum, Rose and Slate, each light and dark, or colours of your own. Promptly's goes with your account to every device (Account, Appearance, or the palette beside the theme button). In the desktop app the browser and Projects each have their own, and the browser's goes to your other computers. The switch and the settings take the colours of the side you are on.
- Desktop app: a computer without Claude Code can use the Claude Code on another one of yours. Connect that computer to your Promptly account (Settings, General) and leave it on; its models are then in the chat beside the page on every computer you're signed in on. They read and use the tabs of the computer you're at, and get to no files on either one.

### Changed
- Desktop app: the switch between Promptly, Projects and Browser is calmer, and what marks the side you are on slides to where you go.
- Desktop app: the settings have a part for the app, one for the browser and one for Projects. The browser's long page is now six short ones, and what is about Projects has moved out of General.
- Projects has a new icon, `>_` on the terracotta tile, so it no longer looks like a second P: in the desktop app, on the web page and for P Projects on the phone (with its next version).
- Desktop app: the browser has an icon like the others, in the switch at the top and on its own windows. A window with only the browser or only Projects shows that icon in the taskbar, and so does the list you get by right-clicking Promptly there.

### Fixed
- Desktop app, Browser: when the engine behind the pages crashed, every tab stayed black until the app was quit. The pages, the passwords and the ad blocker now come back by themselves within a second, and so does the Promptly side.
- Desktop app, Browser: opening bookmarks with the middle mouse button or Ctrl and click keeps their folder open, so you can open several in a row.
- Desktop app, Browser: a page that opens in the background no longer takes the keyboard away from what you are typing.

## [0.69.0] - 2026-12-27

### Added
- PDFs: change what is already on the page. Press Edit, click any line or paragraph and type; drag it to move it, or change its font, size and colour. Pictures can be moved, resized, replaced and deleted too. A letter the PDF's own font doesn't have is set in the closest one Promptly has.
- PDFs: sign with one click. Draw your signature, type it or take a photo of one on paper; it is kept in your account for you only.
- PDFs: put pages in order by dragging them, also in a view of all pages. Turn, duplicate and delete them, add pages from other PDFs, pictures or blank ones, save some as a new PDF, or split one into several.
- PDFs: shapes, arrows, ticks, underline, strikethrough, pictures, and notes that can be answered. Everything can be moved and changed later, also after saving, and every step can be undone.
- PDFs: black out. What is under the box is taken out of the file, so it can't be copied or uncovered.
- PDFs: make scans searchable, make the file smaller (you see how small before you decide), save a copy with a password, and add fields for others to fill in.
- PDFs with a password open in Promptly once you type it.

### Changed
- PDFs have a new screen: the page in the middle, one slim bar with the tools, and options only for what you picked. Ctrl and the wheel, or two fingers, zoom.
- Desktop app, Browser: in the Sidebar layout the bookmarks are along the top, under the switch, instead of in the sidebar.

### Fixed
- Desktop app, Browser: with icons only in the Sidebar layout, the search button was missing and could lie unseen over the top of the page.

## [0.68.0] - 2026-12-27

### Added
- Desktop app, Browser: a new tab shows your Today from Promptly under the search box, and links on it open in the tab. The button in the corner chooses what a new tab shows: Today or not, and your bookmarks, the sites you use most, or neither.
- Today can be put in order on the page itself: press Customise, then drag cards where you want them, make one two columns wide, take one off with its minus, or add one back. The same page shows in Promptly and in the desktop app's new tabs.
- Desktop app, Browser: Tidy up, at the bottom of the tabs. It closes tabs you have open twice and puts the rest in groups by site, and one press undoes it. It shows only when there is something to tidy.
- Desktop app, Browser: the address box finds your notes and files as you type words, by asking your own Promptly server. It never asks for an address or in a private window, and Settings, Browser turns it off.
- Desktop app, Browser: opening a bookmark that is already open in another tab offers to switch to that one.
- Desktop app: right-click Promptly in the taskbar (or by the clock) and choose Multi, Promptly, Browser or Projects. Promptly, Browser and Projects open as windows of their own, without the switch; Multi is the window with all of them. A window remembers where you put it, and closing it gives that side back to Multi with everything still open.
- Desktop app, Browser: a menu of its own for the right mouse button on a page, with what you need there: open a link in a new tab, beside this page or in a private window, copy, search, ask about it, save it to Notes, save a picture, fill in a login. A video can play in a floating window that stays on top.
- Desktop app, Browser: find words on a page (Ctrl+F). A small bar in the corner shows how many there are; Enter goes to the next one.
- Desktop app, Browser: make a page larger or smaller in the menu, with Ctrl and + or -, or under the lock. It is kept for each site, and the address bar shows it while it isn't 100%.
- Desktop app, Browser: the lock beside the address also shows what the site may use, and can clear everything it saved on this computer.

### Changed
- Desktop app, Browser: when a page can't be opened, the tab says why in plain words and what you can do. When you are offline it loads by itself once you are back.
- Desktop app, Browser: a machine on your own network with a certificate of its own asks once. The browser remembers that certificate, and warns you if it ever changes.

### Fixed
- Phones: buttons at the right of the top bar no longer touch the edge of the screen, and the first tile of At a glance on Today lines up with the rest.
- Desktop app, Browser: choosing Promptly as the default browser could open an empty page in Windows Settings, because Settings kept an old list of apps. Promptly now closes Settings first, so it reads the list again.
- Desktop app, Browser: the lock beside the address was closed on sites whose certificate doesn't hold. It now shows a red warning.
- Desktop app, Browser: a tab shows that it is loading while it waits for the site's first answer.

## [0.67.0] - 2026-12-26

### Added
- Desktop app, Browser: the chat beside the page can use your Promptly apps. "Add this to my macros", "put that in my calendar" or "remind me to order more" goes where it belongs. You see what will be saved first, and one button saves it. It can also look things up in your apps, calendar and notes. Mail, Rooms, passwords, health documents, contacts and your journal stay out of it. Needs the server and the Windows app from this version.

## [0.66.0] - 2026-12-26

### Added
- Desktop app, Browser: Search, in the bar that shows when you select text. It looks up what you selected in a new tab beside the page; with the middle button or Ctrl it waits behind it.
- Desktop app, Browser: choose your search engine (Settings, Browser): Google, DuckDuckGo, Bing, Brave, Startpage, Ecosia, Kagi, or an address of your own. The address box, the start page and Search all use it.
- Desktop app: Promptly can be your computer's default browser. Windows lists it under Default apps, and Settings, Browser has a button that goes there. Links from other programs, and web pages saved on your computer, then open in Promptly.
- Desktop app, Browser: a whole tab group can be dragged by its name.
- Promptly for Android: a browser, P Browser, as an app of its own with its own icon. It can be your phone's default browser.
- Promptly for Android: Projects is an app of its own too, P Projects, and its notifications open there. Promptly on the phone no longer has the switch to it in its menu. If you don't use it, long-press Promptly and turn it off under Choose apps.
- Android browser: ads and trackers are blocked by uBlock Origin, which the app fetches from Mozilla's add-on store the first time you open a page. The shield beside the address shows what was blocked and turns it off for one site.
- Android browser: tabs you can group, pin, search and bring back, private tabs that leave nothing behind, find in page, desktop site, text size, downloads, print and save as PDF, history, and Clear browsing data. The address bar is at the bottom and moves out of the way while you scroll.
- Android browser: your bookmarks are the ones in your vault, and Promptly Passwords fills logins, offers to save new ones, and makes and uses passkeys.
- Android browser: sites can't ask for your location or send notifications unless you allow it in the browser's settings.
- Promptly for Android: tabs you send from a computer arrive on your phone, you can send one back, and you can see what is open on your other devices.

### Changed
- Promptly for Android is downloaded from Promptly's releases on GitHub now that it holds a browser (about 140 MB). The address on your own server stays the same and leads there, also for phones that update themselves.
- Desktop app, Browser: tabs are dragged the way bookmarks are. The others slide aside to make room, and dropping a tab on another makes a group, which asks for its name. Pinned tabs make room too.
- Desktop app, Browser: the bar by selected text shows for a single word too.

### Fixed
- Promptly for Android: connecting a phone no longer unticks P Passwords in Choose apps.
- Desktop app, Browser: the tab you drag shows under the pointer in private windows too.
- Desktop app, Browser: a link opened with the middle button sometimes came to the front. It always waits behind the page now, in private windows too.
- Desktop app, Browser: the menu of a bookmark in a folder was hidden behind the folder.
- Promptly for Android: on your home network each port is a service of its own, as in the other apps since 0.65.0: a login saved for 192.168.1.10 is no longer offered on 192.168.1.10:7878.

## [0.65.0] - 2026-12-26

### Added
- Desktop app, Browser: more than one profile, such as Personal and Work (Settings, Browser: "Use more than one profile"; off until you turn it on). Each has its own tabs, groups, sign-ins, history, bookmarks bar, chats and site permissions. Change profile from the button under your tabs, with Ctrl+Shift+M, or Ctrl+Shift+1 to 9. What you have now becomes your first profile.
- Desktop app, Browser: all profiles use your one Passwords vault: unlock or lock it once, for all. If you have several vaults, each profile can offer only some of them, and save new logins and bookmarks in the one you choose.
- Desktop app, Browser: private windows (menu, or Ctrl+Shift+N): a dark window of its own that keeps nothing once you close it: no history, tabs, cookies or permissions. Files you download stay. Your passwords are not filled in there, nothing can be sent from it to another device, and the AI chat can't see it. The ad blocker can't run there, so the browser's own tracker list stops most trackers and many ads instead.
- Desktop app, Browser: ads and trackers are blocked, from the start and on every site. The shield in the address bar says what was stopped on the page, turns it off for that site, or makes it lighter or stronger. Machines on your home network are left alone. Each profile has its own choices, and a new one starts with blocking on.
- Desktop app, Browser: Settings, Browser has a switch for all of it, the sites where it is different, sites in other languages, and more that can be hidden: cookie notices, newsletter boxes, chat bubbles and the like. Those are off until you turn them on.
- Desktop app, Browser: a page can no longer open windows by itself. Something you click still can, once per click. The shield shows what was stopped, opens it after all, or allows it for that site.
- Promptly for Windows: send a tab, or a whole group, to your phone or another computer. Right-click it and choose Send to, or use the arrow beside the address. It arrives behind what you're doing, also while the vault there is locked, and waits up to 30 days for a device that is off. Your server passes it on but can't read it. The phone's side comes with a later Android version.
- Promptly for Windows: "Keep my tabs in step on my computers" in Settings, Browser. Pinned tabs, named groups and browser settings are then the same on each computer where you turn it on, and you can see and open what else is open on the others. Off until you turn it on, and locked with your vault before it leaves the computer. With more than one profile, only the first is kept in step.
- Promptly for Windows: a list of your devices in Settings, Browser, where you can rename and remove them.
- A computer that was taken off your devices now says so when you open Passwords there, and can be connected again. It used to load for ever.
- Desktop app, Browser: a history of the pages you visit, kept on this computer. Open it with Ctrl+H or from the menu: by day, with a search, and you can remove one page, several, or everything from a site.
- Desktop app, Browser: the address box suggests as you type, from your open tabs, bookmarks, history and Promptly apps, and finishes addresses you go to. The start page's box does too. Nothing you type is sent anywhere before you press Enter.
- Desktop app, Browser: "Clear browsing data" (Ctrl+Shift+Delete) for the last hour up to all time: history, cookies and site data, saved copies of pages, and the list of downloads. Your passwords and bookmarks stay.
- Desktop app, Browser: choose how long history is kept (Settings, Browser): not at all, 7 days, 90 days, a year, or until you clear it. It is 90 days to begin with.
- Desktop app, Browser: bring your bookmarks and history over from Chrome, Edge, Brave or Firefox (menu, or Settings, Browser). You choose which one, and whether the bookmarks get a folder of their own or go straight on the bar. It says what came along and what didn't, importing again doubles nothing, and Undo takes the bookmarks away again. A short guide helps you bring your passwords.
- Desktop app, Browser: import a bookmarks file from any browser, and save your own bookmarks to one.
- Passwords: when a new device can't be added with only your vault password yet, the devices you already use say so and ask you to type it once.
- Desktop app, Browser: choose what sites may ask for (Settings, Browser): your location, notifications, camera, microphone and more, each "Can ask" or "Never". Location and notifications are on Never to begin with. Sites you said yes or no to are listed there to change or remove, and you can allow a single one, such as a map.
- Passwords: Promptly can fill sign-in pages as they open, for every login. Off until you turn it on in Settings, on each device. With several logins for a site it uses the one you used there last. It never signs in for you.
- Passwords: a second setting, also off, does the same on your home network, on pages without https.
- Passwords: when Promptly can't fill a sign-in page and you sign in there by typing a login you've saved, it remembers which boxes you used and fills them next time. "Forget what Promptly learnt about this page" is in the toolbar panel, under More, This page.

### Changed
- Desktop app, Browser: an address on your home network typed without its beginning, like nas:8080 or nas.local, opens with http, which is what such services use.
- Desktop app: Settings in the browser's menu opens the browser's own settings, by themselves instead of inside Projects. Settings that are only for Projects have their own heading.
- Passwords: the "Add this device" screen says how to need only your vault password there, and asks for it by itself as soon as that's possible.

### Fixed
- Passwords: sign-in pages whose button is a plain link, a label or a picture, or that have no button at all, weren't recognised. The same went for some routers' own sign-in pages.
- Promptly Passwords fills sign-in pages on plain http again, such as a router or server at home opened by its address. The panel said "No fields to fill on this page", or nothing at all happened.
- Desktop app, Browser: a bookmarks folder with thousands of pages opens at once. It used to hold the app up for half a second.
- Desktop app, Passwords: with two tabs on the same address, the panel could ask the hidden one. It said "No fields to fill", filled the hidden tab, or did nothing. It fills the tab in front now.
- Passwords: on your home network each port is a service of its own. A login saved for 192.168.1.10 is no longer offered on 192.168.1.10:7878, and one saved with a port is for that port only. To use one login on every port, set it to "Exact host". (On the Android app from its next version.)
- Passwords: filling a login saved as a bare home address, like 192.168.1.10, no longer warns that the page isn't https.
- Desktop app, Browser: services on one home server each keep their own icon, by port, in bookmarks and tabs. They used to share whichever loaded last.
- Passwords: showing it which boxes to fill now counts for that port alone, so the apps on a home server no longer share one answer. Showing it again replaces the earlier answer.
- Desktop app: the conversation no longer jitters by a pixel while you type in the chat beside the browser.
- Promptly for Windows: when another program moved the maximised window (PowerToys FancyZones does), the top of the row with Promptly, Projects and Browser was cut off. The window now puts itself back.
- Desktop app, Browser: middle-clicking a bookmark in a folder long enough to scroll did nothing. It opens in a new tab now, like in a short folder. The start page's shortcuts can be middle-clicked too, and so can a tab in a long list, to close it.

## [0.64.0] - 2026-12-24

### Added
- Passwords: a new computer or browser you sign in on needs only your vault password. For this your server keeps your Secret Key, locked with that password and with a key that's in no backup. It works once you've typed your vault password on a device you already use, if the password is rated Good or better. Turn it off in Passwords, Settings, New devices. The Android app still needs another device or the recovery kit.
- Passwords: ten wrong vault passwords on new devices lock adding devices. Four are free, then each means a longer wait. Your other devices keep working, and any of them can lift the lock.
- Admin, Passwords: people who are locked out of adding devices are listed. Unlocking sets a new Promptly password for them, which they change when they sign in.
- Promptly for Windows: downloaded from your server, it opens that server the first time by itself, with no address to type.

### Changed
- Promptly for Windows: one vault for the whole app. Opening Passwords on Promptly's side shows the same vault as the browser, light or dark like Promptly, and it connects by itself. Signing out of Promptly locks it, and somebody else signing in never sees the last person's vault.

### Fixed
- Promptly for Windows: the app could freeze when Promptly's page asked it for something while the window was busy.

## [0.63.0] - 2026-12-24

### Added
- Promptly for Windows: one app with your Promptly, a browser and Projects in it. Projects, for AI coding agents, is off until you turn it on in the app's settings. It stays on if you already have projects.
- Desktop app: a Browser side beside Promptly and Projects. Three layouts, tabs on either side, pinned tabs that stay on their site, groups, up to three pages side by side by dragging a tab onto the page, and tabs that sleep to save memory.
- Desktop app, Browser: pages side by side are one item in the tab list, with their names next to each other. Drag its handle to move them together, right-click and choose Unsplit to take them apart, or drag one page out as before. Only tabs of the same group go side by side, and a split moves into a group as a whole.
- Desktop app, Browser: bookmarks can be dragged into any order, into a folder, or onto one another to make a folder. A folder opens when you hold something over it. Drag a tab onto the bar to keep the page. Right-click to rename, edit, open a whole folder or remove, with Undo.
- Desktop app, Browser: a Promptly folder at the start of the bookmarks opens your Promptly apps (Rooms, Mail, Tasks and the rest) in a tab of their own, already signed in and without Promptly's sidebar. You choose which apps are in it. With pages side by side, the app opens in the one you are on.
- Desktop app, Browser: your passwords are built in. The key in the address bar shows how many logins you have for the site and opens them; it fills, saves new ones, gives 2FA codes and makes passwords. Set-up is one button, as the app already knows your server. The key at the bottom opens the whole vault in the page's place, and closes it again.
- Desktop app, Browser: Windows Hello. After you unlock once, turn it on and your face, finger or PIN opens the vault from then on. It also confirms passkeys, which are asked for in a sheet over the page. Your master password still works.
- Desktop app, Browser: the vault locks when the computer locks, sleeps or the app quits, and not on a timer unless you set one.
- Desktop app, Browser: a chat beside the page (the sparkle button or Ctrl+Shift+E). It reads the page you're on, opens others, clicks, fills in forms and puts pages side by side to compare. It asks before it sends, changes or deletes anything, and leaves signing in and paying to you. It runs on your own Claude subscription through Claude Code and starts with Claude's middle model; pick another and make that the standard one. Each tab or group has its own chat, and earlier ones are in a list.
- Desktop app, Browser: the chat can have your name and address filled in from Passwords. You choose which, they go straight into the page, and the chat is not told what they are. It cannot see your vault, Rooms, Porch or Talk.
- Desktop app: tie a group of tabs to a project. The chat beside them is then that project's own chat, the group carries its icon, and the project can open more tabs there. In Projects, a button lists its tabs and opens them again after the group was closed.
- Desktop app, Browser: choose when the vault locks in the menu (three dots, Lock the vault), up to never. Never also keeps it open after a restart.
- Desktop app, Browser: move the window by any empty part of the tab list, not only by the top bar.
- Desktop app, Browser: Bookmarks has its own place in the vault, and bookmarks are kept the same in every browser you use Promptly Passwords in.
- Recipes: a recipe page made for cooking. Long paragraphs are split into short numbered steps, each step shows the ingredients it uses, times in a step are timers you can tap, and ingredients keep the sections the recipe had.
- Recipes: temperatures and amounts are shown for where you live: °C or °F first (with fan and gas mark where people use them), grams and ml or cups and ounces, and your own size of cup and tablespoon. The recipe keeps its original words, and "As written" shows them.
- Recipes: your recipes are foods in Macros. Search for one or pick the new Recipes list, then log half a serving, one or several. It always reads the recipe as it is now, while days you've already logged keep their numbers. A recipe with no nutrition offers to have it estimated.
- Recipes: saving a recipe that's already there tells you and opens the one you have. A page with several recipes asks which one you want. Pages that don't label their recipe for other apps can often be read too.
- Chat can save a recipe to Recipes from a link, from text you paste, or from one it wrote for you, and sets the app up if you haven't used it yet.
- Desktop app, Browser: save from the side chat. "Save this recipe" puts the page's recipe in Recipes, and asks which one if the page has several; you can also paste a recipe as text. It can save a note, a document or the page as a PDF, and a clip for the project the tabs are tied to.
- Desktop app, Browser: select text on a page and a small bar shows a price in your own money, a measure in the units you use, or a time on your clock. It can also translate the text, ask the chat about it, or save it to Notes, Files or the project. Turn it down or off under When text is selected in the three-dot menu, where you also choose the currency and language.
- Desktop app, Browser: Save this page to Files, in the three-dot menu, keeps a page as a PDF.
- Desktop app: a new version is announced in a bar at the top, whichever side you're on: "Promptly 0.5.0 is ready", with Restart now and Later. It is downloaded beforehand, so restarting takes a few seconds, and it warns you if chats are still working. It looks for one every hour.
- Projects: links to this computer open in the app's own preview, which keeps you signed in. An agent can open a preview itself, and take pictures of a page at phone, tablet or desktop size, or of one part of it.
- Projects: say what kind of app you're building, or let the orchestrator work it out. It starts the app for you to try, and each helper runs its own copy with its own data.
- Projects: questions from an agent are cards with buttons that stay under "Needs you" until you answer, also after a restart. "You decide" hands the choice back.
- Projects: a finished plan ends with a card that says what was built, what nobody tried and what is still open, with buttons to try it and to push. Plans run by themselves, or step by step with Fine-tune.
- Projects: less use of your subscriptions, with a limit for each plan, lighter reviews and helpers that load only what they need. You can see what each project used.
- Projects: a notice when an installed agent is out of date, with a button to update it.

### Changed
- Projects: an agent's steps are folded into one line, helpers show as a small strip in the chat, and Full access no longer asks. After a rewind the agent is told about it, and the rewind warns you about commits made since.
- Promptly Projects is now part of Promptly for Windows. An installed copy updates itself into the new app, with your projects, chats and settings as they were. The name and icon change to Promptly's, so pin it to the taskbar again if you had it there.
- Install apps offers Promptly for Windows on a Windows computer. The separate icons for single apps, Passwords for Windows and the browser extension are still there under More.
- Meal Planner is now Recipes. It opens on your recipes, with This week, Groceries and Kitchen beside them. Everything you had is still there, and old links, shares, reminders and home screen icons keep working. A file you'd named yourself keeps its name.
- Recipes: a metric grocery list gives flour, sugar, rice and other dry goods in grams, however the recipe measured them, so "2 cups" and "100 g" of rice become one line.
- Recipes: cook mode shows the section you're in, what the step needs and what comes next, in larger type, and works from the keyboard.
- Android: the P Meal Plan icon is now P Recipes, with a new picture (Android app 1.20.0).

### Fixed
- Recipes: a pasted recipe that ends with the address it is from no longer gets that address as its last step.
- "Recipes" in the Ctrl+K search opened Macros.

## [0.62.0] - 2026-12-23

### Added
- Promptly Projects for Windows installs from your own server: open Install apps on a Windows computer and choose "Install Promptly Projects". Once it is connected to your Promptly, the app also gets its new versions from there. It downloads them quietly and puts them in place the next time it starts, never while agents are working, and only if they are signed by the app's maker.
- Repeat jobs in the Promptly Projects app: a nightly security audit, or any task of your own, done by itself in a copy of the project and kept for you to merge. You choose the days and the time, or have it start shortly before your subscription's weekly limit resets, and which subscription and model it uses.
- Your projects from your phone. The Promptly Projects app on your computer can open its projects to your own Promptly account (Settings, General, "Open these projects in Promptly"). While that computer is connected, a switch between Promptly and Projects appears at the top of the sidebar here, on your phone and in any browser: talk to your orchestrator, watch its helpers, read the changes, and approve or answer what they ask. A notification says when an agent needs you, finishes or fails while you are away from the computer (Account → Notifications, "Projects on your computer"), and opens that chat. Each phone or browser has to be allowed once at the computer, where both show the same code, so somebody who has only your Promptly password can't open them. Terminals, settings, adding projects, editing files by hand and giving an agent full access stay at the computer. The computer has to be on and awake, and Promptly has to be opened over https. Updating needs the new `nginx.conf` as well.
- Chat with the agents on your own computer. The Promptly Projects app can lend the agents you have there (Claude Code, Codex and others, each signed in by you) to your own Promptly account, so they are in your model picker on your phone and everywhere else. Turn it on in the app (Settings, General), then say yes in Account → Devices. Only you see them and only your own chat messages go to them. In a chat they can use Promptly's own tools (web search and whatever else you allow there) and nothing on your computer: no files, no commands. They are there only while that computer is on and connected. An admin can switch it off for the whole server with `COMPUTER_MODELS_DISABLED=1`.
- The sign-in page's public check (`/api/auth/sso-status`) now also says which site the single sign-on button leads to. That is what anyone sees by pressing the button; nothing else about the provider is given out.

## [0.61.0] - 2026-12-22

### Added
- Mail: replies are written in the conversation, in a light box beside the newest email, instead of a floating window. "Open in its own window" on the box pops it out. Open another email and a half-written reply waits along the bottom, attachments included; come back and it's in the conversation again. "Where replies open" in Mail settings brings the floating window back for good. Phones are unchanged.
- Mail: "Newest email in a conversation" in Mail settings: at the top (as now) or at the bottom. The reply box goes with it, and with the newest at the bottom a conversation opens there.

### Changed
- Mail: conversations are laid out flat, one email after another with a line between, instead of in boxes. Each open email shows the sender's address and has its own Reply, Reply all and Forward beside the time, and your own emails show your Promptly picture.

## [0.60.0] - 2026-12-22

### Added
- Setup: a GIF search step in the setup wizard and on the "Finish setting up" list. Pick GIPHY or KLIPY, paste its free key, and it's tried and turned on in one go.

### Changed
- The sidebar scrolls as one list, pages and chats together, so a short window no longer leaves the chats a strip two rows tall.
- Mail: downloading an attachment shows it working, ticks when it's done and says the file is in your Downloads folder.
- Mail: in a conversation, the copy of earlier emails under a reply is folded away behind a "…" button, so each email shows only what's new. Forwards stay whole, and what you send still carries the quote for other people's mail apps.
- Mail: a conversation shows the newest email first, and each email's Reply, Reply all and Forward sit above it.
- Admin → Rooms: saving a first GIF key also turns GIF search on.

## [0.59.0] - 2026-12-21

### Changed
- Passwords in the browser: the menu on the page opens by itself only in sign-in and code boxes, and in a password box where you're choosing a new one. Names, emails, addresses and cards get a small Promptly mark at the end of the box; press it, or the down arrow, to see what can go there.
- Passwords in the browser: the toolbar panel is simpler. It shows this site's logins, your favourites and one row for everything else; bookmarks, tabs and history, and the page tools moved under More.
- Passwords in the browser: the passkey window has a new look, with the account on a card, a larger PIN box and the two ways out as small links, and it sizes itself to what it's asking.
- Passwords: the vault's sidebar keeps Aliases, Sends, Bookmarks, Tabs and history, Archive and Activity under More.
- Study: the next step is written while you read the feedback on the last one, while you read an explanation, and during reviews, so there is less waiting between steps.

### Fixed
- Passwords: passkeys brought over from Bitwarden that were made before March 2024 could be refused by strict sites. Those sites were told the passkey wasn't backed up, and Promptly said it was, which such a site takes for a different key. They now keep saying what they said when they were made, in the browser extension (0.2.8) and Promptly for Android 1.19.1.
- Passwords in the browser: pressing a site's passkey button again, or a site calling off its first request, no longer fails because an earlier passkey window is still open. The new window takes its place.
- Passwords in the browser: when a site refuses a passkey brought over from another manager and asks again, the passkey window offers to sign in the other way, and remembers it.
- Passwords in the browser: sites no longer hide their passkey button on a computer without fingerprint, face or Windows Hello.
- Passwords in the browser: sign-in boxes are filled on many more real pages. Boxes deep inside web components (Home Assistant's sign-in is built this way), on frosted panels (Box), under a finished animation (Stripe), see-through until clicked (Netflix), in front of a page's background picture (ClickUp) or with the button outside the form (Zoom, Zoho) were recognised and then refused, or missed. Steps a page shows with a style change alone are noticed too.
- Passwords in the browser: when a cookie notice covers the sign-in box, the panel says so instead of "No fields to fill on this page".
- Study: your answer is saved the moment you send it and marked in the background. A slow model, a dropped connection, a proxy's time limit or a server restart no longer loses it: leave the lesson and the marking is there when you come back.
- Study: a failed try at writing a test-out or an end-of-unit task no longer skips it for the rest of that lesson.

## [0.58.1] - 2026-12-15

### Fixed
- Chat: a message's three-dot menu, its model menu and its stats pop-up no longer get cut off at the edge of the message.

## [0.58.0] - 2026-12-10

### Added
- Mail: you choose how long Undo send lasts (5, 10, 20 or 30 seconds) in Mail settings.

### Fixed
- Mail: an email that hasn't gone yet now shows at the top of Sent, with its countdown and Undo, then "Sending…", or a note that it's being tried again. Before, a new email that was slow or failing to send was nowhere to be seen until it had failed five times.
- Mail: when a mailbox stops accepting its password, the notice has an Update password button, and the mailbox's sheet puts the password first (with where to get a new Google app password). The way to change it existed but was buried under Manage mailboxes.
- Tasks & Reminders: ticking a task off in the app now clears its reminder card in the corner (and updates Today) straight away. It used to stay for up to five minutes.
- Mail: an email that couldn't be sent now says why (password refused, address refused, too big, server unreachable, connection closed) instead of only "Couldn't send this message."

## [0.57.1] - 2026-12-08

### Fixed
- Study: a written or end-of-unit answer could fail to be marked every time ("origin web server returned an invalid or incomplete response"). The model was writing nothing because its allowance went on thinking; an empty answer is now asked again with more room, and a model failure reaches the learner in Study's own words instead of the proxy's error page.
- Study: when Promptly gives no answer while marking (a restart, a dropped connection), the lesson says so in plain words instead of the proxy's own error text, and trying again shows the marking the first try earned instead of skipping past it.

## [0.57.0] - 2026-12-05

### Added
- P Maps: 3D buildings, as a choice that is off until you turn it on (the Map layers button on the web map; the menu on Drive and the trip options sheet on the phone). Zoomed in close, buildings are drawn as solid blocks from the heights already in your own map, on the light and dark maps alike, with the route and where you are always drawn over them. The blocks are slightly see-through, so the road you are on and the one you are about to turn into still show behind a tall building. On the web the map leans over while a route is showing, with a horizon behind it. The choice is yours alone and follows you between the web and your phone, and it works with offline areas. Nothing new is downloaded and nothing leaves your server. On the phone this needs the next app version.

### Changed
- P Maps driving: leaving the route at a slip road or a fork is noticed a few seconds sooner. Before, you had to be well clear of the road before a new route was asked for; now moving at speed, pointing clearly away and getting further out is enough. Slow driving, a vague GPS fix, a wide road and a gentle bend don't set it off.
- P Maps driving: a GPS position you couldn't have reached since the last one (a stray fix hundreds of metres away) is left out, so it can't skip a turn or set off a new route. Coming out of a tunnel or a long gap is still believed.
- P Maps driving: the lanes on the turn card (phone and Android Auto) are only shown when they tell you something: two or more lanes, at least one to be in, and none lit for a way it doesn't go.
- Calls: the sound of a call ringing you on the web is now four soft, low, bell-like notes with a long pause between rings, starting quietly, in place of the fast high beeps.

### Fixed
- P Maps driving: the traffic delay on the arrival bar is no longer cut short ("+1 mi…"). It has a line of its own under the time and distance when there is a delay, and a screen reader now reads it out too.
- Rooms: photos that showed on one device but not another. Three causes: a tab or the app left open for more than half a day kept picture links that had stopped working (it now gets fresh ones by itself); a phone's HEIC photo opened full size as a broken picture in Chrome, Firefox and on Android (it now opens the copy every browser can show, with the original still there to download); and a photo that arrived without a type, as phones' file pickers and Windows often send them, was shown as a file to download instead of a picture. A picture that still can't be drawn says so rather than showing a broken image.
- Calls: a call no longer ends when one person loses signal for a short while. Their place is now held for about a minute and a half (it was about half a minute), the other person sees "Waiting for … to reconnect…", and the call picks up again as soon as signal is back. On Android the app now reconnects the moment the network returns; on the web it keeps trying for two minutes, up from thirty seconds.

## [0.56.1] - 2026-12-02

### Changed
- Mail: unread emails stand out in the list: bold with a dot beside the sender, while read ones are greyed.

### Removed
- Projects (the early, off-by-default feature that let AI work in a folder on your own computer) has been taken out for now. Its admin switch, page and server routes are gone. Nothing you could use is lost: the program that connects a computer was never released. The work is kept on its own branch to come back to. Its database tables, which were empty, are removed too.

## [0.56.0] - 2026-12-01

### Added
- Projects: each member of a crew is now one agent with a name of its own ("UI builder"), and the same model can be several members. On the crew map a node's main line is the member's name, with its job above and its model below; the member's panel starts with Name, and "Good at" is now one optional line called "Use it for". "+ Add" gives the new member a name ("Builder 3") that you can change. Names must be each member's own, up to 40 letters; a blank one is filled in for you.
- Projects: the simple crew setup says how many. For builders and scouts, choose 1 to 8 on a model; each one is saved as a member of its own with a name.
- Projects: the orchestrator gives each job to a member by name, and its team sheet lists every member: name, job, model, what to use it for and who reports to it. It can only use the members that report to it, and a builder with a team only its own; a job sent past that is refused and says why.
- Projects: each member keeps a short notebook for this project (up to 1,500 characters): what it built, which files are its area and the conventions it chose. Every job still starts fresh, with the member's instructions and its notebook. The member writes the notes itself at the end of its report, under "Notes for next time", so they cost no extra call to the model, and they are kept only when the job ended well; if it wrote none, Promptly adds one line from the job's record. A fallback model that takes a member's job over reads the same notebook. You can read a member's notebook under "More" on the crew map.
- Projects: the Crew tab says who has each job (the member's name, then its model), lights exactly the member that is working even when two members share a model, and shows how many more jobs are waiting for a member.
- Projects: the AI can propose a team. When a request would go better with a crew, it shows you a card with the team it suggests (who leads, who reports to whom, what each is good at and its instructions), a rough word for the cost, and three answers: "Use this team", "Change it" (the crew map opens with the team in it) or "Keep it simple". It can only suggest models you may use, nothing is saved until you answer, and no work starts until you do.
- Projects: saved teams. Keep a project's crew under a name and start another project's crew from it. A saved team is put in the crew form and saved there like any crew, so every model is checked again.
- Projects: a crew can be a tree. "Advanced" setup is a map: the orchestrator on top, members under it, and members under a builder (a head), up to three levels and 16 members. Click a member to change its model, its job, what it is good at and your own instructions for it; your instructions are added to what Promptly tells it and can't change its tools, budget, model or rules. "Simple" is the form as before. A project with no crew asks which of the two you want.
- Projects: a head runs a team of its own. It hands parts of its job to its own members only; their work lands in the head's copy first and reaches your folder when the head's job passes its check and lands. Stopping a head stops everything under it, a head can ask you a decision for its own part of the work, and you can set the most a head's branch may spend. It needs a Promptly Desktop that can keep a team's work inside its head's copy; an older one says "update Promptly Desktop" and the rest works as before.
- Projects: the Crew tab's map shows who reports to whom and lights up whoever is working, and a head's jobs are listed under the head's job.
- Projects: the crew map is drawn as a real tree. Lines join each member to the one it reports to and nothing wraps onto another row (a wide crew scrolls sideways). One "+" on the line under a member adds a member who reports to it, the same at every level; a member opens beside the map to be changed or removed. Nodes say the job first and the model without its maker's name in front, and a head says how many it leads. The dialog is wider while the map shows.
- Projects: the crew map has a big canvas. The dialog fills most of the screen while the map shows, the whole crew is zoomed to fit however large it is, and there are zoom in, zoom out and Fit buttons; drag the background to move around. "+ Add" sits in the row where the new member will appear.
- Projects: the panel beside the conversation can be resized by dragging its edge (or with the arrow keys; double-click for the default), and it keeps its width next time. The preview can be widened to nearly the whole page and back.
- Projects (early, off by default, admin accounts only): the groundwork for letting Promptly's AI work in one folder on your own computer. An admin turns it on in Admin > Projects. You can then connect a computer (it shows a short code, you type it in and allow it), choose a folder on that computer, and make a project with a budget in dollars, which is required. The AI does not work in a project yet, and the part of Promptly Desktop that connects is not released yet.
- Projects: a project is its owner's alone. Another admin can't see or open it, it never appears in anyone else's list, and no admin page shows projects, folders, computers or what a project cost. A connected computer only ever takes requests from the person who connected it, and can be removed at any time, which cuts it off at once.
- Projects: the server never stores or sends a location on your computer. A folder is chosen in a window on the computer itself and is known to the server only by a made-up id and its name. (Later in this release: the computer may also tell the server the folder's path, only so it can be shown to you. Nothing is ever opened or addressed by it.)
- Projects: you can now open a project and ask for work to be done in it. One AI agent reads and changes files in the project's folder and runs commands there, through your connected computer. You see each step as it happens, with a command's output as it is printed, and you can stop it at any moment, in the middle of a command too. (The program for the computer itself is still being built; until it is, this works only against a test stand-in.)
- Projects: honest results. A project can have a check command (for example its tests). Promptly runs it itself after the AI says it is finished, and a prompt is marked "Checked" only if that check passed on the folder exactly as it was left. If the check fails, its output goes back to the AI to fix, twice at most. With no check command the work is marked "Not checked". The summary of what was done (files changed, commands run, cost) is put together by Promptly from its own records; the AI's own closing words are shown separately and labelled as such.
- Projects: the budget is kept. Before every AI call the most it could cost is set aside against the project's budget. When the budget would be passed, the work pauses and asks you to raise it or stop; nothing more is spent until you answer. A model with no price can't be used in a project, and the message says where to set one.
- Projects: rewind. The folder is saved before each prompt. "Rewind to here" in a project's history puts the files back to how they were before that prompt (the later prompts stay in the list, greyed out), and it can be undone until you ask for something new. The page says what a rewind can't put back: anything pushed or published, databases, and files the project ignores.
- Projects: work survives interruptions. If your computer goes away, the work waits and carries on by itself when it is back. If the server restarts, the work picks up from its last finished step (at most twice by itself, then it asks); a command that was running is never run a second time. If the AI service is busy, it is tried again a few times before the work stops with a plain message and a Continue button.
- Projects: the AI is given your rules at every step (a file called PROMPTLY.md in the project folder, if you make one), plus a short log of decisions it has recorded and a list of what is still to do. You can see both lists in the project and strike a decision.
- Projects: the folder's files can be looked at (read-only) from the project page, and each prompt lists the files it changed with their differences. Works on a phone: Chat, Files and History tabs.
- Projects: values that look like secrets are hidden. Keys, tokens, passwords in settings-style lines, private keys and sign-in headers are replaced with "[secret hidden]" in every file the AI reads and every command's output, before any of it is stored, shown or given to the AI. The page says when something was hidden. The real value stays in the file on your computer, and the AI is stopped from writing the placeholder over it. Your own look at a file from the project page hides them too.
- Projects: faster looking around. When the AI asks to read, list or search several things at once, they are done together; changes and commands still happen one at a time, in order.
- Projects: when your computer has been away for more than a few minutes during work, the page says since exactly when and for how long, and that the work carries on by itself when it is back.
- Projects: the page now handles what Promptly Desktop says about itself. If you press Pause on the computer, the work pauses and carries on when you resume. If the computer's safety stop is on, the work stops and says the computer needs attention. If the sandbox stops under a command, it is started again but the command is never run a second time by itself. A folder the computer won't accept for a project is refused with its reason.
- Projects: the place on your computer where commands run is called the sandbox everywhere (it was called a work room).
- Projects: a small budget no longer pauses before the first step. What is set aside before each AI call is now what the call is expected to cost (the prompt being sent, plus what this project's recent replies have run to), not the most it could ever cost. The budget question is asked before a call when what is left is less than that. A reply that runs longer than expected still finishes and is counted in full; the summary says by how much, and only that one reply can go over.
- Projects: the AI may write longer replies. The limit is the model's own maximum where its provider's model list gives one (re-fetch a provider's models to pick it up), with a larger default than before otherwise.
- Projects: a new project needs a budget that can do some work. The smallest allowed is about ten steps at the chosen model's price ($1.00 when no model is chosen or it has no price), and the form says why. You can choose the model when you make the project.
- Projects: custom models still can't work in a project; the model list now says so in one line instead of just leaving them out.
- Projects: checks go further. A project can have up to five check commands; Promptly runs them in order after the AI finishes and all must pass for the work to be marked "Checked", with each one's result shown. You can give one request its own check ("A different check for this request"). And a project with no check is offered up to three found in its own files (a test, lint or type-check script in package.json, pytest, Cargo, a Makefile target): one tap saves it as the project's check; nothing is ever set without you choosing it.
- Projects: no more pause after a fixed number of steps. The AI keeps going until the work is done, the budget is reached or you press Stop. Instead it pauses, says why in plain words and offers Continue, when it is going in circles: the same command failing the same way four times in a row, the same change being made and undone, or several replies in a row that do nothing. Sending it a message saying what to try carries it on. A very high ceiling on steps remains only as a guard against work that never ends, and the page says so if it is ever met.
- Projects: a model that isn't using its tools (it writes tool calls out as text, or keeps making calls that make no sense) is stopped with a message that names the model and says to choose another. Choosing another model and pressing Continue carries the same work on with it.
- Projects: you can type while the AI is working. What you send is shown at once, marked "sent while it was working", and the AI reads it before its next step (never in the middle of a command). It doesn't start a new piece of work or a new rewind point: it is listed under the prompt it was sent during. If the work finishes before the AI reads it, it is asked as the next prompt; if you stop the work first, it is marked as not read. Stop still stops at once.
- Projects: a crew. A project can now be worked by several AI models at once instead of one. You choose which of your models may be used and what each one is: one orchestrator, which talks to you, plans the work and hands it out but never changes a file itself; one or more builders, which change files and run commands; and, if you like, a scout (reads and reports), a reviewer (reads each job after it lands and says whether it looks right) and an adviser (answers in words from files it is given). Two builders can be on two different models. The project page offers a crew with a suggestion worked out from your models and their prices; nothing is chosen until you press the button, and "Work with one model instead" takes the crew away again. A project with no crew works exactly as before.
- Projects: each builder works in its own copy of the project, so several can work at the same time without getting in each other's way. Nothing reaches your folder until Promptly lands it, one job at a time: it saves the folder, brings the builder's copy up to the folder as it is now, runs the job's check again if other work landed in between, and only then writes the result into the folder. If two jobs changed the same lines, or the check fails on the two together, the second job goes back to its agent with the other job's changes in hand (twice at most), and nothing half-done is ever written. A builder working alone works straight in the folder.
- Projects: you can see every agent. A Crew column (a Crew tab on a phone) shows a card for each one: its role, its model in that model's own colour, one line saying what it is doing right now, and what it has cost. Each agent has its own page with its brief, every step it took, its command output as it is printed, what it has changed in its copy, the reviewer's verdict, and buttons to stop that one job, give it new instructions, or hand it to another model of the crew. In the conversation the orchestrator's jobs are lines that change as the work goes: waiting, working, landed (with what shows it), sent back (and why).
- Projects: honest results for a crew. "Landed" is a state only Promptly sets, never something an AI says. The summary of a request lists each job from Promptly's own records (its state, whether its check passed, its files, its model, its cost) and what the whole request cost by model. What an agent wrote is shown to the orchestrator marked as that agent's words, and the orchestrator's own closing words are shown to you apart and labelled as such.
- Projects: who may be in a crew is checked when you save it and again every time an agent starts, against the models you yourself may use. Custom models can't be in a crew. A model that can't use tools can only be an adviser. A model whose provider doesn't say whether it uses tools is asked once, when you save, to call one harmless tool, and the answer is kept. A model with no price can't be in a crew, and the message says where to set one.
- Projects: when the AI service behind a model keeps failing, its job is handed to the fallback model you chose for that role, with a note of the work so far that Promptly writes itself from its record of the steps (what was asked, files changed, commands run, the last check). You can hand a job to another model yourself at any time, and a model that isn't using its tools is stopped with that offered.
- Projects: every agent's spending comes out of the project's one budget, and the hold before each AI call still works with several agents calling at once. When the budget is reached the whole request pauses and asks once; raising it carries every agent on from where it was. After a server restart, landed jobs stay landed and unfinished agents carry on from their own records.
- Projects: your own counts per model. Once a model has done ten checked jobs for you, the crew picker shows how many were clean (the check passed within two tries, no handover, not stopped or re-briefed by you, no malformed tool calls). Counts and a share, for your eyes only, never a ranking.
- Usage: every AI call is now recorded, one row each, in a usage ledger: who it was for, when, which provider and model, which feature made it, the tokens (cached and thinking tokens too, where the provider says) and what it cost. No message text, prompts, search words or places are ever stored in it. The per-day totals are fed by the same step, so the two always add up.
- Usage: a cost now says what kind of figure it is. "Reported" is the provider's own number, "estimated" is tokens times the price on file, "free" is a local model, and "unknown" means there was nothing to work a cost out from. Unknown is shown as Unknown, never as $0.
- Usage: a "What it was for" table on your Usage screen and on the admin Analytics screen: chat replies, helper agents, memory, search indexing, automations, mail sorting and the rest, each with its calls, tokens and cost.
- Admin > Analytics > Costs and model prices: a price table for cost estimates. Prices a provider publishes in its model list are copied in and refreshed once a day; for providers that publish none (OpenAI, Anthropic, Gemini, DeepSeek direct) you type in the price per million tokens. A price for "every model of this provider" and a price of 0 (free) both work. No prices are built into Promptly.
- Admin: an optional monthly spending limit in US dollars, per person or as a server default, alongside the existing token limits.
- For features that run many AI calls at once (Projects, later): a budget check that sets aside the most a call could cost before it starts, so several calls started together can't all slip under a limit.
- Projects: choosing a folder can take as long as you need. The page no longer gives up after three minutes: it says "still waiting, the window is open on" your computer, and takes the folder when you choose it there, for up to 15 minutes, even after a reload. "Stop waiting" closes the window. Folders already chosen on that computer are listed too, so one can be used again without the window.
- Projects: "Move to another computer". If a project's computer is gone for good, or the folder now lives on another of your computers, open the project's settings (the line under the message box), choose the computer, choose the folder again there, and the project carries on with its conversations, budget and spending. Only while nothing is being worked on. Rewinding prompts from before the move is not possible from the new computer.
- Projects: the AI can ask you to decide. When something is your call, it stops guessing and puts a decision in the conversation: a short title, the question, two to four options with one line on what each leads to, the one it recommends, and "Something else" for your own words. It can ask up to four at once, and at most six can be open in a project. Only the orchestrator of a crew (or the single AI of a project with no crew) can ask; the agents working for it can't.
- Projects: an open decision holds back the work that waits for it, and Promptly enforces that, not the AI. A job that waits for an unanswered decision is not started (the AI is told which decision), and a decision that blocks everything starts nothing. Work that doesn't depend on it keeps going. With one AI and no crew, a decision that blocks everything pauses the work at once and nothing is changed until you answer.
- Projects: "Waiting on you". When nothing more can be done without your answer, the work stops, says exactly which decisions it is waiting for, and costs nothing while it waits. Answer and it carries on by itself; the job that was held back starts.
- Projects: a bar above the message box whenever decisions are open ("2 decisions waiting"). It stays there while the crew's work scrolls past, steps through the open decisions with next and previous, and sends all your answers together. Answered decisions close to one line showing the choice, and you can change an answer afterwards (that tells the AI; it doesn't undo work already done).
- Projects: the number of decisions waiting shows on the project in your list and in the browser tab's title, and a notification goes to your devices when a decision opens and when work stops to wait on you.
- Projects: an optional setting per project, off unless you turn it on: "If I don't answer in N minutes, go with the recommended option." A decision taken that way is marked "chosen for you" on its card and in the decisions log, and you can still change it.
- Projects: your answers are written into the project's decisions log, so later requests know them.
- Projects: the title area now shows where the project lives: the folder's full path on its computer (when Promptly Desktop sends it), with a copy button. Long paths are shortened in the middle; hover or tap to see the whole of it. The path is also shown when choosing a folder for a new project and in Project settings. It is shown only to you, and nothing is ever opened by it.
- Projects: the orchestrator can pass a note to a job that is still going, without restarting it (`tell_job`). When you write to the project while a crew is working and what you say concerns a running job, the orchestrator now passes it on: that job's agent reads the note before its next step, marked as coming from the orchestrator, and keeps all its work. A job that is over can't be told anything, and the orchestrator is told so. The note shows in that agent's own timeline.
- Projects: you can write to one agent directly. An agent's page has a message box while its job is going: what you send is read by that agent before its next step, as your own words, and the orchestrator is told what you said so it doesn't work against you. Once the job is over the box says so and offers "Tell the orchestrator instead".
- Projects: attachments. Drop, paste or pick files in a project's message box (and in an agent's); on a phone you can also take a photo. They pass the same safety checks as every other upload. A picture goes to the AI as a picture when its model can see; when it can't, the page says so before you send and asks whether to send it anyway as "a picture the AI cannot see; described by you", or (with a crew that has one) to let a crew member that can see look at it. A document (PDF, Word, spreadsheet, text) is read into text with the reader the rest of Promptly uses and shows "read as text, N pages"; a very long one is cut, and you are told how much was cut. Attachments are your private project data: nobody else can open them and they are deleted with the project. The orchestrator can hand one to a job. They count towards the budget like anything else the AI is sent.
- Projects: "Put this in the project" on an attachment writes the file into the project folder when you send, at a place you confirm (`attachments/<name>` unless you change it), as part of that request: a rewind takes it away again. For now this works for text files up to 400,000 characters; pictures, PDFs and other files that aren't plain text can't be sent to your computer this way yet, and the page says so.
- Projects: rewind from a message. Every message you sent has a rewind control (hover on a computer, press and hold or the small button on a phone). It asks first, listing what a rewind cannot put back, then takes the folder back to just before that message and puts the message, with its attachments, back in the box to change and send again. If work is going it says it will be stopped first, and it is. The messages taken back stay, greyed out, with "Undo the rewind" until you send something new. A message you sent while a request was being worked on rewinds to the start of that request, and its control says so.
- Projects: Docker projects. A project can be marked "This project uses Docker", when it is made or later in its settings (only while nothing is being worked on, and asked first, because the project's sandbox is made again; the folder is not touched). Its sandbox then has a Docker of its own, so the AI can build images and run docker compose, a database and several services, without seeing your computer's Docker or anything outside the folder. The page says the one thing that is weaker (the folder's .git is no longer guaranteed safe from the AI's commands; Promptly's saved points are kept apart, so rewind still works) and that "Stop everything" on the computer throws built images away. Needs a Promptly Desktop that can do it; the page says whether your computer can, and why not.
- Projects: a folder with a compose file or a Dockerfile is offered Docker once, on the new-project page and inside the project. It is never switched on by itself. If the AI finds it needs Docker in an ordinary project, it is told to ask you; only you can switch it.
- Projects: when a computer can't give a Docker project its sandbox (not set up for it, Docker inside didn't start in time, the safety check didn't pass, or Promptly Desktop is too old), the request says so in one plain sentence with the computer's own reason under Details, nothing in the folder is touched, and "Turn off Docker for this project" is offered where that helps.
- Projects: a Docker project's services (name, state, health, the ports each publishes) are listed in its settings and in the Preview pane. "Preview" on a service's published port opens the live preview on it. One service is shown at a time: choosing another in the pane's Services list switches the preview to it.
- Projects: the AI can read an attachment again. A later request no longer has to be sent the same file: the AI is shown its name and can read it by its id (only files you attached in that project).
- Projects: a scanned PDF attached to a message is now read the way the chat reads one: its pages as pictures for a model that sees, otherwise by the reading step when one is set up. If neither is possible the AI is told it could not be read, as before.
- Projects: a live preview. You can now see a project running, inside Promptly: a Preview pane on the project's page shows the app like a page in a browser, with reload, a box to type a path, "Open in a new tab" and Stop. Ask the AI to "show me" and it starts the app for you (new tools `preview_start` and `preview_stop`), or start one yourself: Promptly offers any port something is listening on in the sandbox ("Something is listening on 5173: preview it") and "Serve this folder" for plain pages. On a wide screen the preview sits beside the conversation; on a phone it is a tab of its own, so the same preview opens on your phone when you open the project there. Live reload works.
- Projects: the previewed app stays in the sandbox on your computer. No port is opened on your computer or your home network: each page is fetched from inside the sandbox by Promptly Desktop and comes to the server over the connection it already has.
- Projects: a previewed app can never act as you. It is shown from a private address with a long random key that only you are given, and the browser is told to treat every page of it as a stranger with no cookies, no saved data and no way to call Promptly, whether it is in the Preview pane or in a tab of its own. Promptly's own cookies and sign-in are never passed on to the app, and the app can't set a cookie on your Promptly site. The address stops working when you press Stop, start another preview, leave it unused for two hours, or after twelve hours. Because the app gets no cookies or saved data, an app that needs to remember things in the browser (a sign-in, a saved theme) won't work fully in the preview yet.
- Server setup: `nginx/nginx.conf` has a new block for the preview's address (`/api/projects/pv/`). If you made your own HTTPS server block by copying the locations, copy this one too; without it the Preview pane stays blank.
- Projects: a previewed app can now keep sign-ins, saved data and cookies. Where it can, each preview is shown at an address of its own instead of in the box: on the computer Promptly runs on (opened at localhost) this happens by itself; on a real server an admin sets a wildcard "Preview address" in Admin > Projects (one wildcard DNS record and one wildcard certificate; the steps are on that page and in the README). The app's own links, logins, carts and live reload then work as they would by themselves.
- Projects: a preview at its own address is still kept apart from Promptly. The address by itself opens nothing: the preview opens from the project's page, for its owner, with a one-time pass, and stops working when the preview is stopped. Promptly's own sign-in is never sent to a previewed app, and an app's cookies stay on its own address.
- Projects: the Preview pane says which way a preview is shown ("Own address" or "Boxed"), and when it is boxed it says what will not work and what would lift it. On a phone on your home network a preview is boxed unless a preview address is set.
- Server setup: `nginx/nginx.conf` has a new server block for preview addresses and a new `location = /api/projects/preview-frame`. If you made your own HTTPS server block by copying the locations, copy that location too, and see `nginx/preview-server.conf.example` if nginx holds your certificate.
- Projects: the project page has one layout for all of it. On a computer the right side is one panel with two faces, chosen at its top: Crew (the jobs, the History entry and what the project remembers) or Preview (the project running, at half the width). The conversation, the decision bar and the message box stay in the middle either way. On a phone each is a tab: Chat, Crew, Files, Preview, History.
- Projects: when the AI starts a preview, the conversation shows one slim line saying so, with "Open preview".
- Projects: each crew member has a "Good at" box (for example "creative writing, page copy"), with a starting idea for well-known models you can take with one click. The orchestrator hands each job to the member whose strengths fit, and the job shows where it went and why ("→ gemini-3-pro · creative writing").
- Projects: with a crew, the orchestrator can start and stop a preview too, of what has landed in the project folder (after work lands, it starts one so you can see it). Builders working in their own copies still cannot: a copy is never previewed. The orchestrator's preview waits while a decision of yours blocks everything.
- Projects: a rewind (and undoing one) stops an open preview first, and so does switching a project to or from Docker: the app was running on files that are about to change, or in a sandbox that is being made again. The page says the preview was stopped.

### Changed
- Projects: an agent whose command sat until its time ran out (a server it started and then waited on, or tests that leave a server open) is now told why and how to do it properly, and is told up front to give quick commands a short time limit. In tests this was costing one to two minutes at a time.
- Projects: when a provider can serve a model from more than one place (OpenRouter), a project now uses the fastest one, not the cheapest. In tests the same work finished 2 to 9 times sooner; small jobs can cost a cent or two more. Project settings has a Fastest / Cheapest choice per project.
- Projects: when the AI proposes a team, the list of models it chooses from says what you use each model for. For a model you have said nothing about in this project, it now takes your words from your other projects' crews and your saved teams.
- Projects: a tidier Crew tab. The History box and the paragraph about what the AI is always told moved behind one small "History and notes" line under the jobs, closed until you open it (on a phone they are the History tab, as before). "Still to do" and "Decisions" show only when they have something in them. Rewinding and striking a decision work as before.
- Projects: a decision waiting for you is shown once, as its card in the conversation. The second copy pinned above the message box is gone. A new card is scrolled into view when it appears, and if you scroll away from it one slim line by the message box ("1 decision waiting · Show") brings it back. An answer that couldn't be sent is said on its card. A decision asked in another conversation of the project shows as a card at the end of this one, so it can still be answered here.
- Projects: a member does one job at a time. A job given to a member that is busy waits for it and starts when it is free (it shows as "waiting for UI builder to be free"); it is not refused. So the crew you build is what decides how much goes on at once. **If you already have a crew:** every member in it became one named member ("Builder 1", "Scout 1"), and it works as before with one difference. One builder entry used to take up to four jobs at the same time; it is now one builder that does them one after the other. To have several done at once, add more builders (the same model is fine).
- Projects: up to 8 agents now work at the same time in a project (it was 4), and 4 in a project that uses Docker.
- Projects: the same model can be in a crew more than once in the same job; "the same model is in the crew twice" is no longer a refusal. A fallback model is no longer drawn as a member in the Crew tab: when it takes a job over, the member it stands in for says so.
- Projects: the project page is calmer. Two columns: the conversation, and one panel with Crew, Preview and Files tabs. Each request shows your message, one quiet line for the work (it opens to every step), the reply, and small chips for the result, the files changed, the cost and the preview. The Crew tab is a map of the crew and one row per job; a job opens its detail in the panel, and tries the orchestrator replaced fold into one quiet line.
- Projects: the orchestrator corrects a job it just started (its brief or its check) in place instead of stopping it and starting a near-copy; a job it does stop and start again is recorded as replaced.
- Projects: a crew job whose check command or brief is cut off (a quote that is never closed, a command ending in `&&`) is sent back to the orchestrator to finish before anything starts, so it no longer starts, stops and starts the same job again.
- Projects: "Put this in the project" works for any attached file up to 20 MB, pictures and PDFs included, with its progress shown. It is sent to your computer in pieces and only appears in the folder once it has arrived whole; Stop gives it up cleanly. A computer whose Promptly Desktop is too old says "update Promptly Desktop" and the file is still attached for the AI.
- Projects: the conversation is just the conversation now: what you asked, what the AI said, and the decisions it needs from you. The crew's list of jobs moved to the crew panel on the right (the Crew tab on a phone), where each job shows its number, state, role, model, what it was asked, what its check and landing showed, the files it changed, and a way to its agent's page. In the chat the crew is one slim line ("5 of 6 jobs landed · 1 working") that opens the panel, and it is not repeated after each message.
- Projects: the step-by-step log (files read, changes, commands, checks) folds into one line that opens ("7 steps · 4 looks, 2 changes, 1 command"). A command that is running still shows its output as it comes, and the summary with "checked" or "not checked" stays in view.
- Projects: what the AI writes is shown as formatted text (bold, lists, code), not with the asterisks and backticks showing. Nothing the AI writes is ever treated as a web page.
- Projects: the settings moved out from under the message box into "Project settings" (the gear at the top). Under the message box there is one quiet line saying who does the work and whether it is checked. "Check commands" is now "How Promptly checks the work", explained in a sentence, with the commands found in your project offered to tap. "Move to another computer" is under Advanced, and is put in front of you only when it is needed (the computer was removed, or has been away for more than a day).
- Usage and Analytics now show costs in US dollars, the currency providers charge in. The fixed conversion to Australian dollars at 1.55 is gone. To also see an approximate figure in your own currency, an admin sets the currency and the rate under Admin > Analytics > Costs and model prices; Promptly never looks a rate up online.
- Usage: the "By model" tables now come from the usage ledger. They count every call to a model (not only chat replies), file each call under the model that actually answered, and add up to the totals above them. Days before this update keep their old totals (only costs the provider reported) and have no per-model breakdown: no history was made up.
- The "Messages" count on the Usage screens now counts chat messages and research runs only. Automation runs still count their tokens and cost, but no longer add to "Messages".
- Projects: the side panel is slimmer. The long history list and the "what a rewind does" text no longer sit there: there is one "History" line that opens the list of every request in the project, and the explanation is in the question a rewind asks.
- Projects: on an agent's page the "Re-brief" button is replaced by the message box at the bottom of the page.

### Fixed
- Passwords: passkeys brought over from another password manager, such as older Bitwarden ones, failed on sites that count sign-ins (GitHub said authentication failed). Promptly always reported a count of 0, and a site that has seen a higher count refuses that as a copied key. They now keep counting up from where they were, in the browser extension (0.2.7) and in Promptly for Android 1.18.1. Passkeys made in Promptly still report 0.
- Projects: a model that thinks before it answers is now asked to think briefly on each step. In tests one model spent minutes thinking before a single step, and another wrote a million characters of thinking in one job and never finished it.
- Projects: a crew job whose check command is broken by a quote inside a quote (`node -e '...'` with a single quote in the program) is sent back to the orchestrator before anything starts. It used to start, fail its check however good the work was, and be done again.
- Projects: when the AI service account is out of credit, or the spending limit on its key is reached, the request now says so at once. It used to try four times and then say the service was overloaded.
- Projects: each crew agent now reads what you asked for, word for word, beside the brief the orchestrator wrote for it. In tests the orchestrator left the details out of a brief or changed double quotes to single ones, so an agent built the wrong thing and the job was done two or three times.
- Projects: the orchestrator can no longer hand out the same job over and over. Once a job's work has landed, the same job again is refused and it is told to read the result and say exactly what is still wrong. In a test one request had run the same job ten times until its budget ran out.
- Projects: two builders who both ran the tests no longer clash over Python's cache files (`__pycache__`, `.pyc`) or a test runner's cache.
- Projects: a job whose work could not be landed because of an ignore rule no longer says "the folder changed" when nothing had changed. When the computer refuses a landing twice and the folder (or the copy it lands in) is exactly as it was, the job now ends at once with the real reason: an ignore rule (a .gitignore line) in the job's own changes leaves out a file that is already part of the work, and what to do about it. It used to try up to four times first.
- Projects: "Save as a team" in the crew setup now saves the crew as it is in the form right now, including changes you haven't saved to the project yet. It used to save the project's last saved crew. It is offered as soon as there is a crew in the form, and says why when the crew can't be saved as it stands.
- Projects: a note or new instructions that a builder with a team gives to one of its own members is shown under that builder's name ("A note from Builder 1"), not as from the orchestrator. The member's page says whose brief it has ("What Builder 1 asked it to do"), and the member itself is told who the note is from.
- Projects: when a builder with a team of its own asks you to decide something for its part of the work, the question now has a card in the conversation like the orchestrator's, under the member's name ("Builder 1 asks"), and is answered there.
- Projects: the Preview's bar fits a narrow panel: the path box gives way, Stop is always there (icons only when there is no room), and it says that switching tabs only hides the preview while Stop ends it.
- Projects: with several agents working at once, a project could go past its budget by a whole AI call. The budget check read what the project had spent and what was set aside for calls still running in two steps; a call that finished between the two was counted by neither, and one more call was let through. Both are now read together, so every call is counted. Seen as a test that failed now and then; it is a real fault, fixed, with a test that forces that moment.
- Projects: a call that was stopped part-way (Stop, or a pause because another agent reached the budget) gave up the amount set aside for it a moment before its cost was written down, and in that moment another agent's call could pass a budget check it should have failed. The amount now stays set aside until the cost is recorded. (The same applies to anything else that sets money aside before an AI call.)
- Usage: AI work that was never counted is now counted: helper agents' tokens, the second-attempt answer in chat, the AI panel inside apps, search indexing (embeddings, including a paid cloud embedder), speech, web searches, image generation without a reported cost, background jobs (memory upkeep, meeting notes, mail sorting, photo captions), everything in single-user mode, and a reply whose chat was deleted while it was being written.
- Usage: a provider that reports no cost (OpenAI, Anthropic, Gemini, DeepSeek and other direct providers) used to be recorded as $0, which looked the same as free. It is now an estimate when the model has a price, and Unknown when it doesn't.
- Usage: the Cost column's tooltip said every figure was "estimated from provider list pricing" when nothing was estimated at all. Each figure now says what it really is.
- Usage: a reply you stopped part-way is recorded with an estimate of what it used, instead of losing that part.
- Automations copilot: its cost was dropped (only tokens were recorded).
- Projects: a folder chosen slowly was lost. If you took more than three minutes over the folder window, the page reported a timeout and never learned of the folder, although the computer had registered it. A late choice now counts.
- Projects: switching Projects off, or an owner no longer being an admin, made every connected computer throw away its sign-in, so each had to be connected afresh. Computers are now told "not allowed right now", keep their sign-in, and connect by themselves once it is allowed again. Only removing a computer signs it out.
- Projects: connecting the same computer again made a second computer and left its projects stuck on the old one. It is now recognised as the same computer (when Promptly Desktop sends its own id), keeps its projects, and the page says so before you allow it.
- Projects: "the sandbox couldn't start" gave no reason, and the box under it wrongly said the computer was away. The turn now shows what your computer said went wrong, under "Details" (with anything that looks like a secret hidden), and the box says nothing was changed because the sandbox never started.
- Projects: when Promptly Desktop itself broke while starting the sandbox, the turn showed a different sentence with no "Details". It now reads the same as any other sandbox that couldn't start, with the reason under "Details", and Continue asks the computer to start it afresh. A reason shown inside a failure sentence has anything that looks like a secret hidden.
- Projects: asked "what folder is this project in?", the AI said it couldn't know. It is now told where the project folder is on your computer and the computer's name, as information only (its tools still only take paths inside the folder, and that path is never sent to your computer).
- Projects: asking your computer something from a page (the files, a file, what changed, a rewind and its undo, Docker files, services, deleting or moving a project, switching it to Docker, an agent's changes, stopping a job) held one of the server's database connections for the whole wait, up to several minutes for a rewind. Enough of those at once could stall the whole app. Nothing is held while the computer is asked now.
- Projects: a preview's live-reload connection kept going after the preview was stopped, replaced or ran out, kept asking your computer every 15 seconds, and kept the preview from ever running out. It now closes with the preview, when it runs out (two idle hours, or twelve hours old), or when its owner may no longer use Projects; an idle connection no longer counts as use.
- Projects: a preview that ran out stopped working here but its app kept running in the sandbox. Every five minutes Promptly now lets go of previews that ran out and tells the computer to stop their apps (only that very preview, never one started since).
- Projects: a stopped preview's connection could close a newer preview of the same project as it went.
- Projects: the count of wrong sign-ins from computers kept an entry for every address that ever connected, and past 5,000 addresses wiped everyone's count. Addresses with nothing recent are dropped, and a flood of new ones no longer lets a blocked address off.
- Projects: removing a computer or deleting a project left things about them in the server's memory (requests it had given up on, when the line dropped, the folder window, the file-upload lock). They go with it now.
- Projects: a request to your computer whose page or run went away (a second folder window, a closed page, a stopped run) stayed open at the computer and here until it answered, up to fifteen minutes for a folder window. The computer is now told to stop it, and it is given up on after 30 seconds if it never answers.
- Projects: a computer that listed its folders many times in a row started a database job and a "carry on waiting work" job for each list. At most one runs per computer now, with one more round for the lists that came during it.
- Projects: a server restart no longer cuts off usage records still being written, closes previews' connections and the computers' lines, and stops the Projects background jobs, in bounded time. Usage still being written anywhere in the app is waited for at shutdown.
- Projects: an agent still finishing after its prompt paused could be started a second time when the prompt carried on, so two copies worked side by side. A pausing prompt now cancels agents that outlast the wait, and an agent's new run waits for its old one to end.
- Projects: the "tell the computer to drop this response" job of a preview could be lost before it ran.
- Projects page: every command's live output was kept in the page for as long as it was open (up to 60,000 characters each), long after the command ended. It goes once the command's answer arrives.
- Projects page: the preview's frame kept the app running while the Preview pane was hidden. The frame is only there while the pane is on screen, and is loaded afresh when it is shown again.
- Projects page: a picture sent with a message was downloaded whole just to draw its 48-pixel thumbnail, once for every place it was drawn. A small copy is made on the server (kept beside the picture, removed with it), fetched once and shared.
- Projects page: every streamed event drew the whole conversation again and re-read every reply's formatting. A message is now drawn again only when something it shows changes.
- Projects page: a file taken away before it had finished uploading kept uploading, and then stayed attached on the server; leaving the page didn't stop uploads either. Both now stop, and one that arrives anyway is forgotten.
- Projects page: an agent's page asked the computer what it had changed after every single step; it now asks once its steps go quiet. Drafts of decisions answered elsewhere are dropped, and the "Copied" timer stops with the page.
- Projects: a column in the database meant to hold what a project had spent was never filled in and read 0 after real work. Nothing on screen used it: the budget bar, the projects list and the budget check all add up the usage records, which were right. The unused column is removed so there is one figure only.

## [0.55.0] - 2026-11-25

### Added
- P Maps, Your timeline: the panel says when your phone has gone quiet. With "Record where I go" on and nothing heard from the phone for three hours (or ever), it says "Your phone hasn't sent anything since Tuesday 2:14 pm. Open Promptly on your phone to start it again", with a button that opens the app when you're on that phone. When all is well it says "Your phone last checked in 4 min ago" under the switch, and how many positions are waiting on the phone if any are.
- Promptly for Android 1.18.0, Your timeline: the screen shows what is really happening instead of what was asked for: running or not, when the last position was taken, when it last sent to your server, how many positions are waiting, and what went wrong in plain words. "Start it again" when it isn't running, "Try sending now" when something's waiting, and a button to let Promptly run in the background without battery limits. In the app from your own server that's Android's one-tap question; in the Google Play app it opens Android's battery list and says what to pick there (Play doesn't allow the app to ask directly).
- P Maps, Live location: everyone watching sees how fresh a position is. "Updated 1 min ago" for the first five minutes, "Last seen 12 min ago" up to half an hour, then "Phone hasn't checked in since 2:14 pm" with the pin greyed on the map, instead of a pin sitting in an old place looking current. The place card, the dock's "on the way" card and the Android "On their way" widget say the same.
- P Maps, Live location: the person sharing sees whether their phone is really sending ("Your phone last sent where you are 2 min ago"), and is told plainly when it isn't: "Your phone hasn't picked this up yet" straight after starting a share on another device, or "Your phone stopped sending your location at 2:14 pm", each with what to do and a button that opens the app when you're on that phone. If the phone has said why (location not allowed, location switched off, Android stopped it), that's shown.
- P Maps, Live location: when you're sharing and your phone has sent nothing for ten minutes, you get a notification saying when it stopped. Once per silence. It also wakes the phone, which starts sending again where Android allows.
- P Maps, Live location: starting a share sends "Sharing your location with …" to your own devices. On your phone that is both the record that it's sharing and what gets the app sending.

### Changed
- P Maps, Live location: sharing no longer depends on the timeline being on. Promptly for Android 1.18.0 runs its background service while you're recording your timeline OR sharing your location, and stops it when you're doing neither. While sharing it sends where you are every minute on the move and the same place every three minutes when you're staying put (a heartbeat, so people can see the phone is still there), tries again within half a minute after no signal, and never sends an old place as current while you're moving. It learns of a share started elsewhere from that notification, from a check every quarter of an hour, and whenever the app is opened. Not yet measured on a real phone with the screen off.
- Promptly for Android 1.18.0, timeline and live location: while you're on the move the phone is kept from sleeping (the GPS is running then anyway), so positions keep coming with the screen off. Staying put it sleeps, and is woken every three minutes while you're sharing and every five otherwise to look where it is, send what's waiting and notice a drive that's started. The first position after starting is sent straight away instead of after five minutes.
- Promptly for Android, Google Play app only: it no longer asks Android directly to be left out of battery optimisation, and no longer declares the permission for it (`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`), because Play only allows that for a few kinds of app. Photo backup's "Back up right away instead" and the timeline's background button open Android's battery list instead, with a line saying what to pick (find Promptly, "Allow background usage", "Unrestricted": the words Android 16 uses). The app from your own server is unchanged: one tap, as before.
- P Maps: `GET /api/maps/share` gives each shared position `age_s` and `state` (fresh, late, stale), and `me` for the person sharing (when their phone last sent, and anything it said was wrong). People who have blocked each other are left out both ways, and a share with someone blocked can't be started.
- P Maps: `POST /api/maps/phone/checkin` (the phone says it's there, whether its service is running, how many positions are waiting and the name of a problem; it's told whether the timeline is on and whether you're sharing your location). `GET /api/maps/timeline/settings` also returns `phone` (when it was last heard from, `quiet`, what it last said). Kept in your own settings; never a position. No migration.
- P Maps: `POST /api/maps/timeline/points` answers with `skipped` as well as `saved`, and `GET /api/maps/timeline/day` and `/days` take `tz` (the time zone of the page asking).

### Fixed
- Your timeline recorded nothing after the first few days. Android stops the app's background service on every app update (and now and then besides), and nothing started it again until the phone was restarted, while both the phone and the web went on saying it was recording. Promptly for Android 1.18.0 starts it again by itself: after an update, after a restart, whenever any Promptly screen or home-screen icon is opened, when a notification arrives, and on a check every quarter of an hour. Where Android won't allow that from the background it says so on the phone and on the web, and still sends a position every quarter of an hour.
- Your timeline: positions waiting on the phone are sent when the service starts, when a connection comes back and every five minutes, not only after the next new position. Two sends can no longer overlap and throw away positions that hadn't gone.
- Your timeline: one position the server wouldn't take no longer blocks every position behind it for ever. The server now skips a bad row and keeps the rest of the batch, and the phone drops only the row that's refused. A half-written line in the phone's waiting file (the app stopped mid-write) used to crash the app each time it tried to send; it's now ignored.
- Your timeline: a failed send is no longer silent. The phone's screen says whether it couldn't reach your server, your server had a problem, or the phone isn't linked any more (opening Your timeline from P Maps on the phone links it again).
- Your timeline: a day is your day. With no time zone saved in your account, a day was cut at midnight UTC, so in Australia a drive before 10 am showed under the day before and "today" looked empty all morning. The page now says which time zone it's in.
- Your timeline: a day with only a position or two says so instead of "Nothing recorded on this day".
- Your timeline: a parked car now drops to the battery-saving mode after ten minutes (the GPS, told to speak only after 25 m, said nothing, so the change never happened and it stayed at full rate). A GPS chip reporting the wrong date no longer files positions under a day years away.
- Your timeline: pausing it from the web and starting it again from the phone works without pausing twice (the phone used to go on showing "Recording" after the server had told it to stop).
- P Maps: changing how long your history is kept no longer throws away the other things saved with your maps settings.

## [0.54.0] - 2026-11-24

### Added
- Mail: the names of what's attached show on the list, under the email, as small buttons with an icon for the kind of file. A long name is cut in the middle so its ending stays readable, and there's a "+3" when there are more than fit. Clicking a name opens that file without opening the email. Pictures placed inside an email, like a signature's logo, aren't listed.
- Mail: a Layout choice in Mail settings (the mailbox menu at the top of Mail), saved to your account so it's the same on every computer. Split is how Mail has always looked and stays the default. Full list gives the list the whole width, one line per email (who, subject, the start of the email, when), with attachment names on a second line.
- Mail, Full list: an email opens over the whole list (the folders stay beside it) with all its usual buttons, plus Previous and Next (j and k work too). Esc, the Back arrow or the browser's Back button close it and the list is exactly where you left it, with the email you were reading marked. The open email is in the address bar, so a reload or a link opens it again.

### Changed
- Mail: `GET /api/mail/threads` also returns `files` (up to 6 per conversation: message id, part, name, type, size) and `files_total`, read in one extra query for the whole page. `GET /api/mail/settings` also returns `layout`; `PUT /api/mail/settings/layout` saves it. No migration. Phones are unchanged.

### Fixed
- Tests: one test left the uploads folder pointing at `/app/uploads` for every test after it in the same worker. Inside the app image those tests then wrote into the checkout's real `backend/uploads`; on GitHub, where `/app` can't be made, whichever tests came next failed (the red "Backend tests" run on v0.53.0). The test now puts the folder back, and the suite fails any test that leaves it changed.
- CI: the WebDAV conformance step (litmus) signs in with a password that may delete. Without that a delete is answered but nothing is removed, so litmus could not clear its own folder and failed at `copymove`.
- Tests: no more "Event loop is closed" messages at the end of a run: a Home test's stand-in box stops answering when its test ends, and the shared Redis connections are closed after every test.
- CI: the test results file is uploaded with `actions/upload-artifact@v7` (v4 ran on Node 20, which GitHub is retiring).

## [0.53.0] - 2026-11-24

### Added
- One-line install: `curl -fsSL https://raw.githubusercontent.com/tristenlammi/Promptly/main/install.sh | bash` (Windows: `irm .../install.ps1 | iex`) downloads the latest release into `./Promptly` and installs it; `PROMPTLY_DIR`, `PROMPTLY_REF` and `PROMPTLY_REPO` change where and what.
- Installer: `--no-start` / `-NoStart` sets the folder up (.env, secrets, choices) without building or starting, so the port can be changed first.
- P Maps: admins choose which countries' maps the server keeps (Admin > App settings > Maps on this server): a searchable list of countries and parts of big ones, with download size, disk space and time shown before confirming, progress while it builds, and add or remove later. Maps you already have keep working while a change is built.
- P Maps: `/api/maps/regions` (admin only) and a reusable `MapRegionPicker` for the first-time setup wizard.
- Setup: right after the admin account is made, a choice between "Set everything up now" and "Just look around". Looking around goes straight in; nothing skipped is lost.
- Setup: a "Finish setting up" list that reads what is and isn't set up from the server (AI service, models, the reading model, address, email, second sign-in step, off-site backup, family, calls from outside, maps, speech, photos, web search). It closes the wizard, sits on Today for admins until it's done or closed, and stays under Admin → Setup. Each row opens the setup step or admin page where it's done.
- Setup: a models step that suggests a model for chat, quick jobs, Talk, reading pictures and making pictures from what the connected AI service offers, saved with one click. With nothing connected it says plainly what won't work.
- Setup: an "at home and away" step for the services this install has: the address at home, why the web port must never be forwarded and what to use instead, the two ports calls need on the router (with this machine's home-network address when known) and the result of the last test call from outside, the microphone needing https on phones, and how the map download is going.
- Models: every server has a built-in custom model called Promptly. In setup's Models step the chat choice is "the model behind Promptly", and accepting it makes Promptly what new chats start on, so a new person's first chat says Promptly. The other connected models stay in the list. Servers that update get Promptly pointed at their current default chat model; their default itself is not changed.
- Models: until an admin has chosen the model behind it, Promptly is listed as "Not ready" in the model list, and a message sent to it gets a plain answer saying an admin needs to choose one (admins get a button to do it), not an error.
- Setup: an OpenRouter key can now provide the reading (embedding) model in one click (OpenRouter's embeddings endpoint, `openai/text-embedding-3-small`), the same as an OpenAI key could.
- Setup: a Maps step to choose the country to download, with the size and time shown first. It appears once the server offers a choice of map.
- Installer: `--with-home` / `-WithHome` adds Promptly Home (smart devices). On an install you already have, that one option adds Home and leaves your other choices as they are.
- P Maps: the list of countries puts the one your browser is probably in at the top ("Probably yours"), worked out from its time zone and language with nothing looked up online.
- Setup: the Maps step uses the real country list: choose one or several, see the download, disk space and time first, and the download can't be started when it won't fit on the disk.

### Changed
- Installer: says how to get git or Docker when they're missing, tells "Docker isn't running" from "your user isn't allowed to use Docker", warns when disk or memory is short, no longer needs openssl, says how long the build takes, and ends with the folder and the update command.
- Installer: refuses to start a second install on a machine that already runs Promptly (it would take over the first one's containers) and points at the existing folder.
- Installer: re-running with a flag that switches a part off (`--no-search`, `--no-calls`, ...) now stops that part's container too.
- Frontend image build no longer prints npm's audit summary.
- P Maps: a new server downloads no map data until an admin chooses a country (it used to start on Australia straight away). Servers that already have map data, or set `MAPS_PBF_URL` / `MAPS_PHOTON_URL` / `MAPS_BBOX` in `.env`, carry on exactly as before with no re-download.
- P Maps: the map opens on the maps this server has, rather than always on Australia.
- Setup finishes on a summary of what's ready and what was skipped, then opens a new chat. The wizard has a Back link, and its words are plainer ("the reading model" for the embedding model, "a second step" for MFA).
- Setup: the address step no longer fills in localhost as the public address.
- Promptly Home is no longer part of a new install unless you ask for it with `--with-home` (about 7 GB of disk and 0.6 GB of memory saved). Installs that already have Home keep it across updates, and an update never adds it. `--no-home` is still accepted. Admin → Home says how to add it when it isn't installed.
- The built-in Promptly model is an ordinary entry in a person's model list: first in the list and ticked by default when an admin adds someone (Admin → Users), and it can be unticked. People with no list see it like every other model. On the update that brings Promptly, it is added once to the lists people already have (not to someone given no models at all, nor to someone locked to one model); untick it afterwards and it stays unticked.
- Setup now ends on a new chat (after "Set everything up now" and after "Just look around") instead of Today. What was skipped is still on Today's "Finish setting up" card and under Admin → Setup.
- Android 1.17.0: P Maps opens where you are. The Drive map and "Choose an area" start on your phone's last known position (only when location is already allowed; nothing new is asked), then follow the live fix. Before that they show the maps your server keeps, or the world, never a fixed view of Australia.
- Android: a turn the route gives no driving side for is drawn for the side of the road where you are (it was always the left); directions are read in your phone's own English rather than always an Australian voice; an offline area's suggested name drops the postcode in any country's order ("10115 Berlin" is "Berlin").
- README banner: "Your self-hosted suite for home."
- Installer and docs: P Maps is described as it now works (on, but no map until you choose your country), the setup wizard's steps are listed as they are, and Promptly Home's size is the measured 7 GB.
- Setup checklist: the Maps row reads the maps service itself: no map chosen, which country is being built and how far along, ready, stopped, or "your map is set in .env".
- P Maps: choosing a map says in one line that house numbers in search depend on OpenStreetMap's coverage (Australia also gets the official address file), and explains a download much bigger than its disk figure (a shared search file is read as it downloads and not kept).
- Frontend: the spreadsheet fixes are also applied right after `npm install` (postinstall), so a fresh checkout is patched before anything runs.

### Fixed
- `update.ps1` and `install.ps1` on Windows PowerShell 5.1 (the one that ships with Windows): anything Docker or git printed on stderr stopped the script, so an update died at "Reloading nginx config" after the new version was already running.
- `update.sh` run as root on a folder owned by another user (git's "dubious ownership") now carries on with a note; run by a user who can't write to the folder, or without access to Docker, it says so before anything is touched.
- Update scripts stop with a plain message when the new version can't be fetched (no internet) instead of carrying on with the old list of releases (Windows) or a bare git error.
- Update on a small machine (8 GB): the web app's build ran out of memory next to the running app and the update died half-way, new code checked out and old containers running. The update now pauses photo search and speech for the build when memory is tight, and when a build fails it says the old version is still running, puts the folder back on it and says what to do.
- Installer: a failed build or start now says the likely cause (connection dropped, disk full, port taken) and what to do, and waits up to 5 minutes for the first start instead of 3.
- P Maps: a map download no longer fails when the mirror's "latest" file is missing during its daily update; the previous day's file is used.
- Setup: the progress bar now shows finished steps filled in. They were invisible, so the bar seemed to lose a step each time.
- Memory and Study now work when the default chat model is a custom model: they called the provider with the custom model's id rather than the model behind it.
- Talk: spoken turns on the built-in Promptly model use the admin's voice model, like plain models do.
- Setup: a provider that was already connected counted its embedding models as chat models.
- Sheets: the name box of a sheet nobody had clicked in yet read "A1:NaN". It reads "A1".
- Sheets: the Sum, Average, Max and Min at the bottom read a number's display text, so "5,570" counted as 5 and "50%" as 50. They use the number.
- Sheets: a cell with no font of its own (anything typed, imported or filled in by the AI) was drawn in Times New Roman. It's now the plain sans-serif default, and the toolbar shows Arial for it.
- Photos: an album made, or added to, straight after an upload came out short without saying so, because photos still being read weren't in the library yet. They're kept, and show in the album as soon as they've been read.
- P Maps: "Send to my phone" in the route panel wrapped onto three lines on a computer. It has its own line now.
- update.sh: when git itself can't read the folder, the update says what git said. It used to stop at "These tracked files have local edits" with nothing listed.

## [0.52.4] - 2026-11-23

### Fixed
- Chat: a wide table in an answer scrolls sideways on a phone. It ran off the edge of the screen and the columns past it couldn't be reached.

## [0.52.3] - 2026-11-22

### Changed
- Study: ideas are smaller. The course planner no longer bundles several separate things (four kinds of network, say) under one idea; each gets its own or is left out.
- Study: "in your own words" questions ask one thing that a few sentences can answer, instead of a list of things to cover at once.
- Study: written answers are marked more fairly. A point counts when the idea is there, even briefly; an answer with half its points made is never marked as a miss; and the score follows how much of the answer was there. While you're learning an idea, one poor answer also lowers its score less than it did (scores fall more slowly than they rise); missing something you'd already learned counts as before.
- Study: the quick check asks more. A long course gets a finer search, and on any course longer than the check itself there are two more questions after it, on the ideas just below where it ended, so one lucky guess doesn't skip part of the course and more of what you know is marked as known. Usually five or six questions on a long course, still two or three when you're new to it.
- Study: wording. The course-building page says how long it really takes, and "you already know 1 of the ideas" reads properly.

### Fixed

- Study: a lesson with commands or code in it no longer fails with "the JSON was cut off". The teacher's answers were being read up to the first block of code inside them, so most answers for a technical subject were thrown away and asked for again, and a whole course could fail to build.
- Study: a Thorough course builds. Its plan (30 to 44 ideas) had less room than it needs and was cut short every time; plans now get room by depth, and more time.
- Study: the page waits for the teacher. It gave up after 30 seconds and said it couldn't reach Promptly, while the server carried on and finished; the placement check and slow steps hit this with a real model.

## [0.52.2] - 2026-11-21

### Fixed

- Promptly Passwords extension: the suggestion menu no longer pops up on boxes it has nothing for. A date box ("dd/mm/yyyy", a date picker, a date of birth) was being read as a card's expiry, which on many pages made the whole form look like a payment form. And the menu now offers what fits the box you're in: a sign-in box is offered logins, a card box cards, instead of everything the page has a form for.

## [0.52.1] - 2026-11-21

### Fixed

- Study: the course map is tidy. An idea now sits straight under the one it builds on (or under the middle of them when it builds on several), lines turn in the clear space between rows instead of running through names and other ideas, and a line another route already shows is left out. The short loose lines above some ideas are gone: lines are drawn inside a part only.

## [0.52.0] - 2026-11-20

### Added

- Study, a new app in Apps: an AI teacher for any subject you pick. You say what you want to learn, why and how deep; it reads up (the web if you leave that on, plus any of your own files and notes you attach), lays the subject out as a map of ideas that build on each other, and can run a two-minute check so it skips what you already know. Lessons mix ten kinds of step, from short explanations with diagrams to "predict before you're told", spot the mistake, put the steps in order, worked examples, explaining it back, real situations, and putting a confused student right. Every answer changes its picture of you: do well and it moves on quickly, miss and it explains another way, and if your answers show something more basic is missing it adds that to the map first and tells you why. You can ask the teacher anything mid-step, take a hint, say "I don't know", or test out of an idea you already have. Each subject is pitched for a child, a teenager or an adult. Admins can pick the model that teaches (Admin → Models → Study). Your subjects and progress are yours alone: nobody else, an admin included, can see them. The course is drawn as a map you move down, with each idea showing how well you know it, the one to do next lit up, and anything added for you marked with the reason. Lessons work on a phone or a big screen, by touch or keyboard, and the subject you're on shows on Today. What you learn comes back: each idea returns for a quick review on a schedule that stretches when you remember it and shortens when you don't (the same engine as Flashcards), with a fresh question every time, and one that keeps slipping is taught again. Reviews run across all your subjects in one sitting, and what's due shows on the Study page, the map and Today. Each unit ends with a task that needs several of its ideas at once, and the subject ends with a final one; the parts of your answer that were missing send just those ideas back to be learned. When you finish you get a report you can print: what you know, what's worth another look, what was added for you, your sources, and what to learn next. You can have steps read aloud and speak your written answers where your server runs the voice services. An optional daily reminder goes at a time you choose, once a day at most, and only when there's something to do. Deleting a subject sends it to the trash for 30 days, your subjects are in Export my library, and an admin can fix who Study is pitched at for a child's account without being able to see what that person is learning. Where an idea is easier to grasp by handling it, the lesson gives you something to work: a curve that moves as you drag sliders, a point to drag along a scale, a picture made of parts to tap, or a small "what happens if" table. You're asked to set it right, the app checks it, and after a miss it shows you the right setting next to yours. A subject that teaches programming in JavaScript has you write real code and run it against checks inside the lesson, with what it printed and which checks failed shown plainly; your code runs in your browser, shut off from your account and from the network, and a loop that never ends is stopped. (Python and other languages can't be run yet: those subjects are taught without code steps.) You can give a course to someone else on your Promptly: they get their own copy of the map and the sources and start fresh at their own level, they're told, and neither of you can see the other's progress. Study can be installed as its own app. The export now includes every step you answered, with your answer and how it went. An admin can set who Study is pitched at when making an account, not only afterwards.
- Promptly for Android: P Study has its own icon (turn it on in Choose apps), and a new Study widget shows how many ideas are due for review today, the subject you're on and what comes next, with one button into the review or the next lesson. The assistant can open Study.

### Changed

- Rooms: lists carry on as you type. Start a new line after "1. milk" and "2. " is put in for you (bullets too), the numbers below stay in step, and a new line on an empty item ends the list. Before, the numbers only came right once the message was sent.

## [0.51.0] - 2026-11-19

### Added

- Rooms on an Android phone with the Promptly app: the camera button opens the phone's real camera, built into the app, where it used to open a camera inside the web page. Tap for a photo, hold for a video (up to a minute; slide your finger up to zoom), as before. Photos are the camera's full-quality pictures, and videos are much less squeezed and steadied where the phone can. Tap the picture to focus, pinch or use the lens buttons to zoom, switch cameras, set the flash, use the volume keys as the button, or pick something from your photos. Then you see what you took, add a few words and press Send. If the signal drops it keeps trying, even with the camera closed, and a picture that can't be sent is saved to the phone. Needs the next phone app; older apps, iPhones and browsers keep the page's own camera.
- Rooms camera in the phone app: videos are recorded at about the quality of the phone's own camera (a full minute is around 90 MB) and sent in pieces that carry on after a dropped connection. On a server with big uploads turned off they stay at the smaller size. Sound is recorded in the format every browser plays.
- Rooms camera in the phone app: photos use the phone maker's own processing where the phone offers it to apps (automatic HDR and night), and keep extra highlight detail for HDR screens where the phone can. Holding for a video switches back to the plain camera for the recording.
- Rooms camera in the phone app: if a photo or video can't be sent after you've left the camera, a notification says so, with Try again. Back in the conversation, the reply you were writing is cleared once the camera's message has answered it.
- Rooms: the app's camera sends with a ticket that works for that one conversation and for photos and videos only. It can't read anything, and stops working if you leave the conversation.

### Changed

- Rooms camera (the one built into Rooms): videos are much sharper. They were recorded at 2.5 Mbit/s whatever the picture; a full-HD video now gets about 10 Mbit/s, close to what the phone's own camera uses, wherever the server takes big uploads (about 6 Mbit/s where it doesn't, so a full minute still fits in one file). A one-minute video is now up to about 75 MB.
- Rooms camera: where the phone's browser allows it (Chrome on Android), the camera keeps itself in focus and well lit, a tap on the picture focuses there (a ring shows where), and a pinch zooms, with the zoom shown as "2x". On a phone or browser that doesn't allow these, nothing changes and nothing extra shows.

### Fixed

- Promptly Passwords for Windows 0.2.1: carries the shared-vault fix from 0.50.0 (a vault you had just accepted could show as "(can't open)"). Nothing else changed in it.
- Rooms camera: a video too big for one ordinary upload is now sent in pieces like any other big file, and "too big to send" follows the server's real limit, not a fixed 50 MB.

## [0.50.0] - 2026-11-19

### Added

- Rooms on a phone: a Photos button beside the camera opens your phone's photos in one tap (pick several at once, videos too). It's under + as "Photos and videos" as well.
- Home: co-owners. A home's owner can make someone in it a co-owner, and take that back (Home settings, People). A co-owner can set the home up like the owner: add devices, rooms, music and people. Only the owner chooses co-owners, passes the home on or deletes it.
- Home: the owner can pass a home to someone in it, and either stay on as a co-owner or leave ("Leave or delete this home" in Home settings). Nothing in the home changes.
- Home: the owner can delete a home. Everyone is taken out of it, and its box forgets the brands and bridges that were added (with their devices and sign-ins), linked music and rooms. A box that's offline forgets them when it next connects, and shows nobody anything until it has.
- Home: your own page. "Customise this page" (the sliders button at the top of Home) turns the page into widgets you can drag by their handle, make small, medium or large, and take off. Add a single device (bigger sizes show a light's brightness, a fan's speed, a speaker's playback, or an air con's temperature), a room, Favourites or any group of devices with one switch for them all, scene buttons, and Music (what's playing, with a choice of speaker). It is saved for you alone in that home and follows you to every device; "Reset" puts the page back as it came. Nothing changes for anyone until they customise, and a room added later still shows up under "Everything else". A lock, garage door, gate or alarm in a widget still opens its own controls and asks first. A widget whose device has left the home says so and can be removed.
- Home: automations. On the Home page, the home's owner or a co-owner can make an automation in the flow editor: "when someone asks", "at a time" or "when a device changes", then what happens: a device (a light, plug, fan, scene or speaker), a room's lights, music, a wait, and "only if" checks on a device or the time of day. Everyone in the home sees them and can run one with its button. Locks, garage doors, gates and alarms can't be steps.
- Home: phrases for automations. Give one a phrase like "it's morning time". Said to the assistant out loud, the exact phrase (with or without "Hey Promptly" and "please") runs it straight away without the AI; "run" and its name works too. Typed in a chat, the assistant runs it by its name or phrase, and can list the home's automations. Anything that isn't exactly a phrase is left to the assistant, which asks rather than guesses. Two automations in a home can't share a phrase.
- Home: each automation shows how its last runs went, step by step ("Kitchen lights: turned off"), and says so in plain words when a step didn't work. One step failing doesn't stop the rest. If one that runs by itself fails three times in a row, the home's owner is told once.
- Promptly for Android: "Hey Promptly" is back, as a switch that is off until you turn it on (Phone assistant settings, this phone only). The listening happens on the phone and nothing is sent anywhere until you've said the phrase and then gone on to speak. It needs Promptly to be your phone's assistant, shows Android's green dot and a notification while it listens, and says so on the switch. Only "Hey Promptly" sets it off; "Promptly" on its own no longer does.
- "Hey Promptly" gets out of the way by itself: it lets go of the microphone while you drive with P Maps, while the phone is connected to a car, during any call or voice room, and while another app is recording, and picks it up again afterwards. The notification says which.
- "Hey Promptly" never turns your music down by mistake. When it thinks it heard the phrase, the assistant opens and waits a few seconds; only if you then speak does the music pause and the conversation start. If you don't, it closes without a sound. A conversation it started ends by itself a few seconds after the last answer.
- "Hey Promptly" answers on a locked phone without unlocking. Anything private (calling, messaging, opening apps) still waits for an unlock, and an "Answer when the phone is locked" switch turns this off.

### Changed

- Home: people who are in a home but don't run it now only use it: devices, room lights, speakers and the assistant. Adding or removing devices and brands, rooms, naming and moving devices, boxes, music and people are for the owner and co-owners, and the page no longer shows those controls to members. Before, any member could add devices, change rooms and add a box.
- Home: moving a box out of a home ("Move or give away") now also makes it forget that home's brands, sign-ins, linked music and rooms. Before, they stayed on the box for whoever had it next.
- When an admin deletes the account of someone who owns a home, the home passes to someone in it: its longest-standing co-owner, or if there is none, whoever has been in it longest. A home nobody else is in is deleted and its box wiped. The admin is told how many homes, never which or what's in them. Before, the home was deleted along with the account whoever else was in it.
- Automations is now "AI tasks": the place for things the AI does for you on a schedule, like a morning news digest. "New AI task" opens one simple form, with three ready-made ones to start from, and no longer asks "simple or advanced?" first. Flows you already have are still listed there, still run and still open in the flow editor; building a new flow is a link at the bottom of the page on a computer. Automations for your home's devices are made on the Home page.
- "Hey Promptly" runs apart from the rest of the app, so a fault in the listening can't stop Promptly, a trip or the car's screen. If it stops unexpectedly three times in ten minutes it turns itself off and tells you.
- In the car, asked to call someone, the assistant now says "I can only call from your phone." The microphone button on the car's map is how you talk to it there; the car never listens for "Hey Promptly".

### Fixed

- Passwords: ticking "Show 'passwords need attention' on my Today page" in the Security check now puts that card on your Today. On an account made since new accounts started without the Passwords card, the tick did nothing you could see. Hide the card in Customise afterwards and it stays hidden.
- Passwords: a shared vault you'd just accepted could show as "(can't open)" with none of its logins. It happened when the vault page was syncing by itself at the moment you pressed Accept (more likely with the browser extension running), and the sync put back what it had read before your choice. Accepting, comparing safety words and trusting a changed key now hold whatever a sync is doing. The fix is in the web vault, and in the browser extension from its next version.
- Passwords extension 0.2.4: carries the shared-vault fix above. Nothing else changed in it.
- Passwords extension 0.2.5: the "Save this login?" bar no longer shows as a black box. With the computer set to dark, the browser painted the whole area around the bar black; it is now see-through, with only the card drawn. And on a page that was busy drawing itself just after you signed in, the bar came up with nothing in it and stayed there, covering whatever was under the top right corner: it now waits and asks again, so the question appears.
- Passwords extension: a save bar with nothing left to ask goes away (the sign-in turned out to have failed, you answered in the toolbar panel, the vault locked, or five minutes passed), and no longer sits unseen over the page taking clicks meant for it.
- Maps on a server where Maps isn't turned on: opening it showed an error page, not the "Maps isn't turned on yet" (or "Building your map") page. The map's settings arrive a moment after the page opens, and the page tripped over itself when they did.
- Contacts: a contact that disappears while you have it open (deleted on another device, or an import undone) now says "This contact is gone"; it used to blank the screen with an error.
- Screen readers: the "name this person" box in Photos now says which list it controls, the new-item box in a shopping list reads its "Press Enter" hint, links in the AI's answers in Mail and in item panels are announced with their text, and Workout's number boxes no longer claim a range they didn't keep to.
- Rooms on a phone: pressing Send no longer drops the keyboard, so you can type the next message straight away.
- Ctrl+K: Enter pressed the moment a row appeared was sometimes lost, and search results landing threw away a row you had picked with the arrows. The highlighted row is now always the one Enter takes, and a row you picked stays picked while results come in.
- Porch → Settings → Notifications: two switches changed one straight after the other both stick. The second used to put the first one back.
- Mail: an email you send is always filed in the mailbox's Sent folder. If the connection to the mail server had gone quiet at that moment, the email went but its copy was never filed, so it was missing from Sent in other mail apps. Promptly now looks on a new connection and files it there, unless it is already there.
- Rooms → Calls: missed calls you hadn't seen are always bold and red when you open the tab. Now and then they came up already marked as seen.
- Dark theme: white words on red were hard to read in 13 places (the "New" line and marker in Rooms, the live marker and the leave and screen-share buttons in voice rooms, Remove and Delete buttons in Mail, Notes, Porch admin and app items, and the Passwords error message). They now sit on a deeper red.

## [0.49.1] - 2026-11-17

### Added

- Home: ask for a kind of music and it just plays. "Play some jazz", "put on something relaxing", "play 90s rock in the kitchen" or simply "play music" starts a mix straight away, and the assistant says what it put on in a few words instead of coming back with a list or a question. It picks a playlist named for what you asked if Tidal has one, otherwise a mix that doesn't end, grown from the closest artist or song. "Play music" carries on from what was played at home last, or what Tidal suggests for the account. A named thing is still never guessed: two albums called "Blue" is still a question. Needs the server's Home box to update (connector 0.8.0).
- Home: with more than one speaker and none named, music goes to the one that is already playing. If none or several are playing, it still asks which.

### Changed

- Home: the music service's own web page (port 8095) no longer answers on your home network, only on the server itself. Nobody needs it there: speakers fetch music and cover art from its other port (8097), which is unchanged. It was behind a sign-in only the Home box has; now it isn't reachable at all. Applies on Linux and Unraid servers after the Home box updates; `HOME_MUSIC_BIND=` (empty) in `.env` puts it back.

## [0.49.0] - 2026-11-17

### Added

- Home: play music by name. Ask in a chat or out loud, "play Miles Davis in the lounge", "play the album Kind of Blue", "play Yesterday by The Beatles in the kitchen", and it plays from Tidal on that speaker. It starts straight away when one result is plainly what you asked for; when two things share the name it asks which you meant, and it never picks a speaker for you when more than one could be meant.
- Home → settings → Music: the home's owner links Tidal there. You sign in on Tidal's own site (link.tidal.com) with a short code, so your Tidal password is never typed into Promptly, and what Tidal hands back stays on the home's box. Everyone in the home can see it's linked; only the owner can link or unlink. It also lists which of the home's speakers can play music by name.
- The server's Home box gains a music service (Music Assistant, out of sight like Home Assistant) for this. It is set up by itself on the next update, and only looks for the kinds of speaker the home has added (a WiiM, for example): nothing joins a home by itself. About 3.2 GB more disk and 450 MB of memory; set `HOME_MUSIC_URL=` in `.env` to leave it out. Needs the Home box to update (connector 0.7.0). On Docker Desktop (Windows, macOS) music can be linked and searched but not played, because speakers can't reach the music service there.

### Changed


## [0.48.0] - 2026-11-17

### Added

- Home in chat and on the phone assistant: ask what's on at home ("are the kitchen lights on?", "what's playing?") and have it switch lights (on, off, brightness, colours, warm or cool white), plugs, fans, scenes and speakers (play, pause, next, previous, volume, mute). Only for people in a home, and only their own home. It never unlocks, opens or disarms anything: locks, garage doors, gates and alarms stay on the Home page.
- Phone assistant: simple device commands happen at once, without waiting for the AI: "turn off the kitchen lights", "set lounge to 30%", "make the desk lamp warm white", "pause the music", "volume 40 in the study", "turn on movie night". It only does this when the room or device you named is exactly one thing; anything it isn't sure of goes to the AI, which can ask which you meant.
- Home: "play preset 3" (spoken, or in a chat) starts a numbered favourite saved on a WiiM speaker in the WiiM Home app, such as a Tidal playlist. Needs the server's Home box to update (connector 0.6.0).
- Rooms: a file you send can now be up to 1 GB (it was 50 MB). A big file goes up in pieces, so a dropped connection carries on from where it got to instead of starting again. A file over 1 GB is refused before anything is sent, with a note to put it in your files and use Send to… instead. Servers without big uploads switched on stay at 50 MB.
- Files: a new "Rooms uploads" list (in the Files menu) shows every file you've sent in Rooms, where you sent it, its size, and what they add up to. You can download one or remove it. Removing a file takes it away for everyone in that conversation; the message stays and says "File removed". These files stay with Rooms: they aren't mixed in with your other files and AI never reads them.

### Changed

- Rooms: files you send now count towards your own storage, the same total your other files use, and show as their own line under Storage. A file that would take you over your limit is refused with a plain message. Files sent before this update count too.
- Rooms: sending one of your saved GIFs now follows the same limits as any attached file (30 waiting to be sent, and your storage).

## [0.47.0] - 2026-11-17

### Added

- Voice rooms on Android: a Sound button on the channel page opens a list on the phone to send the sound to the phone, its speaker, wired headphones or a Bluetooth device by name. Needs the next phone app; the list stays on the phone.
- Home: air conditioning has real controls. Pick a mode (Cool, Heat, Dry, Fan, Auto), set the temperature and fan speed, and see the room's temperature. A ducted system (AirTouch 5) shows its unit once with its zones listed under it; each zone is a tile in its own room that turns on and off with a tap.
- Home: speakers and TVs show what's playing with its picture, and have play, pause, next, previous, volume, mute, a choice of input, and "Play together with" to group speakers. Each shows only what it can do. WiiM is offered when you add a device.
- Home: robot vacuums (start, pause, send home, find it), scenes (a row of buttons in each room), fans that turn side to side, humidifiers, valves and remotes now have controls. Any other kind of device a brand brings is shown with its name and what it's doing, instead of being left out.
- P Maps (Android, phone and car): the fixed speed cameras the map knows about are drawn on the map, around you and along a trip, with a Speed cameras choice (Show and warn / Off) in the Drive menu and the trip's options. From the map data already on your server and in offline areas; it doesn't know every camera.

### Changed

- Passwords extension 0.2.3: when a passkey is wanted and your vault is locked, the passkey window asks for your master password and nothing after it; the passkey PIN is only asked when the vault is already open (D139).
- Workout on a phone: the set type is a small chip that opens the four choices, next to "Last" and Use; hold − or + to keep stepping; a second Finish button appears under the last exercise once every set is ticked; tap the rest countdown to fill the screen with it.
- Passwords on Android (next Promptly for Android): in an app you haven't filled before, the logins that look like they belong to it are now listed by name above "Search Passwords" (for example your Netflix login in the Netflix app). Tapping one still checks the app first, and asks you if the site doesn't vouch for it.
- Passwords on Android: a card on the main screen tells you when Chrome isn't using Passwords yet (Chrome only fills from Google until you pick "Autofill using another service" in its settings), with a button that opens that setting.
- Home: turning an air conditioner on brings back the mode it was last in. Before, the system underneath chose for you, and chose heating before cooling.
- Home: devices in a room are in a steadier order: lights, then air con, speakers and TVs, then the rest.
- Home: a brand that needs you to sign in on its maker's own website now says plainly that it isn't supported yet, instead of stopping without a reason.
- Home: when adding a device, the box asking for its network address is labelled "Address", and WiiM and AirTouch 5 say where to find it.
- Home: long readings are shortened ("0.028 m³", not "0.028316846592 m³").
- P Maps on Android Auto: the map is light by day and dark by night by the sun where you are (or your Always light / Always dark choice), as on the phone. It used to follow the car's own day/night signal alone, and some cars say night all day.
- P Maps on Android Auto: the speed limit sign has moved from the top of the map to the bottom, next to your speed.
- P Maps on the phone: the speed shown while driving is the GPS's own reading only (never worked out from two positions), is asked for more often, turns amber at 3 km/h over the limit and red at 5 over, and shows dashes when the GPS has gone quiet.

### Fixed

- Passwords extension tests no longer depend on the test computer: a locked screen on it locked every vault under test, and a test browser that refuses its own passkey request at once took the panel's offer with it. The extension download (0.2.3) is rebuilt with the faster import.
- Promptly Home: "Add a device" only starts set-ups for the brands it offers. Home Assistant's general tools (fetch a web address, open a database, ping) could be started by anyone in a home by asking the server directly, and on this server's own box they would have run from the server's machine; they're now refused and never offered. An over-large set-up answer is refused before it can drop the box's connection.
- Rooms: a file attached to a message and never sent is now wiped after a day (it used to stay on the server for good), and one person can have at most 30 files waiting to be sent, so the disk can't be filled that way.
- Chat on a phone in plain Chrome: the message box is no longer cut off at the bottom. The main layout now sizes itself to the part of the screen the browser actually shows, as the other apps already did.
- P Maps: the message for a phone app that gives no location no longer tells an admin to add a Google Play key; it says to update the app and allow Location.
- Passwords on Android: sign-in boxes labelled "Email address" got no suggestions unless the app marked them as an email box; they do now, and so do sign-ins that use a phone number, a customer ID or a client number.
- Passwords on Android: long-pressing a box and choosing Autofill now always offers "Search Passwords", even on a box Passwords couldn't recognise.
- Passwords on Android: apps with Australian or British style names (au.com.…, uk.co.…) are now matched to their sites.
- Home: sorting several devices into a room no longer stops at the first one that can't be moved; the rest still go, and one that can't be renamed or placed says why in plain words.
- P Maps (Android, phone and car): the time left and arrival time now come down as you drive. On a long stretch of one road (a motorway) the traffic check measured that road from where it began, not from where you were, so the time sat still until the next turn; a traffic answer is also dropped once it's old or far beyond the trip's own count.
- P Maps on Android Auto: your speed now shows on the car's map, with or without a trip, beside the road's limit. It is the GPS's own speed reading, shown as each one arrives (about once a second), goes amber at 3 km/h over the limit and red at 5 over, and shows dashes when there has been no reading for 3 seconds. With no trip on, the car now shows the road's limit too.
- P Maps (Android, phone and car): the fixed speed cameras the map knows about are drawn on the map, around you and along a trip, with a Speed cameras choice (Show and warn / Off) in the Drive menu and the trip's options. From the map data already on your server and in offline areas; it doesn't know every camera.
- Rooms: the red unread-count badge is readable in the dark theme (white on a deeper red; it was white on light red).
- Passwords: importing a large file (thousands of logins) no longer slows to a crawl. Each saved item was making the vault and the browser extension reload everything; a 5,000-item import that ran past ten minutes now takes about half a minute.

## [0.46.0] - 2026-11-16

### Changed

- Passwords extension 0.2.2: clicking a card box on a checkout lists your saved cards (name, brand and last four digits). Pick one and the toolbar panel opens with it at the top; Fill there asks once, then fills every card box on the page. Cards still never fill from one click on the page.
- Passwords on Android (next Promptly for Android): using a passkey takes one step. With fingerprint unlock on, one touch signs you in whether the vault was locked or open. Without it, an open vault asks for your passkey PIN and a locked one for your master password, never one after the other. A login marked "ask again" isn't asked for twice either.
- Passwords on Android: after you type your master password on a phone with a fingerprint set up, it asks once whether to use your fingerprint next time. It was only in Settings before.

### Fixed

- Mail with Gmail: a new email that Promptly saw in All Mail before it saw it in the Inbox made that Inbox check fail, over and over for up to half an hour. Until then the email sat under Archive, you weren't told about it, and anything else that arrived with it was held back too. (Since v0.31.0; the tests that would have caught it need a real mail server and weren't being run. `scripts/check` now starts one.)
- Passwords extension: a card box no longer says "No saved logins for this site". With no cards saved it says "No saved cards".
- Passwords extension: on checkouts that keep the card number in its own small frame, the menu was squeezed into that frame and cut off. The page around the frame now draws it, whole, under the box.
- Home: someone sending wrong keys to the home box's line could get every box turned away for ten minutes, this server's own included. Wrong tries are now counted per caller.
- Chat: the rule that lets the assistant open an address made of your own words without asking is stricter. The site has to be one you named, and your words have to come in the order you wrote them, so a web page can't use such an address to pass anything along.
- Notifications: a browser's push address has to be a real push service on the internet. Before, a signed-in person could register an address inside the server's own network.
- Rooms: a voice message that keeps the converter busy is stopped after two minutes, and a picture too big to open safely (a link's preview, an attachment) is left unopened.
- Home: ids passed on to the home box can no longer be "." or "..".

## [0.45.0] - 2026-11-16

### Added

- Calls on Android: with a headset or the car connected, the Speaker button becomes a sound picker listing the phone, the speaker, wired headphones and each Bluetooth device by name.
- Rooms camera: "Phone camera" hands over to your phone's own camera app in one tap, for a sharper photo than a camera inside a web page can take (the camera app merges frames, balances light and sharpens). The photo comes back to the same Retake / Send screen. It's also offered when Promptly isn't allowed to use the camera.

### Changed

- Home: adding a brand no longer ends in a form for every device. What it brought goes straight into the rooms its own app knows (a room is made when you don't have one by that name; "Lounge Room" is never guessed to be "Living Room"), and you get one line: "Added Philips Hue: 1 light in Lounge Room." "Change names or rooms" is there if you want it, and anything that came with no room is offered for sorting, now or later.
- Home: rooms have one place of their own (the Rooms button): make a room, rename it, put rooms in order, fold one into another, or remove one. "Sort into rooms" puts several devices into a room at once.
- Home: a new home starts with no rooms. It used to come with Living Room, Kitchen and Bedroom already made, which is how a home ended up with both a Living Room and Hue's Lounge Room. Homes that already have them keep them; remove or merge them under Rooms.
- Home: a room with two or more lights has one switch for all of them. Where the brand has its own group for exactly those lights (a Hue room), that's what is switched, so they change together.
- Home: a bridge or hub isn't a device you place, and a brand's own "room" or "zone" of lights isn't one either. Neither gets a tile or asks for a name; bridges are listed under Home settings. If you already added Hue, its bridge and its room disappear from your devices by themselves and your lights stay where they are. Hue zones aren't shown for now.
- Home, Philips Hue: the step says which button and how long ("Press the big round button on top of your Hue bridge, then tap \"I've pressed it\" within 30 seconds."), its button says "I've pressed it", and a miss says "The bridge didn't see its button pressed" in place of "Failed to register". Common problems with any brand (can't reach it, sign-in refused, already added) are in plain words.
- Home: speakers have a speaker icon and say "Not playing" when idle, where they showed a TV and "Off". Several speakers that play as one are kept and marked "Group".

### Fixed

- Updating: an update that brings a newer update script now hands the rest of the update over to it. Before, the old script finished the job, so a one-time set-up step that arrived with the update (Promptly Home's containers in v0.44.0) only happened on the update after.
- Home: nothing joins your home unless you add it. A fresh Home Assistant set up anything it found on the network before it had finished its own first start, so a house's Chromecast speakers appeared on the Home page with nobody adding them. It now doesn't look for devices until that first start is done, and what it finds waits under Add a device → Found on your network. If that happened in your home, the next update puts those back under Found on your network (unless you've since named one or put it in a room, in which case they're left alone) and tells you once.
- Home: what went wrong in a set-up step looks like a message, with an icon. It was drawn in a bordered box that looked like a field to type in.
- Rooms on a phone: opening the keyboard no longer hides the latest messages. The list kept its top where it was when it got shorter, so the last few messages (or the photo you'd just sent) slid under the message box until something else moved the list. Now the latest message stays in view when the keyboard opens, its suggestion strip changes, the message box grows or the "replying to" bar shows; if you'd scrolled up to read, your place is kept.
- On Android the page now gets shorter when the keyboard opens (everywhere in Promptly), so a box at the bottom of the screen sits just above the keyboard. On phones that draw behind the gesture bar, Chrome's own figure for the visible area was a little too tall with the keyboard up, and the bottom of the Rooms message box was cut off.
- Rooms: a photo in a conversation is shown from a larger copy (1440 pixels, up from 720), so it is no longer stretched and soft on a phone's screen. Photos already sent keep the copy they have.
- Rooms camera: a photo is taken at the camera's own size (up to about 12 megapixels). Where the phone offered less, it was being taken at the size of the preview, about 2 megapixels, so it looked soft.

## [0.44.0] - 2026-11-15

### Added

- Promptly Home is bundled in. An update adds Home Assistant (out of sight) and Promptly's connector to it as part of Promptly itself, and they connect by themselves: no box to prepare, no setup string, no code. Turn Promptly Home on in Admin → Home and open Home: your home is there, ready for "Add a device"; add the rest of your household from Home's settings. About 3.5 GB of disk and roughly half a gigabyte of memory; take `home` out of COMPOSE_PROFILES to leave it out.
- Home on Linux and Unraid: Home Assistant shares the server's network so it finds devices by itself, and its own screens listen on this machine only (127.0.0.1), so nothing on your home network can open them. On Docker Desktop it's on Promptly's private network, and devices are added by brand with their address.
- Home: while it's starting (a minute or two, longer the first time) or its Home Assistant is restarting, the Home page says "Home is starting up" and fills in by itself; Admin → Home shows whether this server's home box is running.
- The full backup (scripts/backup) now includes what Home knows about your devices and bridges, and restore puts it back.

### Changed

- Admin → Home: preparing a separate home box, its card and its list are under "Other homes (advanced)", closed by default. The Home page no longer starts with "add your home box".

### Fixed

- Home: a light's brightness (or any slider) could snap back while you were dragging it, because the light's own updates arrived mid-drag, and letting go then changed nothing. The slider now holds its place while you're on it.

## [0.43.0] - 2026-11-15

### Added

- Promptly Home (off until an admin turns it on in Admin → Home): the smart devices in your home, in Promptly. A small box in the home runs Home Assistant out of sight and connects out to this server, so nothing is opened on the home's router. An admin prepares a box (Admin → Home has the steps, and the two commands to start one with Docker); whoever gets it plugs it in, scans the code on its card and taps Add this box.
- Home: "Add a device" shows what the box has found on your network and a list of brands (Philips Hue, LIFX, TP-Link Kasa and Tapo, Shelly, WiZ, Sonos, ESPHome and the rest behind a search), then that brand's own steps one at a time: a field to fill in, "press the button on the bridge", what went wrong in words. What you type goes straight to your box and is kept nowhere else. When it's added you name it and pick its room.
- Home: devices by room. Lights, plugs, switches and fans turn on and off with a tap; "…" opens brightness, warmth and colour, or a fan's speed. Blinds, thermostats, speakers and locks open their own controls. A lock, a garage door or a gate asks "are you sure?" before it opens. Temperatures, doors, movement and batteries sit in a row under each room. It says so when the box is offline.
- Home settings: rename the home, add or remove the people in it, leave it, see the box's status, move or give away the box, and remove a brand you added. A home's devices are seen only by the people in that home: not by other homes and not by admins. There are no guests.

## [0.42.0] - 2026-11-15

### Added

- Rooms on a phone: a camera button in the message box, like Messenger's. It opens the camera inside Rooms: tap the round button for a photo, press and hold it for a video (up to a minute, with sound). You see what you took, with Retake, room for a few words, and Send. Switch between the front and back camera, and turn the light on where the phone has one. It tucks away while you type, and "Camera" is under + too. The camera and microphone are let go the moment you close it.
- Rooms: a video in a message plays right there, where it used to be a file to download.
- Rooms: your messages in a conversation (a DM or a group conversation) say how far they've got. Under your latest: Sent, then Delivered once it has reached one of their devices (an open page has it, or their phone's push service took the notification), then Seen with their picture. In a group conversation each person's picture sits under the last of your messages they've read. Space rooms show none of this.
- Rooms: mute a room, a conversation or a whole space for 1 hour, 8 hours or until tomorrow morning (room settings, space settings). It's quiet until then, mentions included, and then goes back to the level it had. Calls still ring. A muted room shows the crossed bell in the list and doesn't count towards the Rooms number.
- Rooms on Android: reading a conversation anywhere (another device, the page, or replying) takes its notification off your phone, even with the app closed. A message you'd already read that turns up late isn't shown. Needs the next Promptly for Android; browsers aren't sent these, because a push that shows nothing makes Chrome put up its own notice.
- Admin → Rooms has the server-wide switches for messages: Sent / Delivered / Seen on or off, the notification level people start with in a space, voice messages on or off and how long one may be, whether their words are written out (only with this server's own speech-to-text, also with a cloud service, or never), and polls on or off.
- Rooms calls on Android (next Promptly for Android): a missed call's notification has a **Call back** button. One tap rings them from the phone, with no page to open first, and the "Missed call" notification goes.
- Rooms: GIFs play in the conversation. Paste or attach a GIF (or an animated WebP) and it loops in place; tap to open it. If your device asks for less motion, or the file is over 8 MB, it waits as a still with a GIF badge until you tap it.
- Rooms: save a GIF to send again. The bookmark on a GIF (long-press → Save GIF on a phone) keeps your own copy on this server; the new GIF button by the message box (in the + menu on a phone) shows your saved GIFs and sends one in a tap. Works in conversations and in a space's rooms.
- Rooms: GIF search, if an admin turns it on (Admin → Rooms) and enters a GIPHY or KLIPY key. Both libraries only allow searches and GIFs to go straight from each person's device to them, with no copies kept by the app, so that is how it works: the library sees the device's internet address and the words searched, not who you are or this server's address. Off by default; your own and saved GIFs need none of it.
- Rooms: a link gets a preview card with the page's name, a line about it and a picture. This server fetches the page once and keeps its own small copy of the picture, so nobody's device contacts the site unless they tap the link. The sender can take the card off (the × on it, or long-press → Remove link preview). Links into this Promptly, and messages that are already a place or other card, get none. An admin can turn previews off.
- Rooms: a space can have its own emoji. Its owner and admins add a picture with a name (Space settings → Emoji); everyone in the space types `:name:` or picks it from the emoji button, in messages and as reactions.
- Admin → Rooms: one place for the server-wide Rooms settings (GIF search and its key, link previews, emoji limits), with pointers to Calls and Storage and the fixed limits listed.
- Rooms: voice messages, in conversations and in a space's text rooms. With nothing typed, Send is a mic: hold it to record and let go to send, slide left to cancel, or slide up to lock it and keep talking hands-free. A tap (or Enter on a keyboard) records hands-free until you press Send; Escape cancels. The message has a waveform you can tap or drag through, its length, 1× / 1.5× / 2× speed and a dot until you've played it, and it keeps playing while you scroll.
- Rooms: a voice message's words appear underneath it once the server has written them out (with its own speech-to-text; nothing if that isn't set up). They're what the notification and the conversation list show, and search finds them.
- Rooms: polls. "Ask a poll" in the composer's + menu: a question, two to ten answers, pick one or pick any, optionally hide who voted, optionally a closing time. Everyone's card shows the counts as they change; tap to vote, tap again to change your mind or take it back. "See votes" shows who picked what (never for a hidden-voters poll). Whoever asked, or an admin of the space, can close it.
- Server settings for Rooms (no admin screen yet): voice messages on or off, how long one may be, whether they're written out, and polls on or off.

### Changed

- Workout on a phone: logging a set is easier to hit mid-workout. The weight and reps steppers in the set editor now match, with bigger − / + and a taller Done; set rows, ticks, the exercise menu and "Add set" are all at least thumb-sized; Delete sits away from Done; the keypad's own key moves from weight to reps, then puts the keypad away, and while the keypad is up the editor slides so Done stays on screen; and a tick gives a short buzz (when Vibrate is on).
- Workout: the rest countdown is larger, so it reads from the bench with the phone on the floor.
- Workout: small text on the plan, history, progress and routine screens is a size up, and their small buttons (Calendar / Routines, the routine editor's move, swap and remove, History, Log past workout, the exercise picker's muscle filters, the settings switches) are easier to hit. Nothing moved.
- Rooms calls: a conversation you've muted, or set to Nothing, doesn't ring you. No ring, no heads-up, and no missed-call notification; the caller hears it ring out as usual, and the "Missed call" line is there in the conversation when you look. "Mentions only" still rings.
- Rooms calls: when the person you rang presses Decline, you're told "Can't talk right now" on the call screen and in the conversation. "No answer" is now only for a call nobody picked up.
- A missed call's notification has a Message button beside Call back: type a reply right there (Android and Chrome).
- Mail on a phone: swiping an email follows your finger, springs back if you let go early, and slides off with the gap closing up when you go far enough, with a tick as it crosses the mark.
- Rooms: `@promptly` only sees the one message that mentions it and, when that message is a reply, the one message you replied to (who wrote it and its words; a voice message's written-out words). So "@promptly double this" works as a reply to the recipe, and you can follow up by replying to its answer. It never sees earlier messages, anyone else's messages, files or pictures, and nothing can switch that on.
- Porch search finds posts by their words, place and who posted them. It no longer uses the photo model to match other people's posts by what's in their pictures. Searching your own library in Photos is unchanged.
- Rooms calls on Android (next Promptly for Android): during a voice call held to your ear the screen goes dark, as on a phone call, so your cheek can't press Mute or Hang up. It stays on with the loudspeaker, a headset, or video.
- P Maps driving (phone and car, next Promptly for Android): the arrow that shows where you are is a quarter bigger.

### Fixed

- Photo editor (Photos and a Porch post): picking Square or another shape before the picture had finished loading showed the shape as chosen but didn't crop. It crops as soon as the picture arrives.
- Notes: Tidy up, Make a list, Suggest a title, Make an event and Turn into tasks all failed with "Something went wrong" since v0.40.0 (the note's assistant wasn't told who was asking, which the server now insists on). They work again.
- Workout: ticking a warm-up set no longer changes the next warm-up's suggested weight to the one you just did (20 → 20 → 20); each keeps its own step up the ramp (20 → 32.5 → 47.5).
- Workout on a narrow phone (360 px): the weight in the set editor was cut off ("47.") and the tick on Done shrank to a dot.
- Promptly for Android: a map link opened from another app (an address in a message, a geo: link) shows that place even when P Maps is already open. It used to just bring the open map forward.
- Account → Notifications no longer talks about exam grading (Study is gone); it says what notifications are for now.
- Promptly for Android tells the server its new version the first time it starts after an update, not up to a day later, so the server knows straight away what that version can do.
- Mail on a phone: the notice after archiving or deleting is one slim line that sits above the folders bar, where it used to be a tall card over it. Several in a row share one notice ("Archived 3 conversations"), where each used to add another card; Undo puts back the last one. The notice sits above the Ask bar too.
- Short notices with an action ("Archived · Undo") are one line everywhere, with the action at the end.
- Rooms calls on a phone with the Promptly app: calling someone showed two call screens, one after the other (the page's, then the app's), and after hanging up you landed on the page's again saying the call was cancelled or ended. There is now one call screen, the app's, from the tap to hanging up, and you come straight back to the conversation. The conversation shows a green bar while the app holds the call.

### Removed

- Rooms: the "Promptly can read this room" switch, and "Let Promptly read this conversation" in DMs, are gone, along with the "AI can read this room" badges. Nothing can turn room reading on any more. Rooms and Porch are never read or indexed by AI.
- Chat and Talk can no longer read Rooms: the `read_room` tool and voice "any messages?" (`rooms_unread`) are removed. Today and "what's my day" still say who has written and how many, never what was said. Sending a Rooms message from chat or by voice, after your yes, still works.

## [0.41.0] - 2026-11-15

### Added

- Rooms: a message that hasn't gone yet (still sending, or it failed) is kept on your device. Reload the page or close the app and it's back under the conversation, and it sends by itself; a message that had in fact arrived isn't posted twice. Kept per person and cleared when you sign out, along with what you'd typed but not sent.
- Rooms: a place sent from P Maps shows as a card: a small picture of the map with a pin, the name and address, and Directions and Open in P Maps. The picture is drawn from your own server's map; nothing goes to an outside map service.
- P Maps: Share on a place, and "Tell someone when you'll arrive" on a trip, now ask how: Send in Rooms (pick a conversation; the place goes as a card, and the trip as "On my way to… I should get there about…" with the place), or share another way as before. Nothing is sent until you press Send in the conversation.
- Mail: Share on an email offers Send in Rooms: pick a conversation and the subject, who it's from and a short piece of it wait there as a draft to trim and send. The link back to the email opens only for you. Sharing another way works as before.
- P Maps: a link can ask for directions straight away (`/maps?to=…&go=1`), which is what a place card's Directions button uses.
- Today: someone sharing their trip with you shows under "Needs you" and on the Getting there card ("Sam arrives in 12 min"). When they arrive, never where they are.
- Today: a trip or stay on your calendar is called out a day or two before it starts ("Nelly starts tomorrow · 2 nights"), and email waiting for a reply is under "Needs you" with who it's from.
- Today: an event with a place has a Directions button on the schedule, and Coming up includes your next planned workouts.
- Mail: an email that looks like a bill offers "Remind me to pay it", and one that looks like a booking or a date to keep offers "Add to calendar", in a line at the top of the conversation. Nothing is added until you tap and check the details.
- Mail: "Remind me" (it replaces "Make a task") opens a short sheet: what to do, the day it's due and a note such as the amount. The AI has a go at filling it in from the email, and the task in Tasks links back to the email.
- Mail: "Add to Contacts" and "Share" are on the row of buttons under a conversation's subject. Share sends the gist as words (subject, who from, summary) through your phone's share sheet, or copies it on a computer.
- Mail: the Add to calendar sheet has "See it in Maps" once a place is filled in.
- Meals & Macros: "another one", "the same again" and "2 more" log the earlier food again with the same portion and numbers, straight away. The assistant now always has today's entries and what you've eaten in the last few weeks in front of it, so it doesn't look anything up or estimate again.
- Meals & Macros: Undo on the "Added" and "Removed" messages in the diary.
- Rooms: answer a message, or mark it read, from its notification. On Android "Reply" opens a box to type in right there; where a notification has no such box it opens the conversation. "Mark as read" clears the unread count on all your devices.
- Rooms: share into a conversation from other apps on your phone. "Share → P Rooms" on a photo, a video, a file or a link asks which conversation, then opens it with everything attached and ready; nothing is sent until you press Send. (The Android side arrives with the next Promptly phone app.)
- Rooms: "Remind me" on any message (long-press on a phone, the clock in the bar on a computer): in an hour, this evening, tomorrow morning, or just add it to Tasks. It becomes a task in your own Tasks that links back to the message; nobody else is told.
- Rooms: "Plan an event" on a message (long-press on a phone) opens the event editor with the message as its title and everyone in the conversation invited.
- Rooms: a street address in a message is a link that opens the place in Maps.
- Mail: a street address in an email can be tapped. A small window shows it on the map first, with "Open in P Maps" and "Directions" if you want the whole thing. In a formatted email the addresses are listed just under it. The address is looked up on your own server.
- Mail: new mail shows up within a second or two. The mail server now tells Promptly the moment something arrives (IMAP IDLE), where it used to be looked for every 20 seconds. The 20-second look stays as the safety net, and is all that's used with a server that can't do this.
- Today: a stay or a booked day in your email shows under Coming up before it's on your calendar, marked "from an email", with one tap to add it and a cross to put it away for good. Only when the email spells the days out ("Check-in: Fri 20 Nov 2026"); nothing is added until you tap, and it's gone once the calendar has it.
- Maps: a link can open straight into directions to a place from where you are (`/maps?to=…&go=1`), used by the new place window.
- Android app: notifications are shown by the Promptly app itself, with its name and icon, in place of Chrome's. A linked phone registers with Google's push service using your server's own key and receives the same encrypted pushes a browser does; nothing new to set up on the server, and no Google project. Reply and Mark as read work from the notification, and each kind (messages, reminders, mail…) has its own Android channel.
- Account → Notifications on an Android phone with the app: a "The Promptly app" card. Turn on hands the phone to the app (it asks first, links the phone if it isn't, and asks Android's permission); once on, the card says so and has Send test.
- A phone never gets a notification twice: while the app shows notifications, Chrome's own subscription on that phone stays quiet and is left out of the device list. If the app stops (unlinked, removed, or its notifications turned off in Android's settings), Chrome's carries on by itself.

### Changed

- Today: a new account starts without the Passwords, Forms and Automations cards. Customise brings them back. Accounts that already exist keep the Today they have.
- Today: it says "Good evening" until 2 am, then "Up late" until 4, by your own clock.
- Today: tasks open the task itself, not just the list, from the Tasks card, the schedule and Coming up.
- Today: an event that runs over several days is one line in Coming up ("Nelly · until Tuesday") instead of a line for every day, and while you're there it sits at the top of the schedule as "until Tuesday" rather than repeating its start time.
- Today: a bill under "Needs you" says which day it's due ("due tomorrow", "due Monday") instead of "due soon"; messages from several people name them.
- Today on a phone: "Needs you" shows the first three, with a button for the rest, so the day isn't pushed off the screen. The loading outline now matches the page, so it doesn't jump when your day arrives.
- Mail on a phone: a conversation's subject has its own lines under the buttons, instead of a few letters squeezed beside them.
- Ask about your mail, with a conversation open, also looks through the rest of your mail (the sender's other emails first), so "when is this stay?" finds the dates in the host's earlier email.
- Every app's assistant (the Ask tab) keeps working when your phone locks, the screen sleeps or the connection drops: it finishes on the server, and the panel picks it back up, or shows the finished answer, when you return. One message at a time: a second tap while it's still working is held, never run twice.
- The assistant says what it's doing while it works ("Looking up “scotch finger”…", "Searching the web for …", "Reading guzmanygomez.com.au…", "Writing it up…").
- Meals & Macros answers are short: what was logged with calories and protein, and what's left today. Web addresses go under a "Sources" line you can open, in every app's assistant.
- Meals & Macros logs faster: one lookup for a whole meal, and no web search for food it already knows.
- Meals & Macros Trends: today's half-logged day no longer drags down the averages. It counts once you mark the day complete.
- The widget's "Log food" opens the Ask tab with the cursor in the box, which now asks "What did you eat?".
- P Maps: a place's panel is tidier. Directions and "From here" on top; then Save, Share and More in one row, with Add to a list, Set as Home, Set as Work and Copy coordinates under More. A place you've saved shows as "Saved" with a tick (and Home or Work say so) instead of looking like another button to press; "Edit" beside it renames or removes it.
- P Maps on a phone: a place's panel is only as tall as what it says, so more of the map and the pin stay in view.
- P Maps opens where you left the map on this device. With nothing to go on and no location yet, it opens on Home (or the last place you looked at) instead of the whole country.
- P Maps: choosing where to start, or adding a stop, lists Home, Work, your car and recent places to tap, above typing or choosing on the map.
- P Maps: search results say how far each one is from you.
- P Maps: the directions panel has a share button that tells someone when you'll arrive ("On my way to… I should get there about 5:40 pm") with a link to the place, through your phone's own share sheet.
- Chat: after a web search, opening an address made only of your own words (a shop's search page for what you asked about) no longer waits for a yes. Anything else Promptly makes up itself still asks. The approval card is shorter: the site, the address once, and buttons that fit a phone.
- Chat: when Promptly needs your OK to open a page (or look at your timeline), the reply now stops at the card and waits. Yes opens it and the answer carries on using what it found; No carries on without it. If nobody answers for a couple of minutes the reply finishes without it, and the card stays there to answer later, as before.

### Fixed

- P Maps in the Android app: "my location" works on the map page even where Chrome can't check the app against your server (the "NoTwaFound" error). The app passes its own GPS to the page through your server, only while the map is open, and nothing is kept. The first time, the location button asks. The followed dot stays in the part of the map the panel leaves showing.
- Today: the Body & Health card no longer shows "Sleep 0 h" and "Steps 0" for someone who only logs their weight. A goal the Health app came with shows once you've logged that thing at least once.
- Today: hiding the Mail, Passwords, Forms, Notes, Porch or Hanging out now card in Customise now sticks. The server was quietly dropping those six from what you'd hidden.
- Today, the Today widget, "Read me my day" and the Journal's day strip: an all-day event showed on two days if you live far from UTC (in Brisbane, on its own day and again the next morning). All-day events are now on their own day wherever you are.
- Mail on a phone: the Compose button floated in the middle of the list, over senders and subjects. It now sits in the bottom corner, and the list scrolls clear of it.
- The assistant in an app could sit on "Thinking…" for ever. A stream that stopped without an ending (a sleeping phone, a dropped connection, a model that went quiet) was never noticed. Every message now ends with an answer or a plain error with "Try again".
- Meals & Macros said a meal you'd asked for once was "already in today's diary". It was reading the entry it had logged a moment earlier as an old one; each step is now told what the reply has already done, so nothing is repeated or logged twice.
- If the model dies after logging your food but before replying, the food is kept and the reply says what was logged (it used to be thrown away with an error).
- A reply with no words in it is now an error you can retry, not an empty bubble.
- The assistant's box goes back to one line after you send a long message.
- P Maps: Home, a favourite, your car and people sharing with you no longer sit on top of each other when the map is zoomed out; they spread out side by side so each can be seen and tapped.
- P Maps: pressing the location button with no location shows a short line beside the button (and asks the phone again) instead of a message over your Recent list.
- P Maps on a phone: with the panel scrolled, a line and soft shadow under the handle show that rows continue under it, instead of a row that looked cut in half.
- P Maps on a phone: when a place's panel grows or shrinks (More opened, an address arriving, dragging it), the pin slides back to the middle of the map that's still showing. A pin you dropped yourself only moves if the panel would cover it, and once you've moved the map yourself it's left where you put it.
- P Maps on a phone: "Choose on the map" now shrinks the panel to one line so the map is in view while you tap (it could stay covering most of the map); the search results no longer sit under the location and layers buttons; a route's last stop isn't half hidden under the panel.
- P Maps driving (phone and car, next Promptly for Android): a trip planned from an old or rough position (indoors, just out of a car park) is asked for again from where you really are as soon as the phone has a good fix, instead of the arrow waiting at the route's start until you drove to it. Meanwhile the arrow is drawn where you are. A car park or driveway beside the route is left alone, a rough fix never moves the trip, and it asks at most twice.
- P Maps driving (phone and car, next Promptly for Android): on a road the route uses twice (out and back, or a round trip that ends where it started) the arrow and the line ahead stay on the stretch you're actually on instead of jumping to the later pass. A map you're still moving isn't pulled back to you mid-pan: it comes back 15 seconds after you stop.
- P Maps driving: the turn card no longer adds "Then" with the same road's name at a roundabout.
- Rooms: a message could arrive with no notification because Promptly still thought you were looking at that conversation. That lasted a minute after your phone locked, and for as long as a tab sat open on a computer. "Looking" is now per device, lapses within seconds, and needs you to have touched the page in the last two minutes. With the conversation open and focused on the device itself, there's still no notification.
- Rooms: a message that didn't send on a bad connection is sent again by itself when the connection is back, and a message whose "sent" answer got lost is no longer posted twice when it's retried.
- Rooms: reading a conversation on one device (or pressing "Mark as read") clears its notification on your other devices the next time they're open.

## [0.40.2] - 2026-11-13

### Fixed

- Notifications reach a phone that's asleep. Every push was sent as "deliver now or throw it away", so a Rooms message, reminder or anything else only arrived if the phone happened to be awake at that moment; the test notification worked because you send it holding the phone. Pushes are now kept for up to a day until the phone checks in, and messages, calls and reminders wake a dozing phone straight away.

## [0.40.1] - 2026-11-13

### Added

- P Maps: choose a place on the map instead of typing it. When adding a stop or choosing where to start, "Choose on the map" lets you tap the spot. A dropped pin (long-press the map) or any place now has "Directions from here" to make it the start, then you type or tap where you're going.

### Changed

- Widgets no longer scroll, so swiping up on one opens your apps like anywhere else on the home screen. Agenda, Tasks, Notes, One note and the App panel show what fits in the widget's size, whole, then a line like "3 more" that opens the app (the App panel's last place shows "+3" and opens Apps). Ticking tasks and list items off on the widget works as before. Promptly for Android 1.9.3.

### Fixed

- P Maps: a place you pick now lands in the middle of the map you can still see, above the panel, instead of behind it. The same for the go-to-my-location button.
- P Maps: when the phone can't give a location because the Promptly phone app isn't confirmed for this server, it now says that in plain words instead of "Check Location is on (NoTwaFound)".
- Notifications on Android (Promptly for Android 1.9.3): turning notifications on inside a Promptly app on Android 13 or later could fall back to Chrome's own permission, so notifications arrived as Chrome's. The app now shows Android's permission prompt itself, so they arrive as Promptly's.
- Ask about your mail: answers are formatted (bold, lists) instead of showing the raw ** and - marks, start with the direct answer, and are no longer cut off mid-sentence. The whole conversation stays on screen, each question above its answer, instead of only the last answer. It also reads the rest of the conversation and the sender's other recent emails for its best matches, so a booking's dates in the host's earlier email aren't missed.

## [0.40.0] - 2026-11-13

### Added

- App panel widget layout (long-press it, then Settings): "Fit to the widget" (the new default) sizes the icons so all your apps fill the panel, with no empty space below the last row; or choose the apps in a row, the rows showing and Small, Medium or Large icons yourself. App names can be turned off to give the icons more room. Promptly for Android 1.9.2.

### Changed

- Every app's assistant now knows today's date and time in your time zone, as chat does: Mail, Forms, the editors' Ask and AI tools, P Maps, @promptly in Rooms, the Tasks copilot and workspace Ask. "Tomorrow" means tomorrow, not the day after your newest email.
- P Maps (Promptly for Android 1.9.2): the map now follows you the way Waze does, on the car's screen and the phone: from behind the car, facing the way you're going, tilted, with you low on the screen and the zoom easing in and out with your speed. With no trip set it does the same while you drive. Move the map yourself and it comes back after 15 seconds.
- P Maps: no notifications on the phone while you drive. A trip's own notification (Android needs one) is now silent with no status-bar icon, and the next-turn alert, which is only sent while another app is in front on the car's screen, is silent on the phone. Someone sharing a trip with you still tells you.

### Fixed

- Ask about your mail finds the email you mean even when it shares no words with your question. It works out what to search for first (a stay tomorrow → booking, check-in, welcome guide, lockbox and so on), searches by the best match rather than the newest email, also finds the start of a word ("lock" finds "lockbox"), and always looks at your newest emails too. Follow-up questions remember the last few questions and answers, so "the Nelly" makes sense after you've asked about it.
- Ask about your mail tells an admin, in one quiet line, when AI search for mail is off and it could only match words.
- P Maps: on the car's screen the map could stay flat and north-up for a whole trip. That happened when the map came up while a trip was already running (the car's screen coming back, or a trip started on the phone first); it now turns to face your way whenever a trip is running.
- P Maps: only one marker for you. The car's screen also drew the navigation library's own dot, which trailed behind our arrow. The arrow now glides smoothly between GPS fixes, on the road, instead of jumping once a second.
- P Maps: the route line is smoother. It ends under the arrow instead of a little ahead of it, and small kinks in the road's line are gently rounded (real turns stay sharp).

## [0.39.1] - 2026-11-12

### Added

- Widgets can have a see-through background, so your wallpaper shows behind them. Choose Solid or See-through for each widget in its settings (long-press the widget, then Settings). Widgets that had no settings now have a small settings screen for this. Promptly for Android 1.9.1.
- The app panel widget only shows whole rows of apps (no half-cut row at the bottom; more rows still scroll), and its small pencil is gone: its settings are in the long-press menu like every other widget's.

### Fixed

- Talk on Android phones: it could stop after a second with "Talk couldn't start on this phone" and drop to one question at a time. Newer Android versions add regional settings (like the temperature unit) to the phone's language, which made the server turn Talk away; it now ignores them. The server log also says why if it ever turns Talk away again.
- Widgets (Promptly for Android 1.9.1): Meals & Macros, and some other new widgets, could turn into a copy of the App panel. The app's release build had merged the widgets into one, so refreshing one redrew the others as it.

## [0.39.0] - 2026-11-12

### Added

- Promptly for Android 1.9.0: eleven new home-screen widgets. **App panel**: the Promptly apps you choose in one place, each with its count (unread in Rooms, Porch and Mail, tasks due, events left today); it can take those apps' own icons off your home screen, and they still open from the panel. **Talk**: one big microphone. **Quick add**: a note, a task, a photo or a voice note, one tap each. **Today**: the weather, what's next and when to leave, tasks due and birthdays, with **Read me my day**. **Meals & Macros**: calories and protein left today as rings, and Log food. **Rooms and Porch**: who has messaged you and the newest Porch photo. **Favourite people**: the people you choose as big circles, a tap from a message or a call. **P Maps**: Home and Work in today's traffic, and when to leave for your next event. **On their way**: who's sharing a trip with you and when they'll arrive. **Countdown**: days until a day you choose (every year, for a birthday). **Health**: your weight trend, Log weight and your next workout. **Mail**: unread mail and who it's from.
- Promptly for Android: "Home-screen widgets" on the app's main screen lists every widget with an Add button that puts it on your home screen in one step.

## [0.38.2] - 2026-11-12

### Fixed

- Apps' Ask tab on a phone: a long web address or a table in an answer made the page wider than the screen, so the bottom bar slid off the side and you had to zoom out. Long links now wrap and wide tables scroll on their own.
- P Maps in the car (Promptly for Android 1.8.1): the app stopped, and the car screen went blank with no way back, when a route had a roundabout the router gave no exit number for. Such a roundabout is now shown as "exit the roundabout" (the spoken direction is unchanged), and a turn the car can't draw no longer takes the app down.
- P Maps in the car: with no trip set, the map now follows you. Android treats the car's screen as the background, so the map got one position when it opened and none after; P Maps now keeps your position coming while it's on the car's screen (a quiet "P Maps is on your car's screen" notification shows meanwhile).
- P Maps in the car: a trip that stops without you ending it (the car asked P Maps to stop, or it stopped by itself) is no longer just gone. The car says so and offers "Carry on", which picks up from where you are with the stops you haven't reached; one that stopped by itself carries on by itself once.

### Changed

- P Maps (phone and car): the route behind you disappears as you drive; only the way ahead is drawn.
- P Maps (phone and car): you're shown as a big white arrow in terracotta pointing the way you're going, instead of a small dot. On the car the route is Promptly's terracotta too, as on the phone.

## [0.38.1] - 2026-11-12

### Changed

- Buttons are the lighter brand terracotta again, the colour they were before v0.37.0, not the deeper shade. Switches, ticked boxes, count badges and selected tabs follow.

## [0.38.0] - 2026-11-12

### Added

- **A notification switch for each device** — Account → Notifications now lists every device with its own on/off switch, and you can flip any of them from whichever device you're on. A device that's off gets nothing at all: messages, calls, reminders, alarms, Porch and the rest. Phones and tablets start on; computers start off, so allowing notifications on a computer no longer makes it ping until you turn its switch on. The device you're on is marked "This device".

### Changed

- **Computers that already had notifications are switched off by this update** (phones and tablets stay on). Turn a computer back on with its switch in Account → Notifications.

### Fixed

- **Push notifications never arrived** — messages, calls, reminders and the test push all failed on every device ("couldn't be reached"). The server couldn't read its own signing key, so nothing was ever sent to a phone. Devices that are already set up start getting notifications as soon as the server is updated; nobody has to turn them on again.
- **Unsubscribe could remove the wrong device** — "Unsubscribe" on one device guessed which entry in the device list was its own, and could take another device off instead. It now removes exactly the device you pressed it on.
- **Turning notifications on from Rooms said nothing when it failed** — it now says so.

## [0.37.0] - 2026-11-11

### Added

- **Calendar labels** — colour-code events with your own labels (Personal is green and Work is blue to start; rename, recolour, delete or add up to 30). Pick one when making or editing an event, change it from the event, and tick a label in the side panel to show or hide its events. Labels are yours alone: on a shared event or an invitation each person colours it their own way and nobody sees anyone else's. Chat can set one of your labels when it adds or changes an event.
<!-- Admin privacy, AP5 -->
- Account → Recent activity: your sign-ins, password and two-step changes, and every change an administrator made to your account, marked "By your administrator".
- When an administrator resets your password, changes your email or role, or turns off your two-step verification, you're told: an email (an email change also goes to the old address), a notification, and a banner the next time you open Promptly on any device. Linking single sign-on to your account for the first time emails you too.
- Admin → Users → Reset password can email the person a reset link instead of setting a temporary password, so the admin never knows their password. It's the default when email is set up.
<!-- Admin privacy, AP9 -->
- One plain statement of what a server admin can and can't see, in the README. The app has the same words at `/account/privacy#privacy-statement`, but nothing in the app links to it.
<!-- Notes phase 2, N2.1 -->
- Notes search also shows "Related notes" under the exact matches: notes about what you typed that don't use the words (searching "wifi" finds the note with the router password). Chat's note search finds them too. Ctrl+K stays words only.
- Admin → Defaults: the "AI search for mail" card is now "AI search", with its own switch for Notes beside Mail's (on for an indexer on your own network, off for a cloud one until you turn it on). It shows only how many notes are indexed, never anyone's notes.
- Notes → Settings: "Find notes by meaning", so each person can keep their own notes out of AI search (a shared note follows its owner's choice). With a cloud indexer it names the service the notes would go to.
<!-- Notes phase 2, N2.2 -->
- Notes lists by aisle: ⋯ → Sort by aisle puts a shopping list in store order (Meal Plan's food list and your own store order from its Kitchen view; no AI), and Keep sorted by aisle makes everything added later, from chat, the widget, the phone or a family member, land in its aisle instead of at the bottom. Thin aisle lines show where each aisle starts; drag an item across one to move it there.
<!-- Notes phase 2, N2.3 -->
- Meal Plan → Groceries: "Send to Tasks" is now "Send to list". It goes to your Shopping note by default (by aisle; everyone on the note sees the items arrive), or another list in Notes, or Tasks as before. With no Shopping note it makes a "Groceries" list. Sending again updates amounts, ticks what you ticked in Meal Plan and never touches things people typed themselves; the message has Open and Undo. Chat can do it too.
<!-- Notes phase 2, N2.4 -->
- Notes by voice: Talking to Promptly and the phone assistant can read your notes ("what's on the shopping list?"), add to one and make one ("make a note called gate code"). The phone assistant asks first ("Add eggs to your Shopping note?") and adds only on yes; Talking to Promptly adds to a list straight away with "undo" (below) and ticks items off on a yes. Nothing is deleted by voice.
<!-- Notes phase 2, N2.5 -->
- A person's page has a Notes section: the notes you both have (shared between you, or shared with you both), in their colours, with See all, which opens Notes showing just those. Never a note only they can open.
<!-- Notes phase 2, N2.6 -->
- Notes ⋯ → Copy to a workspace… (on a computer): makes a Page with the note's words and pictures in a workspace you can add pages to, at the top or in a notebook. The dialog says who will see the copy; the note itself stays as it is, private.
<!-- Notes phase 2, N2.7 -->
- Android: the home-screen widgets refresh a few seconds after any Promptly notification arrives (a reminder, an invite, a shared note), and every 15 minutes while the phone is charging. With no widgets, nothing extra runs.
<!-- Forms phase 2, WP-F2.1 -->
- Forms: multiple-choice grids and checkbox grids (for example days down the side and times across the top). On a computer a grid is a table; on a phone each row becomes its own small group of big buttons, so nothing scrolls sideways. You can require an answer in every row, allow each column only once ("rank these"), and shuffle the rows. Up to 20 rows and 8 short columns. Responses show bars for each row, and downloads and the linked sheet get one column per row.
<!-- Forms phase 2, WP-F2.2 -->
- Forms: a Location question. Ask for an address, a suburb or town, or any place. People type it or pick one of the suggestions from this server's own map (signed-in people also see their own saved places, never their contacts). Nobody is asked for their location, and without P Maps it is simply a text box. Responses list the places, open them in P Maps, and show the picked ones together on a map; downloads and the linked sheet get the place and a column with its spot.
<!-- Forms phase 2, WP-F2.3 -->
- Forms: quizzes. Turn on "Make this a quiz" in Settings, then give each question points and an answer key: the right option (or several), the exact set of checkboxes, accepted short answers (capitals, spaces and a final full stop don't matter; numbers count as numbers), or the right column in each grid row. Paragraphs are marked by hand. Answers are marked as they arrive and marked again if you change the key. Scores can go out straight after sending or when you press Release scores, and you choose what people see: their score, which answers were right, the correct answers, points per question, and a line of feedback. Each person only ever sees their own score: on the screen after sending, and later from a saved link (or their account). Showing the correct answers turns off changing answers. The linked sheet gets a Score column, and downloads get Score and Max.
<!-- Forms phase 2, WP-F2.4 -->
- Forms: quiz results. Responses gain a Scores strip (average, middle and top score, a chart of scores, how many are still to mark, the most missed questions, and Release scores) and a Scores list, best first. Mark paragraph answers with Right, Wrong or a number of points, then "Next to mark" takes you to the next one; any automatic mark can be changed too. New Quiz and Family trivia templates. Make with AI and chat can draft a quiz with suggested answers, each shown as "AI suggested this answer — check it" until you look. Quiz cards on the Forms home and Today say how many answers are waiting to be marked; chat can read a quiz's averages and most missed questions, never anyone's own score.
<!-- Talk phase 2 (WP-T8) -->
- Talk in the car: press the microphone on the car screen (or "Ask Promptly" on the P Maps driving screen) and ask one thing. A short tone opens the microphone, it closes again while Promptly answers, and the answer plays on the car speakers with the music turned down. It never listens on its own: after it asks you something ("Send it?") the microphone opens once for 6 seconds for your answer, and Yes and No show on the car screen. Press while it is talking to stop it. The answer waits until a direction has been said or a close turn is done. The conversation remembers what you just asked for two minutes, then ends.
<!-- Talk phase 2 (WP-T9 to T14) -->
- Driving by voice: on a trip, ask "how long to go?", "will I make it by five?", "is the way clear?", "add a stop for fuel" or "stop navigating". Promptly answers from the real trip and never sees where you are. In the car answers are kept to two short sentences, emails and messages are given as a one-line gist, and nothing that needs the phone screen is offered.
- Message people on Promptly by voice: "tell Sam I'm ten minutes away" reads the whole message back and sends it as a Rooms direct message only when you say yes. In the car (and after Promptly has read an email or web page) it only sends your own words, and on a trip "tell Mum when I'll get there" puts in your real arrival time. There is no texting: for people not on Promptly it suggests Hey Google.
- "Any messages?" by voice: who has written in Rooms and how many, with the latest message where Promptly is allowed to read that room.
- Your notes and lists by voice. "Add milk to the shopping list" happens straight away ("Say undo to take it off"), and "undo" within two minutes takes it back. After Promptly has read an email or web page it asks first, starting with where the request came from ("From that email: ...").
- "Send that to my phone": Talk sends the email, place, note or event you were talking about to your phone as a notification, titled "From Talk". In the car, when an answer had to be cut short, the details go to your phone by themselves (at most three a drive). Account → Notifications has a "Sent from Talk" switch.
- Read me my day: a button on Today, or say "read me my day" or "brief me" in Talk. About 45 seconds: the weather, today's events and when to leave for the first one, tasks due, bills due, birthdays, and unread email (left out in the car). Choose what it reads in Account → Voice. The weather comes from Open-Meteo using your Home place rounded to about 10 km; admins can turn it off in Admin → Talk.
- Headsets and Bluetooth on Android: Talk uses your earbuds' microphone when they're connected, moves to the phone if they disconnect without ending the conversation, works with older Android 10 and 11 Bluetooth headsets, says so when your earbuds have no microphone, and never uses the car's Bluetooth while Android Auto is connected. A headset's or car's voice button opens Talk; Account → Voice can let it start on a locked phone (off by default; email, files, photos and your timeline still need an unlock).
- Photo widget: a "Whole photo" choice in its settings, beside the shape. The entire picture is shown inside the shape with a soft, dimmed copy of itself behind, instead of being cropped to fill it. Needs the next Android build.
- Photo widget: when it picks the next photo it prefers ones that suit the widget's shape (a wide view is left out of a tall widget while enough others fit), still giving every photo a turn. Needs the next Android build.
- P Maps: the map goes dark at sunset and light at sunrise where you are, worked out on the phone from your position and the date, and it changes mid-drive without disturbing the trip. Pick Automatic, Always light or Always dark under the map's menu (Map colours). The phone's own dark mode no longer decides it.
- P Maps: just drive. Open the driving map with no destination and, once you're moving, it follows you heading-up with an arrow, shows your speed, the road you're on and its speed limit (when the server knows them), and keeps the screen on. Pan away and a Re-centre button brings it back; "Where to?" stays at the top to start a trip. GPS stops when the screen is off or the app is in the background with no trip.
- P Maps: a sound button on the driving screen cycles Sound on, Alerts only and Muted.
- P Maps on the web: the same Map colours choice (Automatic by the sun where you are, Always light, Always dark) on the map's home panel; it changes the map only, not the rest of the app. On an Android phone the home panel also has Just drive, which opens the driving map with no destination.
- P Maps: a speeding beep, off until you turn it on. Under the map's menu (or mid-trip, by tapping the arrival time) choose At the limit, 5 km/h over or 10 km/h over. One short beep when you go over, and not again until you've dropped back under (or two minutes have passed). It works on a trip and when just driving, wherever the map knows the limit, and follows the Sound button: Muted is silent, Alerts only still beeps.
- P Maps: share this trip. The share button on the arrival bar lets you pick people on your Promptly; they get a notification and can watch where you are and when you'll arrive under People on their Maps page. It stops by itself when you arrive or end the trip, or when you press Stop sharing. No public links, and nobody else (admins included) can see it. Notifications has a P Maps switch for these.
- P Maps: tap the arrival time during a trip to change Map colours or the speeding beep without ending the trip.
- P Maps on Android Auto: with no trip set, the map now keeps you in the middle, heading up, while you drive (it used to centre once and stay put). Move the map yourself and it's left alone for 20 seconds.

### Changed

- Buttons are now the same deeper terracotta everywhere (the colour of Porch's "New post"), and easier to read: white words on the old light orange were hard to make out. Switches, ticked boxes, count badges and selected tabs follow. Tints, outlines, links and the logo keep the lighter orange.
- Memory: health, money and other sensitive details are now saved like any other fact instead of waiting as suggestions for you to approve. If you'd rather be asked first, tick "Ask me before saving health, money and other sensitive details" in Account, Memory. Passwords, card numbers and the like are still never saved.
<!-- Admin privacy, AP6 -->
- Admin → Audit no longer shows other people's workspace, note or item titles, file names, device names or credential names: rows keep ids, kinds and counts. Older rows were cleaned up the same way.
- Admin → Audit no longer lists every AI tool call: only calls that change something, reach someone, act on your device or fetch a web page (adding an event, sending mail, saving to memory, making a file, setting an alarm or timer, opening an app or directions, fetching a page, connector tools, anything you approved). A row names the tool and how it ended, never the address, destination, label or app. Your own chat still shows every call.
- A sign-in for an account that doesn't exist is logged as the first two characters and the length of what was typed, in case it was a password.
<!-- Admin privacy, AP7 -->
- Admin → Storage lists damaged or missing files by kind, size and owner, without their names. Each owner gets a notification naming their own files, and the admins' alert gives a count only.
- Admin → Connectors only lists and attaches to workspaces you're in. For someone else's workspace, give its owner the connector and they turn it on in the workspace's settings. A workspace's owner and admins can now turn off a connector an admin turned on there.
- Admin → Forms lists reported forms and a count of link forms, not every link form's title and owner.
<!-- Feedback to your admin (replaces AP8) -->
- Send feedback (account menu) now goes to your server's admins and stays on the server: each admin gets a notification and, if email is set up, an email they can reply to. Admins read the messages under Admin → Feedback, where they can mark them read or delete them. Nothing is sent to an outside address any more, and the `FEEDBACK_EMAIL` setting is gone.
<!-- Admin privacy, AP10 -->
- A new admin screen can't ship without a privacy check: the tests list every admin route with what it shows, and fail on one nobody has looked at. They also check that file ids an admin could see open nothing.
<!-- Talk phase 2 (WP-T14) -->
- The Android assistant is always a Talk conversation now. The "Hands-free conversations" switch in Phone assistant settings becomes "Tap to talk", and the one-question-at-a-time mode is only used when your server doesn't have Talk.
- P Maps on Android: the P Maps icon now always opens the map showing where you are, following you as you drive. Saved places, Timeline and People are one tap away under the search bar (they open on top, and Back returns to the map). A phone that hasn't been signed in to the map yet opens the Maps page once; pressing Just drive there signs it in.
- P Maps: the route line and your arrow are now in Promptly's terracotta, with day and night shades, and traffic colours on the route have a dark edge so they stand apart from it. A leftover shadow from a hidden button on the driving screen is gone.
- P Maps: the driving screen has a new look. A bigger next-turn banner with the turn after it, a bottom bar with the arrival time, minutes and distance left and a large End button, a speed badge that turns red over the limit, a road-name pill, larger round buttons (assistant, add a stop, sound, whole route / Re-centre), and matching day and night colours.
- Promptly for Android 1.8.0 brings this release's phone parts: Talk in the car and driving by voice, the new P Maps driving screen, trip sharing, and widgets that refresh sooner. Phones on the server's own download are offered the update.
- Passwords: the browser extension is now version 0.2.1, with the faster bookmark sync below. The downloads on Install apps are this version.

### Fixed

- The first request after start-up no longer waits about four seconds on installs without the Office converter: the check that refuses requests from the converter container now looks its address up in the background, never during a request (it still refuses anything it can't yet vouch for).
- Calls: the calls service's config uses LiveKit's current name for the metrics port setting, so its log no longer warns that `prometheus_port` is deprecated.
- Calls: the green "Voice connected" words in the voice panel (and the amber "Connecting…" ones) are a little darker in the light theme, so they're easier to read on the panel's grey.
- Mail: a reply you send now shows in its conversation straight away ("Sending…", then sent), instead of only after Sent was next checked, and a reply that couldn't go says so there with Try again. Replies sent from another mail app show within seconds, and an answer that arrives before your reply (such as an out-of-office) no longer ends up in a conversation of its own. Replies and forwards always go from the mailbox the email is in.
- Passwords: a bookmark added, changed or deleted in one browser now shows in your other browsers in a second or two instead of up to a minute or more. The extension sends a change about a second after it's made, the server tells your other unlocked browsers to fetch it over a new live connection (`/api/passwords/live`, which carries only "this vault changed", never your data), and the minute's background sync no longer keeps getting pushed back. Passwords and other vault changes made elsewhere arrive just as fast. Needs the new server and a new extension version.
- Photo widget: photos are cropped round the people and pets in them, not round the middle, so a subject at the side of a photo is no longer cut off. The server sends where they are (from faces and animals Photos has already found; nothing new is scanned) and the phone keeps it with the saved photo. Photos with no one found are cropped as before. Needs the next Android build.
- Photo widget: the size sent for an edited photo is now the edited picture's, not the original's.
- P Maps: your music no longer stays quiet for the whole trip. It was turned down for every direction even with the voice muted, and never turned back up when a direction was cut off; now it dips only while something is actually being said and comes straight back, including when you mute, end the trip or the phone's voice fails. Camera and hazard warnings dip the music too (they used to talk over it).

### Removed

- Thumbs up / thumbs down on AI replies, the note box that came with a thumbs-down, and Admin → Analytics → Response quality. To tell your admin something, use Send feedback.

## [0.36.2] - 2026-11-11

### Added

- Porch: the "New post" button has a photo button on its right that opens straight onto picking photos and videos; "New post" itself opens on the words. On a phone the + menu has "Photo post" too.

### Fixed

- Calls on Unraid: new optional `LIVEKIT_INTERFACES` in `.env` (e.g. `br0`) limits the calls service to your LAN interface. With "host access to custom networks" on, Unraid adds a second interface with the same address, and the calls service kept restarting with "address already in use".

### Changed

- Solid terracotta buttons (New chat, New post, Save…) are the real brand terracotta again, not the deeper shade v0.36.0 gave them. White on it is below the WCAG AA contrast ratio for small text (3.1:1); the owner chose the brand colour, and the e2e accessibility checks skip those buttons again.

## [0.36.1] - 2026-11-11

### Added

- `TUNNEL_ON_HOST=1` in `.env`: one Cloudflare Tunnel shared with other services, running on the server with host networking, works with Promptly again. nginx trusts the visitor address it sends, so each visitor keeps their own rate limit instead of everyone sharing one. Linux servers only (README, "Cloudflare Tunnel").

## [0.36.0] - 2026-11-11

### Added

<!-- New-member onboarding (onboard-fixes) -->
- Admin → Users: after you create an account, a "Send them this" card shows the address, username and password with the steps to sign in, ready to copy, share, or email to them when email is set up.
- Dialogs, sheets and menus now open and close with a short, soft movement instead of snapping in and out (off when your device asks for reduced motion).
- Icon buttons in the Item Store apps show a quick themed tooltip on hover or keyboard focus, in place of the slow browser one.
- Shared building blocks for the apps to move onto: one menu (arrow keys, type to jump, Esc), one popover, one "name it" dialog in place of the browser prompt, one app header, and loading placeholders shaped like lists, cards, tiles, messages and people.
- Admin → Users: a Storage column for everyone at once, with a small bar, the percentage, and used / limit (or "no limit"). You can also sort by most storage. It shows totals only, never what the files are.
- Photo widget for Android: put a photo from one of your albums on your home screen. Pick the album and a shape (rounded, circle, soft square, flower, heart or arch) when you add it, and it shows a different photo from that album every half hour. Tap it for another photo, or set it to open the album instead. Add as many as you like, each with its own album and shape, at any size. It keeps a few small copies on the phone so it still changes with no signal.

### Changed

- Releases: the release script now refuses to cut a version when the Android app on the Install apps page is older than the app's source, so the download is always the latest app.
<!-- New-member onboarding (onboard-fixes) -->
- First sign-in for someone new now opens on Today with a short welcome: what Promptly is, how to put it on this phone, and a button to message the person who set it up (and Porch). It replaces the "Pick your apps" question.
- Install apps starts with one recommended step for the device you're on (iPhone, Android or computer); the separate per-app installs, Android Auto and the passwords extension are under "More".
- Today shows a small "Install Promptly on this device" link when you're using Promptly in a browser, and iPhone users get an "Add to Home Screen" link in the sidebar.
- On an iPhone in Safari, Rooms, Porch and Account → Notifications now explain how to get message alerts (add Promptly to the Home Screen) instead of hiding the option.
- Plainer words for new people: the sign-in page says "Your family's private space" and to ask the person who set up Promptly for an account; "Usage & cost" is now "AI usage"; the chat model button shows just the model's name; new chats suggest everyday things to ask; and the Apps page has a few words under each app.
- Starting a new message in Rooms now lists the people on your Promptly straight away, instead of an empty search.
- Admin → Users: the create form checks the password against the same rules as the server and shows them, and the role choices are described in plain words.
- Porch: on a computer a post's ⋯ menu drops down from the button instead of opening a sheet in the middle of the screen. Double-tap to like answers a little faster.
- Photos: in search, Faces, Places and memories, where photos can't be picked, tiles no longer show a tick that did nothing. While you're picking photos, the set-up banner and memories fade back out of the way.
- Messages at the bottom of the screen start beside the app's own side list in Porch, Rooms, Calendar and Notes, instead of sitting on top of it.
- Mail with no mailbox connected keeps the Promptly sidebar open: there's no mail list yet for it to make room for.
- Files: the uploads panel moves up out of the way while the selection bar is showing, so neither covers the other.
- More lists show an outline while they load in place of the word "Loading…": Photos pages, the family library, Archive, Trash, a task, an import, sharing dialogs, workspace members and several Settings and Admin panels.
- Apps from the Apps page (Contacts, Tasks & Reminders and the rest) keep their own colour for the icon in the header only. Buttons, tabs and selection are Promptly's terracotta, the same as everywhere else.
- An app whose name is also its title no longer says the name twice under the header; it says Saved.
- Opening an app shows the outline of a list while it loads, not a spinner.
- Photos: the People tab is called Faces.
- Notes, Calendar and Maps fold the main sidebar down to its icons, like Mail and Files do, so their own side list has room.
- Calendar: the quick add box has a pen, not the assistant's sparkle. It doesn't use the assistant.
- Files: with things selected, the list can be scrolled clear of the bar at the bottom.
<!-- UI polish, shared foundations (ui-polish) -->
- Messages such as "Saved" and "Undo" now appear at the bottom of the screen (bottom-left on a computer, bottom-centre on a phone, above the tab bar) so they no longer cover the top of the page.
- The Ask panel in Item Store apps starts closed, and each app remembers on its own whether you left it open.
- Automations now live at /automations. Old /tasks links and bookmarks still work.
- Bottom sheets close on Esc, keep keyboard focus inside while open, and can be dragged down to close.
- Empty lists and pages share one look across the Item Store apps and the rest of Promptly.
- A confirmation asked from inside a sheet now appears in front of it.
<!-- Sidebar "happening now" dock (ui-dock) -->
- A "happening now" spot in the sidebar, just above your account: small live cards for the voice channel or call you're in (who's speaking, how long, Mute and Leave), uploads ("Uploading 12 of 40"), the next event or reminder in the next couple of hours (with a tick for the reminder), a mailbox that needs attention or a message that didn't send, location sharing in Maps (with Stop), someone on their way to you, a recording being written up, and how far understanding your photos has got. Three cards show at most and the rest fold into "+N more"; tapping a card takes you back to where it's happening. On the folded sidebar they are icons that open the cards; on a phone they are in the menu, and the menu button carries a dot while something is happening.
- The sidebar shows which app you're in: Photos, Rooms, Porch, Maps, Notes, Mail, Calendar or any other app now appears as the highlighted row under Apps while it's open, even when it isn't pinned.
- In apps with their own side list (Rooms, Porch, Mail and Files) the main sidebar folds to its icons by itself, and comes back when you leave. Open it there once and it stays open in those apps on that device.
- The voice panel in the sidebar is now a card in the "happening now" spot. Deafen, camera, sharing your screen and voice settings are in the channel itself, one tap away.
- On a computer, uploads away from Files and Photos show in the sidebar instead of as a floating pill.
- The sidebar's Automations link goes to /automations.
<!-- Files UI (ui-files) -->
- Files: Recent, Starred, Trash, Shared links, Home and Devices show placeholder rows while they load, like My files does, instead of the word "Loading".
- Files: the search box says "Search Files" (it used to say "Search Drive"), and Trash says things there "still take up space" instead of talking about quota.
- Files: an empty folder shows one clean panel with "Upload" and "New" (the list of things to make opens from New), without a table heading and a lone "System" row underneath; a fresh My files tucks its built-in folders behind "Show built-in folders".
- Files: moving things to the trash no longer asks "are you sure" first. It just goes, with Undo on the message; only "Delete forever" still asks.
- Files: when a folder can't be opened you get a plain message with "Try again" instead of "Failed to load files", and a failed "Save a copy" shows a normal message instead of a browser pop-up.
- Files: starring is instant. The star fills the moment you tap it (and comes back off with a message if it couldn't be saved), and starring several things at once says how many.
- Files: "Move to…" on Recent opens the move dialog (it used to just open the folder; that is now "Show in folder"), and trashing several starred things offers Undo.
- - Files: pictures in the preview zoom with the wheel, a pinch or a double-click, drag to look around, and swipe across for the next file.
- - Files: the selection bar now floats at the bottom and slides in, so the list no longer jumps; on a phone it names its three main actions and keeps the rest under More.
- - Files: the left list is grouped into Browse, Shared and Tools, and storage is one slim line that opens to show what is using the space and the last backup.
- - Files: "Details" is in every item's menu; on a phone or tablet it opens as a sheet from the bottom.
- Photos: on a phone, a handle on the right edge of the timeline to drag through the months, with the month shown beside it.
- Photos: Undo after moving photos to the trash or archiving them, in the timeline, in an album and in the viewer.
- Photos: drop photos or videos anywhere in Photos to upload them; dropped on an open album, they go into that album.
- Photos: tick a whole day from its date heading.
- Photos viewer: a "More" button on phones with Send, Download, Download edited and Archive; the F, A and Delete keys favourite, archive and trash; every button says what it does when you hover.
- Photos viewer: the photo follows your finger as you swipe and the next one slides in; it opens growing from its tile and follows a swipe down to close.
- Photos: the selection bar floats over the grid, so the photos no longer jump when you start picking; its buttons are bigger.
- Photos: the menu keeps Photos, Albums, People and Places in the row; Favourites, Archive, Family and Clean up are under "More".
- Photos: the heart flips straight away, with a small pop, in the grid and the viewer.
- Photos: grey placeholder tiles and album cards while things load, in place of "Loading…".
- Photos: New album, Save as a smart album and closing the editor with changes ask in the app's own dialogs, not the browser's.
- Photos: photos added from an album page upload through the upload list, so they show progress and can be retried.
- Photos: the tick on a tile is easier to hit, and the empty Photos page is shorter, with a "Set up phone backup" button.
<!-- UI pass: Rooms (ui-rooms) -->
- Rooms: what you were typing in a room is kept if you reload or come back later, on that device.
- Rooms: the emoji picker has a search box and a row of the ones you used lately.
- Rooms: see who reacted to a message, from the button beside its reactions or by pressing and holding one.
- Rooms: on a phone, tap a message to see when it was sent.
- Voice: the voice card shows how long you've been in.
<!-- UI pass: Rooms (ui-rooms) -->
- Rooms: the reply, react and more buttons now sit on the message they belong to, instead of at the far edge of the screen.
- Rooms: conversations sit in a centred column on wide screens, with the message box lined up underneath.
- Rooms: deleting a message happens at once, with Undo for ten seconds, instead of asking first.
- Rooms: leaving or deleting a space or room, removing someone and clearing call history now ask in Promptly's own style instead of a browser pop-up. Deleting a space asks you to type its name.
- Rooms: Enter finishes the create and rename forms.
- Rooms: buttons, selection and your own messages use Promptly's terracotta; indigo stays as the Rooms mark.
- Rooms: spaces, rooms and messages show placeholder rows while they load, instead of a spinner.
- Rooms: new messages, the jump-to-latest button and the side panel ease in, the typing line has moving dots, and reactions are bigger and pop when added.
- Rooms: Block and Unblock moved from the top of a one-to-one conversation into its More menu.
- Rooms: a brand-new Rooms shows one "Create a space" button, and "It's just you here" is a card with an Add people button.
- Voice: the voice card says "Good connection", "Okay connection" or "Weak connection" (tap for the details), has bigger buttons on touch screens, says "Leave" instead of "Disconnect", and slides in and out.
<!-- Porch UI pass (ui-porch) -->
- Porch: tap a photo to see it full screen. Pinch or double-tap to zoom, swipe sideways for the next one, swipe down to close, and Save keeps a copy. Double-tapping a photo in the feed still likes it.
- Porch: pull the feed down on a phone to check for new posts, and the "new posts" pill now slides in.
- Porch: Undo after deleting your own post or comment. It goes at once with no "are you sure", and you have ten seconds to bring it back.
- Rooms and Porch: a deleted message or post now disappears for everyone straight away, and Undo brings it back exactly as it was (reactions, pin, files and comments included). Before, other people kept seeing it until Undo ran out, and closing the app in those ten seconds could leave it there.
- Porch on a phone: Search, Saved and Settings buttons at the top of your own profile, and a marker on the bottom bar showing which tab you're on.
<!-- Porch UI pass (ui-porch) -->
- Porch: posting takes you straight back to the feed. A small chip shows "Posting… 60%", then "Posted" with View. If it doesn't go, the chip says why, offers Try again, and the post is kept as a draft.
- Porch: a new post starts with the words, with "Add photos or videos" as the first button, so a short post is one step.
- Porch: your comment shows the moment you send it. If it can't be sent it goes back in the box.
- Porch: liking gives a small pop, and on a phone the number of comments sits beside the comment button.
- Porch: a post's "…" menu is set out as Share, Manage and Safety.
- Porch: the welcome is now the top of your feed the first time you open it, with nothing to close.
- Porch: lists show grey placeholders while they load, not the word "Loading…".
- Porch: on a computer the right-hand column only shows when there's an invite or a group to join; otherwise the feed sits in the middle.
- Porch: unread badges match the rest of Promptly, the smallest text is bigger, and the small buttons (photo arrows, comment heart and "…", reactions) are easier to hit.
<!-- Maps UI pass (ui-maps) -->
- Maps on a phone: the panel at the bottom now drags between three heights (just the handle, half the screen, nearly full) by its handle, so the map is never stuck behind it.
- Maps: Undo after removing a saved place, a recent place, your parked car or a usual route, and after you stop sharing your location. A delete that fails now says so and puts the row back.
- Maps search: your recent places show as soon as you tap the search box, the arrow keys and Enter pick a result, Esc closes the list, and "nothing found" suggests what to try.
- Maps routes: each route shows when you would arrive, the quickest one is tagged "Fastest", a Swap button reverses the trip, and each step has a turn icon.
- Maps place card: a Share button, how far the place is from you, and "Copy coordinates" in place of the raw numbers.
- Maps: "Send to my phone" on a computer or iPhone shows a code to scan (or a link to copy) that opens the trip in Promptly on your Android phone.
- Maps on a computer: zoom buttons, and a compass button that turns the map back to north when it has been rotated.
- Places: "Open in Maps" on each place that is on the map.
<!-- Maps UI pass (ui-maps) -->
- Maps: the locate button shows when the map is following you and when location is blocked; charging stations and traffic are now under one Layers button.
- Maps: placeholder rows while a route, a timeline day or your offline areas load; the Home, Place and Route panels slide between each other.
- Maps: bigger tap targets on phones, terracotta for selected buttons, and switches and pill choices in place of tick boxes and drop-downs (avoid tolls, timeline, live location, offline areas).
- Maps: when Maps is not set up, people who are not admins are told to ask their admin instead of seeing setup steps.
- Places: a proper empty state, with a way back to all places when a filter or map spot has nothing.
<!-- Notes look and feel (ui-notes) -->
- Notes: "Delete forever" now asks first, on a note in the Trash, on several selected notes and inside an open note.
- Notes on a phone: swipe a card sideways to archive it (or bring it back from the Archive), and press and hold a card for everything you can do with it: colour, select, pin, remind, share, labels, archive, delete. Press and hold used to select the note; Select is now the first choice in that list.
- Notes on a phone: with notes selected, the actions sit along the bottom with their names (Pin, Colour, Labels, Archive, Delete).
- Notes: a note opens by growing out of its card and closes back into it, cards glide to their new places when you add, pin, archive or move one, and "Take a note…" opens smoothly. Menus, sheets and the phone's side menu ease in. All of it stays still if your device asks for less motion.
- Notes: while your notes load you see the shape of the cards instead of a spinner, and the columns no longer jump on first paint.
- Notes: with only a few notes the cards sit centred under "Take a note…", and in dark mode a plain card is a touch lighter than the page with an edge you can see.
- Notes: "Edit labels" opens in place: rename a label, change its colour or delete it without leaving Notes. Labels are shared with your other apps, so the change shows everywhere.
- Notes: bigger buttons on cards and bigger colour swatches, easier to hit with a finger.
- Calendar: buttons, selection and today markers use Promptly's terracotta; blue stays on the app icon and on calendar colours.
- Calendar: times read "9 am" or "09:00" following your clock setting, never a bare "09".
- Calendar: the phone header is the month, Today and a view switch (search and earlier/later are in the view menu).
- Calendar: the phone's week view shows three days instead of seven squeezed columns.
- Calendar: stepping forward or back slides the view, and switching view fades it in.
- Calendar: the quick-add button is labelled "Quick add" instead of a sparkle icon.
- Calendar: the smallest text is now 12px.
- Mail: write more than one email at a time. Messages sit in a dock at the bottom of the screen; minimise one to read something else and it keeps everything you wrote. Esc tucks a message away (or closes it when it is empty).
- Mail: drag files onto a message, or paste them, to attach. Attachments show their size, and pictures show a small preview.
- Mail: in a conversation, Reply and Forward sit under every message, a Reply / Reply all / Forward row follows the last one, earlier messages in a long conversation fold away, and tapping a time shows the full date.
- Mail: filter search results by Unread, Has attachment, who it is from, and how recent (filters apply to the results already loaded).
- Mail: new keys: r reply, a reply all, f forward, s star, u mark unread, and ? for the list of shortcuts. j and k keep the highlighted email in view.
- Mail: a Select button on phones for picking several emails at once.
- Mail: starring, marking read or unread, and "No reply needed" now show straight away, and go back if the change does not save.
- Mail: Undo for archive, delete, move and send is now a normal toast with an Undo button (still five seconds).
- Mail: older email loads by itself as you scroll down.
- Mail: the list shows placeholder rows while your mail loads, instead of a spinner.
- Mail: every sheet (snooze, labels, mailboxes, add to calendar, settings) is now the same sheet the rest of Promptly uses, with Esc to close.
- Mail: adding a mailbox asks for just your email and password; server details are under "Advanced", and a failed sign-in suggests what to check.
- Mail: adding a link while writing uses a small box in the toolbar, not a browser pop-up.
- Mail: colours come from the shared theme, small text is at least 12px, and buttons are bigger on phones.
<!-- Contacts UI pass (ui-contacts) -->
- Contacts: a "More" menu next to the search box with Import, Export, Find duplicates and Reminders & display, so they are one tap from the list instead of under Groups.
- Contacts: select several people at once (More → Select contacts, Ctrl or Shift-click, or press and hold on a phone) to add them to a group, export them or delete them, with Undo on the delete.
- Contacts: Call, Email and Favourite buttons appear on a row when you point at it, and "Clear filters" shows when nothing matches.
- Person page: Call, Text, Email and Directions tiles for people who aren't on Promptly, and their address opens in Maps.
- Photos faces: "Turn on face recognition" with a button when it's off, instead of a line pointing at settings.
<!-- Contacts UI pass (ui-contacts) -->
- Contacts: buttons and selection are terracotta like the rest of Promptly; the blue stays for the app's own mark.
- The three screens that were all called "People" now have their own names: Contacts (the address book), Faces (in Photos) and the person page, with the same back and More buttons at the top of each.
- Photos faces: saying two people are the same now shows both faces and asks first, and offers Undo straight after for named people.
- Person page: Block and Unblock moved into the More menu at the top, and unblocking asks first.
- Contacts: the delete buttons on notes and history are faintly visible instead of hidden until you point at them.
- Contacts, Faces and the person page show the page's shape while loading instead of "Loading…".
- Tasks: swipe a task right on a phone to tick it off, or left to move it to tomorrow, next week or a day you pick. On a computer the same choices sit on a button that shows when you point at a task.
- Tasks: drag a task onto another day in Upcoming to move it there (with a mouse), with Undo.
- Tasks: steps inside a task can be renamed where they sit, dragged into order, and brought back with Undo after removing one.
- Tasks: tap a task in the Completed list to put it back on your list.
- Tasks: keyboard keys. Up and Down move between tasks, Enter or E opens one, T moves it to today, Q starts a new one.
- Tasks: ticking a task now draws the tick, strikes the title through and folds the row away before it moves to Done. Tap the circle again while it plays to call it off; Undo still works after.
- Tasks: "Move all to today" says how many tasks it moved and offers Undo.
- Tasks: deleting a list asks in the app's own dialog (not the browser's), and can be undone, putting its tasks back.
- Tasks: the list editor has a grid of icons to pick from instead of a text box, and colours have names.
- Tasks: buttons, selection and the tick use the suite's terracotta; red is kept for the app's mark and the high-priority flag.
- Tasks: new tasks ease into place, and a task being reordered follows your pointer.
- Tasks: Settings explains typing tasks with plain examples first, and shows priority as !, !! and !!!.
- Tasks: bigger tap targets on phones for the day "+", send, new list and the reorder grip.

### Fixed

<!-- Release e2e pass (release-prep) -->
- Photos: the menu's "More places" button is called that for screen readers too, so it's no longer a second "More" beside an album's or a memory's own More button.
- Porch: with photos picked for a new post, going Back from Share to Arrange to Pick now ends at Close (keeping a draft). It went round in a loop with no way out on a phone.
- Forms: typing quickly into an option you just added with Enter no longer loses letters (it could keep only the last one or two).
- Notes: with lots of notes, opening Notes no longer sends so many requests at once that the server turns some away, which could make a note say "This note isn't on this device yet" while you were online. Notes are copied to the device a little more slowly, and a turned-away request is tried again.

<!-- New-member onboarding (onboard-fixes) -->
- Choosing a password: a live checklist shows the rules (length, a number, a symbol), and errors read as plain sentences instead of "new_password: Value error, …".
- After changing your password, an old error message no longer stays on screen, and you see that it worked.
- Files: the "System" row at the bottom of a folder no longer cuts off the list's rounded corners.
- Photos: a photo or video you upload shows in the grid straight away, without a reload.
- Files: the folder list at the side drops a folder as soon as you move it to trash, and brings it back on Undo or restore.
- Photos: the viewer no longer shows a Next arrow on the last photo once it knows there are no more.
- Contacts: a new contact with nothing typed yet shows "?" on its picture, not "NN".
<!-- Maps UI pass (ui-maps) -->
- Maps: stopping live location sharing, pausing the timeline, changing how long history is kept and deleting a timeline day now say so when they fail instead of failing silently.
<!-- Notes (ui-notes) -->
- Notes: Close in the "Take a note…" box works on the first click. The formatting buttons keep their place under the text (quieter until you're typing) instead of appearing and pushing Close down.
- Notes: pressing Enter in a note's title starts a new line under the text that's already there, instead of putting what you type next in front of it.
- Calendar: click or drag on the week and day grid to draw a new event, with a small bubble beside it for the title, time and calendar ("More options" opens the full editor).
- Calendar: "+3 more" on a month day opens that day's list in place.
- Calendar: resize an event from its top edge, and stretch all-day and month events across days from either end.
- Calendar: Undo after moving a repeating event.
- Calendar: the editor asks before closing with unsaved changes.
- Calendar: placeholder blocks while Calendar and its events load.
- Calendar: on a phone, swipe left or right to change the period.
- Calendar: more keys (n and p for next and previous, e to edit and Delete to delete the open event, ? for the list).
- Calendar: Promptly's own date and time pickers in the event editor on a computer (a phone keeps its built-in ones).
- Tasks: the Completed list shows each task's time in your own time format and under the right local day.
- Porch: a new post now opens on the words, so a text post is just "write and post"; "Add photos or videos" is there when you want them. Before, the text-post option was a link underneath all your photos, where it was easy to never find.
- Passwords extension: bookmark sync no longer says "synced" when your server couldn't be reached. It says the other browsers don't have the latest yet, and keeps trying.
- Passwords bookmark sync: a bookmark deleted in one browser now stays deleted. A browser with no record of its last sync (first sync, sync turned off and on, or the extension reinstalled) used to send its own copy back as a new bookmark, so it stayed there and came back everywhere; it now removes a copy that matches one in Recently deleted and was there before the deletion. A removal the browser refuses is tried again instead of being re-uploaded, and a deleted bookmark is no longer brought back because another device reordered it at the same time. "Keep them everywhere" still brings everything back.
- Solid accent buttons with white text now meet WCAG AA in light and dark: the fill is the deeper terracotta (white on it is 4.95:1, was 3.1:1) and hover darkens (6.0:1) instead of fading. Accent text, borders, tints, switches and progress bars are unchanged, and the e2e accessibility checks no longer skip accent buttons.
- **P Maps driving (phone and Android Auto): a wrong turn now gets a new route within a few seconds.** The check for having left the route ignored every GPS fix less sure than 15 m, which is most of them in a car, so it often never asked for a new route. It now uses any usable fix, allows more room the vaguer the fix, and also notices driving the wrong way along the route.
- P Maps: after a wrong turn the new route is the best way from where you are, rather than a way back to the points of the route you first picked.
- P Maps: after a wrong turn, a route you saved as "Always go this way" is only rejoined when that costs no more than the extra minutes you allowed for it. Otherwise you get the best way from where you are.
- P Maps driving: traffic on the road ahead is checked every minute and a half (every minute while traffic is already slowing you, every three on trips over 150 km), and within seconds of a new route after a wrong turn. It was every three minutes, and a new route kept the old one's traffic until the next check.
- P Maps driving: a GPS fix arriving at the same moment as a new route can no longer leave the old turns showing on the new line.
- P Maps: a new route asked for while stopped no longer assumes the direction the phone last guessed you were facing.
- Android Auto: turn alerts use their own notification channel, so they are no longer silenced with the quiet "navigation running" one.

### Removed

- Running code is gone: the AI can no longer run Python in chat, code blocks no longer have a Run button, and the code sandbox container is no longer installed (./update.sh removes it). HTML, React and SVG previews of code blocks still work, and old chats still show their past runs. The "Code execution" setting on users is gone with it.

### Security

<!-- Security review fixes (sec-fixes) -->
- A placeholder TUS_HOOK_SECRET (copied from .env.example) now stops Promptly starting on a public address, like a placeholder SECRET_KEY does. ./update.sh fills it in before it restarts anything.
- After a SECRET_KEY change, mail account passwords, saved secrets, the breach-check key and the traffic key are also moved onto the new key at start-up (with SECRET_KEY_PREVIOUS set), not only MFA, provider and connector secrets.
- Password-reset emails, single sign-on and feedback emails no longer take this server's address from the request. A forged Host header could make a real reset email link to someone else's site. Links now always use the public address set in Admin, or the one you're using when it's one of those.
- Workspace search results in the Ctrl+K palette show their highlighted snippet as text, so words in a shared note can't turn into page markup.
- Updated python-jose to 3.4.0 and cryptography to 44.0.1 for their security fixes.
- After a chat has read something from outside (a web page, an email, a shared file), Promptly asks before it opens a website you didn't give it or its search didn't find ("Promptly wants to open example.com"). A page could otherwise tell the AI to send your information somewhere in a web address. Sub-agents and automations refuse instead of asking.
- The Office converter can no longer call Promptly's own server directly over the internal network it shares with it, and big-upload hooks need their secret (no more "it came from inside, so it's fine").
- Fetching a web page (the AI's page reader, remote images in Mail, automations, link previews) connects to the exact address that was checked, so a site can't switch its DNS to an address inside your network between the check and the request.
- nginx ignores the visitor address in CF-Connecting-IP when it arrives through Docker's gateway, so a device on your network can't pretend to be someone else to the rate limits. cloudflared should run as a container on Promptly's network (README, "Cloudflare Tunnel").
- New optional NGINX_BIND in .env picks which address ports 8087/8488 open on (usually the server's LAN address). By default they now open on IPv4 only. The README has a new "Exposure" section: what should be reachable, and how to check from outside on IPv4 and IPv6.
- The server, its workers, the upload service and the Office converter run with almost all Linux privileges removed and can't gain new ones.
- Signing out now ends that session's access straight away, instead of up to 15 minutes later.
- Once a public address is set, pages on this machine's localhost are no longer allowed to make signed-in requests to Promptly (unless DEBUG is on).
- Calls on Linux: LiveKit's ports 7880 and 6789 are documented as firewall-only (they can't be limited to localhost because nginx and the backend reach them over Docker's bridge).
<!-- UI polish, shared foundations (ui-polish) -->

## [0.35.0] - 2026-11-09

### Added
<!-- Porch phases 2–3 (porch-p2) -->
- Porch stories: photo, video and text stories that disappear after a day, posted to your groups the way posts are and seen only by the people in those groups. Only you see who has viewed yours. Videos can be up to a minute. A story can carry words, an @mention and a place; the person mentioned gets a notification, and nothing else about a story sends one. Stories are never searched, they are in Export my library, and a story can be reported to its group's admins like a post.
- Porch stories on screen: a row of stories under the group chips (new ones ringed in terracotta, with the group's emoji when they went to one group), a full-screen viewer (tap for the next or last one, hold to pause, swipe down or Esc to close), "Seen by" on your own, and a story maker with the phone's camera, your Photos library or words on a colour, plus stickers you drag, pinch and style. ＋ now offers Post or Story, and long-pressing P Porch on Android offers New story and New post. A video over a minute offers to become a post instead.
- Replying to a Porch story: send a message or one of six quick reactions from under someone's story, and it goes to your one-to-one conversation with them in Rooms, with the story attached while it's up ("This story has ended" after).
- Porch highlights and your story archive: every story you post is kept privately for you (Profile → Story archive), and you can keep some on your profile as named highlights with a cover. Each story in a highlight still shows only to the people in the groups it went to, so Mum sees the family ones and your mates theirs. Profiles also show a ring round the picture while someone has a story up.
- Pinned posts in Porch groups: a group's admins can pin up to three posts to the top of the group's page (never the feed), from a post's "…" menu.
- Porch group events: plan an event in a group (the group's Event button, or Event when posting to one group) and it goes in Calendar with everyone in the group invited (not for Everyone, unless you choose), on a post with a card showing who's going and Going · Maybe · Can't go. Anyone in the group can answer from the card, someone who joins later too, and it lands in their calendar. A group's Events tab lists what's coming up. Make this an event on your own post now puts the card on the post, and can invite everyone who sees it. Deleting the event leaves "Cancelled" on the post; deleting the post can cancel the event too.
- People pages show what you share with someone in other apps, starting with Porch: "On Porch" has their latest posts you can see, the groups you're both in, and See all on Porch. Nothing shows from a group you're not in.

### Changed
- Install apps: the Passwords browser extension for Chrome, Edge and Brave now comes from the Chrome Web Store with one "Add to Chrome" button, and keeps itself up to date. Installing it by hand from a zip is still there as a fallback.

## [0.34.0] - 2026-11-09

### Added
<!-- Calls (DM calls), WP-D1 -->
- Calls in DMs, the server side (the call screen comes next): voice and video calls in 1:1 and group conversations. A call rings everyone else on every device for 45 seconds, even during quiet hours; answer on one device and the others stop ringing. Decline from the notification, or let it ring out: the conversation then shows "Missed call" and you get a "Missed call" notification. A finished call leaves "Call · 12 min" in the conversation. Anyone in a group conversation can join its call while it is on, and a group call can ring someone again. You are only ever in one call or voice channel at a time. Blocking someone refuses calls both ways and ends a call with them.
- Account → Notifications gains a Calls switch (on by default) for ringing and missed calls.
<!-- Calls (DM calls), WP-D2 -->
- Calls in DMs, the call screen: phone and camera buttons in every 1:1 and group conversation. A call rings in every open Promptly tab with a ringtone and a big Answer and Decline (Voice only for a video call; "End and answer" when you're already on a call or in a voice channel), and as a notification with Answer and Decline when Promptly isn't in front. In the call: mute, camera on and off, switch camera on a phone, share your screen, speaker, microphone and camera choice, a timer, a green ring on whoever is talking, a grid for group calls, and Ring again. Minimise to a small window you can drag around while you use Promptly, or pop the video out into picture-in-picture.
- Rooms: a green "Call in progress · 2 people · Join" bar in a conversation with a call on, and "Switch here" when you're in it on another device. Call lines in the conversation in your own words ("Missed call from Sam · Call back", "No answer · Call again", "Video call · 12 min"). On a phone, the conversation's header keeps the call buttons and moves Search, Events, Pinned and Block into More.
<!-- Calls (DM calls), WP-D3 -->
- Calls in DMs on Android phones with the Promptly app: a call rings like a phone call, full screen over the lock screen with your phone's own ringtone (silent, vibrate and Do Not Disturb respected), with Answer and Decline, or End and answer when you're already on a call. Answering keeps the call going with the screen off or in other apps, with a call notification for Mute, Speaker and Hang up. Android treats it as a real call: Bluetooth headsets and the car can answer and hang up, the car shows the call screen, and spoken directions duck under it. Answer on your laptop and the phone stops ringing. If Android 14 or later won't let calls ring full screen, they show as a notification and Promptly asks once to allow it.
- Rooms on a phone with the app: a video call answered on the phone opens its conversation with everyone's cameras while the app keeps the sound; Mute and Speaker there control the app's call, and Turn camera on moves the call to the page.
<!-- Calls (DM calls), WP-D4 -->
- Rooms: a Calls tab (Spaces · Messages · Calls on a phone, a phone button under Messages on a computer) with your call history: who, which way, how long, missed calls in red and the ones you haven't seen in bold, a call-back button on every row, All or Missed, and a red badge with the number of missed calls until you look. Each call opens to its details: every call with the same people, Call, Video call and Message, and Remove from call history. Removing a call, or clearing your whole history, only changes your own list.
- New call: pick someone from the Calls tab, or call anyone straight from their person page or their contact card (Call and Video call, when they're on Promptly and can take calls).
- Ctrl+K: "Call Mum" or "Video call Sam" calls someone by the name you know them by (a contact's name or nickname, what they are to you in Photos, or their username). People you've blocked, or who blocked you, aren't offered.
<!-- Calls (DM calls), WP-D5 -->
- Calls on Android phones with the Promptly app: Call and Video call on the phone now hand the call to the app (the first time, it asks), so the call you start keeps going with the screen locked, in other apps or with the page closed, just like a call you answer. The ringback plays in the app, Bluetooth headsets and the car see it as a call, and if Android puts it on hold for a phone call the other person is told. Needs the new app version; without the app the page holds the call as before.
- Video calls on Android phones with the app: your phone's own camera in the call (on and off, switch front and back), everyone's video on the app's call screen, working over the lock screen, and picture-in-picture when you leave the call screen. Locking the phone pauses your camera and it comes back when you unlock. The conversation's page can turn the app's camera on and off and switch it too.
- Call tones: the through tone when they answer, a tone when the connection drops and when it's back, a soft tone while the other person has you on hold, and one when the call ends. While the connection drops the call says "Reconnecting…", or "You're offline" when there's no network, and carries on by itself (also when a phone moves from Wi-Fi to mobile data).
- Calls on a weak connection, or with Data saver on: video is taken and sent smaller, and the call says so. On Android, mobile data takes the middle quality and Android's Data Saver the lowest.
- Account → Notifications → Calls: "Don't ring me during quiet hours". Calls still ring through quiet hours unless you turn this on; then a call in your quiet hours rings out to a missed call, and you're told about it when quiet hours end.
- Passwords: a Duplicates page in the vault's sidebar, with a count, finds logins saved twice (same site and username) and ones that are probably the same (same site and password, another username or none), all on your device. Pick which to keep and Merge (the others go to Trash for 30 days, with Undo), mark a group Not a duplicate (remembered in your encrypted vault), or Merge all sure duplicates at once.
- Talking to Promptly (groundwork): a speed bench for the speech pipeline, `python -m app.talk.bench` (Whisper base/small per pass and as a live lane, Smart Turn, Kokoro to first audio, the voice model's first word), and an echo test page, `backend/app/talk/echo_test.html`, that shows whether a browser cancels its own playback. Nothing changes for users yet.
- Talking to Promptly (groundwork): the speech services can now listen and speak live. Whisper hears a conversation as it happens, shows words as you say them, and knows when you've finished talking (about a fifth of a second after your last word) without cutting you off when you pause mid-thought; it uses the small `base` model for this, so dictation and meetings keep theirs. The voice service starts speaking about 0.3 s into a reply instead of after the whole sentence, and stops the moment it's interrupted. Not used by the app until Talk is switched on in a later update.
- Talking to Promptly (groundwork): the conversation engine behind Talk. The app can now hold a spoken conversation over one connection: it hears you as you speak, starts answering as soon as you've finished (about a second after your last word with a fast model, under two seconds with a typical hosted one, measured on CPU), stops the moment you talk over it and keeps only the part you heard in the chat, ignores its own voice coming back through your speakers and "mm"s and "yeah"s, and treats a pause mid-sentence as one turn, not two. Web conversations are saved like any chat (or as a temporary chat if you choose); phone conversations aren't kept. Only timings are recorded, never words or audio. No screen uses it yet; the web and Android Talk screens come next.
- Talking to Promptly (groundwork): doing things by voice. In a spoken conversation Promptly can look things up in your apps (your day, calendar, email, files, photos, maps, the web) and make changes, but a change always waits for your yes: it reads back exactly what it will do ("Add Dentist to your calendar for Friday 20 November at 9 AM?") and you answer out loud or tap Yes, in the conversation or on the card in the chat. Say "no, I meant Friday" and it asks again with the change. Your own commands answer straight away without the AI, and on the phone it can set a timer or an alarm, start a call or a text for you to send, open an app or start directions. Nothing is deleted by voice.
- Talk to Promptly on the web: tap the Talk orb next to the message box (or press Ctrl+Shift+Space, use Talk on Today, or "Talk to Promptly" in Ctrl+K) and just talk. It answers out loud, shows your words and its words as captions as they're said, stops the moment you talk over it (or press Stop), and asks before changing anything, with Yes and No buttons as well as your spoken answer. On a computer it sits beside the chat so cards and maps land where you can see them; on a phone it fills the screen. Pick a voice and speed on the spot, mute, type instead, or use tap to talk (hold Space) in noisy places. A dropped connection or a page reload picks the conversation back up, and a weak connection switches to the simpler tap-to-talk voice mode until it recovers.
- Account → Voice: Talk settings for speaking speed, how you take turns, whether talking over it interrupts, captions, and whether voice conversations started outside a chat are kept or temporary.
- Chats mark spoken messages with "Spoken", and replies you talked over with "Spoken · interrupted".
- Talk to Promptly on Android: the assistant sheet is now a conversation. Just talk, it answers out loud with captions, talk over it to interrupt, and say "that's all" to finish. Changes and alarms wait for your yes (say it or tap it); timers, calls, texts, apps and directions work as before. Open it with your phone's assistant gesture, the new "Talk to Promptly" Quick Settings tile, or long-press the Promptly icon → Talk. Once started it keeps going if your screen locks, with Mute and End on the lock screen; a headset button stops it talking or mutes it, and it waits quietly while a call or another app has the audio. Phone conversations aren't saved. If your server doesn't have Talk yet (or it's off), the sheet asks one question at a time as before.
- Phone assistant settings: turn hands-free conversations off, and choose whether answers play as call audio (best for talking over it on the speaker) or as assistant audio (can be louder).
- Admin → Talk: turn Talk on or off, limit it to some user groups, set how many people can talk at once, see the speech models in use, and see how fast answers have been (usual and slow-end times for knowing you'd finished, the transcript, the model, the first sound, and going quiet when talked over, per device). Only timings are kept for this, for 30 days, never words or audio.
- The Talk screen shows a small cloud when answers come from a hosted model; hover or tap it to see which ("Answers come from OpenRouter").
- README: "Talking to Promptly" setup notes, with the speech settings `WHISPER_LIVE_MODEL`, `WHISPER_LIVE_SLOTS`, `TTS_THREADS` and `TTS_STREAM_SLOTS` (now also settable in `.env`).
- Notes (groundwork for the new Notes app): notes and checklists you can pin, colour, label with your #tags, archive, share with chosen people on this server (who can edit, or leave) and restore from earlier versions. Ticking and adding list items never clash between people, and everyone on a note sees changes live. Nothing about a note is ever shown to someone it isn't shared with.
- Notes: a "Notes" switch in Notifications, for when someone shares a note with you.
- Notes: deleted notes go to the Trash for 30 days, with Restore and Delete forever, and show in the one Trash under "Notes".
- Notes: the Notes app at /notes (a tile in Apps, and it installs as its own app). "Take a note…" saves as you type with no Save button; lists tick, indent and reorder; notes can be pinned, coloured, labelled with your #tags, archived, deleted to the Trash, dragged into your own order, searched with filter chips, and picked several at a time. Grid or list view. On a phone it's Keep's layout: a two-column grid, + and New list at the bottom, and the note as a full page.
- Notes: works with no connection. Notes are kept on the device, changes wait there (even if the page is closed) and save when you're back; if someone else edited the same note meanwhile, both versions are kept.
- Notes: share text or a link from another app into the installed Notes app to make a note.
- Notes: pictures in notes, from this device (or the phone's camera) or from your Photos. They sit at the top of the note and on its card, and open full size; added pictures are kept in My files › Notes, and a photo from your library isn't copied.
- Notes: voice notes. Record one in the browser (pause, stop, or discard; up to 3 hours), or add an audio file. It plays in the note with a waveform, a scrubber and 1×/1.5×/2×, and uploads in the background, carrying on where it left off if the connection drops, or later if you're offline.
- Notes: recordings are turned into words by the server's own Whisper. The words sit under the recording (Show all, Copy, Add to note), never replace what you wrote, and search finds them in Notes and in Files. With cloud speech-to-text it's off until an admin turns it on (Admin → Defaults → Voice notes in Notes).
- Notes: share pictures and recordings from another app into the installed Notes app, and a "Voice note" shortcut on its icon.
- Notes: the people a note is shared with see and play its pictures and recordings, and nobody else can, even with a link.
- Notes: Share a note with people on this Promptly (the people picker, with names from your Contacts and Photos). It turns up in their Notes straight away and they get a notification (held during quiet hours); they can edit it, see who else has it, and Leave. The owner can take anyone off. Someone you've blocked, or who has blocked you, can't be added, and the message never tells anyone they were blocked.
- Notes: everyone on a shared note sees the others' ticks and edits within a second or two. If two people type in the same note at once, each sees the other's words appear; a paragraph both changed keeps both versions, with a line saying so. A shared note someone else changed shows "Sam made changes" on its card until you open it.
- Notes: Remind me (Later today, Tomorrow, Next week, or a day and time, repeating daily, weekly, monthly or yearly). A reminder is a task in your Tasks, linked to the note, with Done and Snooze on its notification, which opens the note. Ticking it off anywhere (the notification, Tasks, Today) clears the note's reminder straight away. Reminders are your own, even on a shared note.
- Notes: a Reminders view (Overdue, Today, Upcoming) and a Reminders search filter.
- Notes: if someone takes you off a note while you have it open, it says so and offers Keep a copy.
- Notes: a Notes card on Today with your pinned notes (a list says how many items are left) and voice notes still being turned into words.
- Notes: Ctrl+K finds your notes by their title, words, list items and what was said in their recordings, including notes shared with you.
- Notes: type [[ (or @ after a space) in a note to link anything you can open: another note, a task, an event, a file, a person. Clicking the link opens it, and the other note shows where it was mentioned. Notes can be linked the same way from documents, chats, journal entries and room messages.
- Notes in chat: "add oat milk and eggs to my shopping list" puts them on your note called Shopping or Groceries (your own or one shared with you), or on the Shopping list in Tasks when you don't have one, and the reply says which. Chat can also find, read and make notes and tick items off. It won't change your notes in a reply that read a web page, a file or someone else's words.
- Notes: AI in a note's ⋯ menu. Tidy up, Make a list and Suggest a title show what they'd do first, nothing changes until you choose Use this, and Undo puts the note back. Only offered when an AI model is available to you.
- Notes: Make an event opens a new Calendar event filled in from the note, with the day, time and place read by AI when a model is available.
- Notes: Turn into tasks adds a list's unticked items, or the to-dos AI finds in a text note, to the Tasks list you pick, each linked to the note, with Undo.
- Notes: Send to… posts a note card in a room or to a person. Only people the note is shared with can open it; everyone else sees "This note isn't shared with you".
- Notes: Make a copy (pictures and recordings come too) and Open as document (the note's words become a Document in your Files, and the note keeps a card that opens it), each with Undo.
- Calendar: a link to `/calendar?new=1` with a title, notes, place, day and times opens a new event filled in.
- Notes: bring your Google Keep notes across (Import from Google Keep in Notes, or Files → Import & export → Google Keep). Colours, pins, archived notes, labels, ticked lists, pictures and recordings come with them, with the dates you wrote them. Links Keep found stay in the note, notes in Keep's trash are left out, and importing the same Takeout again skips what's already in. Keep's older voice recordings are converted so browsers can play them. The Google Takeout import brings Keep notes too, along with Photos and Drive.
- Export my library includes your notes: a Markdown file for each (colour, pin, labels, dates, reminder and who it's shared with at the top; lists as checkboxes; pictures and recordings linked) and a notes.json with all of them. Importing the export into another Promptly ("A folder of photos") brings the notes back with their colours, pins, labels, lists, formatting, pictures, recordings and transcripts, and importing it twice adds nothing new.
- Notes: Ctrl+K has New note, New list ("new list milk, eggs" makes the list with its items) and Record a voice note, each opening Notes.
- Promptly for Android: home-screen widgets. **Agenda** shows today and the week ahead from your calendars (tap an event to open it in P Calendar, + to add one) and **Tasks** shows today's and overdue tasks: tick them off right on the home screen (tap again within a moment to undo), add one with Quick task, tap a task to open it in P Tasks. Both work with no signal: they show the last saved copy, ticks and new tasks wait on the phone and sync when you're back, and they move on by themselves at midnight. Each has settings (which calendars, titles only; which list, tasks with no date). They refresh every 30 minutes and a couple of minutes after you open a Promptly app, and look like Promptly in light and dark.
- Account → Devices: phones now show what they can do (maps, phone assistant, home-screen widgets), with a tick to turn a phone's widgets off. Phones already linked can use the widgets without linking again; a removed phone's widgets wipe what they showed.
- Promptly for Android: a **Notes** widget (your pinned and latest notes as cards in their colours, with list items you can tick right there, and Take a note, New list and a mic at the top) and a **One note** widget (a note or list you pick, its items to tick, ticked ones below, + to add more). Both work with no signal and can show titles only.
- Promptly for Android: Quick note (a title and text, or a list) and Voice note from the Notes widget or a long-press on P Notes. A voice note records even with no signal and with the screen locked (a notification shows while it records, with Pause and Stop & save); it uploads when you're back online, carrying on where it left off, and the server turns it into words.
- Promptly for Android: Share to Notes. Share a link, text, pictures or recordings from Chrome, Photos or any app as a new note, or add them to one of your notes. A link gets its page's title.
- Promptly for Android: a P Notes icon (turn it on in Choose apps), with New note, New list and Voice note on a long-press.
- Promptly for Android: the widget picker shows a preview of each widget (Android 15 and newer).
- Porch (being built): the groundwork for sharing photos and news with the people on your server through groups. Groups can be public (anyone can join with one tap) or private (invite only, invisible from outside), with an owner, admins and invites to accept; everyone is in the built-in Everyone group. Posts go to all your groups, one, or a few, and only people in those groups can see them or their photos, which stay in your own Photos library. The Porch app itself comes next.
- Porch (being built): the app, at /porch and as its own installable app (an Apps tile for everyone it's turned on for). The feed shows the groups you tick, saved on your account, with a Photos only filter, "You're all caught up" where you last left off, and a "new posts" button when something arrives while you're looking. Each post shows which of your groups it's in, swipes through its photos and videos, and can be edited, deleted, saved at full size or have its link copied. Groups: invites to accept or decline, Find groups with one-tap Join, making a private or public group, a group page with its posts, photos, people and invites, and admin tools (make admin, hand on, remove, edit, delete). Profiles show someone's photos, posts and life events that you can see, the groups you share, and what they are to you from your own People. A welcome on first open, and plain empty states on a new server. Writing posts comes next.
- Porch (being built): writing a post. Pick up to 20 of your own photos and videos from your Photos library (recent, an album, or a search), or take or upload new ones, which land in Photos like any other. Drag them into order, crop or give one a look (Vivid, Mono, Fade, Bright, Moody, Soft) for that post only, without changing the photo in your library, and describe each one for screen readers (filled in from Photos' own description when it has one). Then choose who sees it (all your groups, one or a few, starting from what you used last), write a caption with @mentions of only the people who'll see it, add a place from Maps (Photos offers where the photos were taken first) or a life event, and post. Text posts show a link's preview. Unfinished posts are kept as a draft on that device. Your own posts can now have their photos and place changed too, not just their words. "Share to Porch" on a Photos memory opens a post with its photos, and the installed Porch app takes photos and links shared from other apps on the phone.
- Porch (being built): talking about posts. Comment on a post, or reply to a comment (one level), edit or delete your own, and delete any comment on your own post. React with one of six emoji (double-tap a photo for a heart, hold the heart for the others); only the person who posted sees who reacted, everyone else just sees the emoji. @mention people in posts and comments (only people who can see the post are offered or told). Polls of 2 to 6 options that close after a day, three days, a week or never, with one vote each that you can change; once you've voted you see how everyone voted. Tag people on a photo while arranging it; a tag shows only after they say yes, and "Suggest tags from my faces" offers people your Photos already knows, when you both turn it on. Save posts to a private Saved list. A new Activity tab (with its badge) gathers comments, replies, mentions, reactions, tag requests and group invites. Anyone you've blocked, or who blocked you, is left out of all of it.
- Porch (being built): Porch connects to the rest of Promptly. Search posts you can see from Porch's own search or Ctrl+K, by their words and place, or photos by what's in them ("beach Sam"). From a post's menu: Share to a Room (people in the room who can't see the post get "This post isn't shared with you"), Reply privately (opens your Rooms conversation with the poster, with the post attached; not possible across a block), and Make this an event (the calendar's editor filled in with the post's words and place, inviting only people who can see the post; the event links back to it for them). Today has a Porch card with new posts from your ticked groups and today's birthdays of people in your groups, with "Post for Sam". Export my library adds porch.json (your posts and which photos, their comments, your comments elsewhere and your groups). Moving a photo to the trash in Photos warns first when it's in Porch posts ("This photo is in 2 Porch posts").
- Porch: notifications. Get one for new posts from a group (the bell on the group, "All new posts") or from a person ("Notify me" on their profile), comments on your posts, replies, mentions, tags (with Show it / Not me on the notification), group invites (with Join / Not now) and birthdays of people in your groups. Each is On, Daily summary or Off in Porch → Settings → Notifications; reactions start in the daily summary. Quiet hours hold them like the rest of Promptly, nothing comes from someone you've blocked, and Porch has its own switch in Account → Notifications.
- Porch: report a post or comment from its menu. Admin → Porch has the reports queue (remove it, telling the poster why in their Activity, or keep it), Porch on or off, who can use it (everyone or chosen user groups), video limits, and the Everyone group's name. Server admins can also take a post out of Everyone, with a reason.
- Promptly for Android: P Porch, a home-screen launcher (turn it on in Choose apps) that's also in Android's share sheet, so photos and videos shared from another app open in Porch's composer.
<!-- Nav badges -->
- Sidebar count badges: a small terracotta number on the Tasks, Mail, Rooms and Porch rows of the sidebar (and the phone menu, and the sidebar beside the Passwords vault), on the icon when the sidebar is collapsed. Tasks counts what's due today or overdue (in your time zone), Mail your unread Inbox conversations, Rooms your unread messages and mentions plus missed calls you haven't looked at, and Porch new posts in your feed plus new Activity (comments, replies, mentions, reactions, invites and tag requests). It goes away when there's nothing new, shows 99+ past 99, and updates as you read, tick things off or open the app.
<!-- Calendar: location suggestions (cal-location) -->
- Calendar: the Location box fills in as you type, from your saved P Maps places (Home, Work, favourites), contacts with an address, and P Maps search (addresses and the businesses OpenStreetMap knows), nearest to you first; anything you type still works as it is. The same box is in Mail's Add to calendar, and an event's place opens in P Maps only when Maps is set up.

### Changed
<!-- Calls (DM calls), WP-D5 -->
- A missed call's notification now opens that call in the Calls tab (call back, message, or every call with them), rather than the conversation.
- When Talk is off for you, the Talk button is hidden and every way in (Today, Ctrl+K, the shortcut, the + menu) opens the tap-to-talk voice mode instead.
- Memory learns from voice conversations knowing which of your words were transcribed, and skips facts that look misheard (it won't save a name, number or date from speech unless the conversation confirms it).
- Read-aloud runs Kokoro on 4 threads (`TTS_THREADS`) instead of one per core, which was 2–3× slower when the server was busy.
- Phone assistant: a spoken yes or no is now judged by the same strict rule everywhere. "Okay, do it" and "nope, never mind" are understood without asking the AI, and anything with a "wait" or "no" in it is never taken as a yes.
- One thing in Promptly is called a note now. A workspace's documents are called Pages (New page, Untitled page, pages in counts, search, the trash, automations and links); they work exactly as before. Files' New → Note and the Note tile on Files' home start a note in Notes; use Document for long writing.
- Porch (being built): ticked groups above the feed are now a light tint with a tick instead of solid orange, and on a wide screen the feed's groups are ticked only in the left-hand "In your feed" list (the chip row stays on phones and tablets).
- Porch (being built): in the composer's Arrange step the order buttons now say "Earlier" and "Later" on phones too (with tooltips), and the badge for group invites moved from Groups to the new Activity tab. Invites in the right-hand panel on wide screens no longer squeeze into a narrow column.
<!-- v0.34.0 integration: approve instead of refuse -->
- Chat: after reading something from outside (a web page, an email, a file, or a note in a shared workspace), the chat no longer refuses to change things for you. It shows exactly what it would do on a card (add this event, send this message, make this note, save this to memory, look at your timeline) with "Yes, do it" and "Don't run it", and does it once, only if you say yes. Talk asks out loud the same way instead of saying it won't.
<!-- v0.34.0 integration: app navigation -->
- Porch and Notes opened inside Promptly keep Promptly's menu: on a big screen they sit in Promptly's layout, and on a phone Porch's pages have Promptly's menu button at the top (Porch's "Back to Promptly" links are gone). Only the installed Porch or Notes app shows just that app.
<!-- v0.34.0 integration: phone app -->
- Promptly for Android 1.6.0 brings this release's phone parts: calls that ring like phone calls, Talk on the phone, the Notes widgets and quick capture, and sharing to Porch from other apps.
<!-- Admin privacy, AP4 -->
- Admin → Users → Delete: shared workspaces no longer need a new owner picked by hand; each says who it goes to, and private ones come with a reminder to ask the person to use Export my library first.

### Fixed
<!-- Porch: reports go to the group's admins (WP-P2.0) -->
- Porch: a report now goes to the admins of the group you saw the post in, and you choose which group when you see it in more than one. Only reports made in Everyone go to the people who run this Promptly. Before, every report went to the server admins, who could read the post and see its photos even in a private group they weren't in.
- Porch: server admins no longer see how many other groups a reported post is in, and can no longer remove posts or comments from groups they aren't in.
- Porch: whoever looks at a report sees the reason given, not who reported it.
- Porch: group admins have a Reports tab on the group page (and a line in Activity when something's waiting). "Remove from Family" takes a post out of that group only; it stays in its other groups, and the person who posted it is told why. The poster can still delete it everywhere.
- Porch: you can't report someone to a group they run on their own; the report sheet tells you to leave the group or block them instead.
<!-- Calls (DM calls), WP-D5 -->
- Calls: a 1:1 call no longer ends when one side's connection drops for a moment and comes back (for example moving from Wi-Fi to mobile data). A connection now has 15 seconds to come back before it counts as hanging up.
<!-- Calls (DM calls), WP-D2 -->
- Voice channels: reloading the page, or joining the same channel on another device, could drop you straight back out when the old connection's goodbye arrived late.
- Chat: workspace notes, boards, sheets and files that the chat reads on its own before answering now count as outside content, the same as when it opens them with a tool, so text someone else wrote there can't make it save to memory, change your calendar or files, or post for you without you asking. The same goes for @-mentioned files and chats, a custom model's documents, and files attached earlier in the chat.
- Android crash reports now say what the voice assistant was doing when the app stopped (listening, thinking or speaking, on the phone or in the car, and for how long), to help find the crash some people had while driving. The car's microphone is also now always let go if asking fails.
- Phone assistant: it now uses the default model you chose in your account when the server has no voice model set. It used to skip your choice and fall back to the server's.
- Notes: notes made while you were elsewhere in Promptly (an import, a chat) didn't show when you went back to Notes until the page was reloaded.
- Notes: a note put back the way it was (an earlier version, or Undo) sometimes kept showing the newer words in an open note until it was reopened.
- Notes: list tick boxes were plain white squares in dark mode; they now match the cards in both themes.
- People picker (sharing in Notes, Files, Calendar, Rooms): each person in the list was a button inside a list option, which screen readers announce badly; the option itself is now what you pick.
- Notes: a label's page opened while the label was new on the device stopped working once it was saved; it now keeps working.
<!-- v0.34.0 integration -->
- Notes: pressing Esc while typing in a note's text didn't close the new note or the open note (it only worked from the title). It now closes and saves from anywhere in the note, and still just closes the link suggestions when they're showing.
<!-- Nav badges -->
- Rooms: the number on the Rooms app icon counted every unread message in rooms you'd set to mentions only; it now counts just the mentions of you there, the same number the Rooms app shows.
<!-- Passwords: vault nav -->
- Passwords: opened inside Promptly, it now has Promptly's normal sidebar (expanded, with New chat, Search, your pages and pinned apps in the same simple icons, folders, recent chats and your account) instead of a narrow strip with coloured app icons, and the same slide-in menu on a phone. It follows your collapsed or expanded choice, the same as the rest of Promptly.
- Opening Passwords while you're in a voice call no longer drops the call: Passwords opens in a new tab and the call carries on in the first one.
<!-- Admin privacy, AP3 -->
- Custom models: taking a file out of a custom model now also stops the model from finding what was in it.
<!-- Admin privacy, AP1 -->
- Admin → Errors: a request that crashed now shows whose request it was; the person was always left blank.

### Security
<!-- Admin privacy, AP3 -->
- Custom models: an admin can only add their own files. Before, any person's file could be added by its id, and everyone using the model could then search it. A file someone shared with the admin can't be added either, because it was shared with the admin alone. Other people's files already in a custom model are taken out when the server updates (only the number is logged).
<!-- Admin privacy, AP4 -->
- Deleting a user: an admin can no longer take over the person's workspaces. A private workspace is deleted with the account, and a shared one goes to one of its own members who can edit it (the longest-standing workspace admin, then editor; the admin can pick another of them). With nobody else who can edit it, it's deleted.
- Deleting a user: the confirmation no longer shows the names of their workspaces. Private ones are only counted, and a shared one is named only if you're in it.
<!-- Admin privacy, AP1 -->
- Admin → Console and Admin → Errors no longer show the addresses people open. Each request is shown by its route, like GET /api/calendar/feed/{token}.ics, so calendar feed links, signed photo and file links, share, album and form links, phone pairing codes, WebDAV file names and map positions stay out of them. Everyday request lines no longer say who made them; errors still do. Errors and rate-limit records saved before the update are rewritten the same way, and old errors whose address can't be matched to a route are removed.
- Pairing a phone: the page now checks the pairing code in the body of the request rather than in its address, so the code can't show up in a log.
<!-- Admin privacy, AP2 -->
- Admin → Console and Admin → Errors no longer show what people type or say: no file-search or web-search words, research questions, sub-agent tasks, voice assistant requests, WebDAV file names, pasted links, recipe links, flashcard file names or fetched page addresses (only the site's name). Saved errors and Android crash reports lose web address queries and long quoted text before they're stored.
- The admin's "The Android app crashed" notification now says only how many new faults came in, without the fault text, the person or the phone.

## [0.33.0] - 2026-11-09

### Added
- Forms (groundwork): a form is a new kind of file. It can be made blank or from six ready templates (RSVP, sign-up sheet, feedback, contact details, event registration, order form), copied, saved as a template, shared with people who can edit it or see its answers, trashed (which stops it taking answers) and restored (still closed), and downloaded as a .zip of its questions and answers.
- Forms: the form builder. Make a form from the new Forms app (blank or from a template), from New ▸ Form in Files, or from the Files home. Every kind of question (short answer, paragraph, multiple choice, checkboxes, dropdown, linear scale, rating, date, time, file upload), plus text, pictures and sections, with "go to section based on answer", places per option for sign-up sheets, answer rules, a colour, header picture and font for each form, and a live preview that works just like the real form. Drag questions to reorder them, or use Move up and Move down; duplicate, delete and undo. It saves as you go, even with the form open in two tabs or while you're offline.
- Forms: answering. Send gives a form its link, with Copy, a QR code you can download for a flyer, Reset link and Turn off, and sends it to people on this server as a notification. The answer page is made for phones: it keeps your answers on the device as you go, sends when you're back if you lost signal (never twice), checks everything again on the server so required questions can't be skipped, and gives the last place on a sign-up sheet to exactly one person. People on this server answer as themselves, once if the form says so, and can change their answer; people without an account get a private link to change theirs. Forms close at a time or after a number of answers, with your message.
- Forms: spam limits with nothing to set up for forms anyone with the link can answer (per person, per form and per address, a hidden trap field, and answers sent too fast refused), a "Report this form" link, and Admin → Forms, where admins can turn off answers from people without an account, see link forms and their reports, and close one (its owner is told why).
- Forms app: your forms and forms shared with you, with how many answers each has and how many are new, whether it's open, and when it closes. Forms made there go in a Forms folder in Files.
- Forms: the Responses tab. A summary of every question (bar charts with counts and percentages for choices, showing when a limited option is full; columns and the average for scales and ratings; dates grouped by day; the newest written answers), every answer to one question with search, and one answer at a time (swipe on a phone). Delete an answer (its place on a limited option opens again) or all of them, and download the answers as Excel or CSV, with anything that looks like a formula kept as plain text.
- Forms: notifications about new answers. One notification per form that updates as answers arrive ("BBQ RSVP · 6 new answers"), never what anyone wrote. Each form has its own choice (each time, once a day in your daily summary, or never) and an optional daily email; collaborators can follow a form too. Forms has its own switch in Account → Notifications, you're told when a form closes by itself, and Today shows forms with new answers and forms closing today.
- Forms: answers in a Sheet. From the Responses tab, link a new spreadsheet (made next to the form) or add a "Form responses" tab to one you have; the header row comes from your questions and every answer is added as a row as it arrives, live even while the sheet is open in front of you. A changed answer updates its own row (found by its Response #, so sorting the sheet or adding your own columns is fine), new questions add a column, and deleting an answer in Forms leaves the sheet alone. Answers that look like formulas stay plain text. The Sheet card shows when it was last updated, with Sync now and Unlink; if the sheet is deleted or in the bin it says so, with Make a new sheet. If the sheet can't be reached for a moment, the answers are added a few minutes later.
- Forms: file questions. People answering can add photos (a phone offers its camera) and files, each uploading with its progress, and take one back before sending. People on this server can send the kinds the question allows; people without an account only pictures and PDFs, and only when the form allows it. Files count against the form owner's storage, never show in Files or search, lose their location before they're kept, and each form takes at most a day's worth (500 MB, or 100 MB for a link form; an admin can change both in Admin → Forms). Responses shows them as tiles with Download and Save to Files, warns about files from people outside the server, and a linked sheet lists each file with a link back to its answer. Deleting or changing an answer deletes the files it no longer has, and files picked but never sent are deleted after a day.
- Forms: Make with AI. Describe your form (or tap "Describe your form" on a blank one) and the AI suggests questions, shown as a preview to Add, Add all or Skip; nothing goes in until you say. Choice questions get Suggest options.
- Forms: Summarise on a written question gives themes with how many people said each and short quotes that open their answers, labelled as an AI summary to check. Answers are read as other people's words, never as instructions, and the summary isn't saved or remembered.
- Chat can make a form: "make me a sign-up form for the BBQ" makes a draft in your Forms folder to check and send (it isn't taking answers and has no link until you send it), and can read a form's answers, which it treats as other people's words.
- Calendar: Add an RSVP form on an event makes an RSVP form with the event's title, time and place and links the two; the event then shows "RSVP form · 14 answers". People who answer can add the event to their own calendar (title, time and place only).
- Forms: Send ▸ To a room or person posts a card in Rooms with Fill in, for everyone the form lets answer (it never lets them change the form or see its answers), and Send ▸ Email opens your Mail composer with the link filled in (or gives you the words to copy).
- Ctrl+K: New form (also "new survey", "new rsvp"). Link… and [[ find forms by name, labelled Form.
- Export my library: files people sent with form answers are saved beside each form's .zip.
<!-- P Maps offline (maps-offline) -->
- P Maps in the car: "You've arrived at …" on the car's screen, with Save parking and Done, including for trips started from the car with the phone in a pocket.
- P Maps in the car: lane guidance on the turn card at junctions where the map knows the lanes.
- P Maps in the car: a "Speed camera · 60" note on the car's screen as well as the voice.
- P Maps: "Finding a new route…" on the phone and the car's loading card while a new way is worked out after a wrong turn.
- P Maps: "navigate to" and map links from other apps and assistants open P Maps (a navigate link starts driving; a place or a search opens it in P Maps), on the phone and in the car.
- Promptly for Android: a Google Play build (for Android Auto, which only runs Play-installed apps) that Play keeps up to date, plus a "P Maps in your car" card in Apps → Install apps explaining how to get it.
- P Maps: the server now makes offline map packs with each monthly map update: the map, directions and search (house numbers included) for all of Australia, in squares a phone can download. `MAPS_OFFLINE=0` turns them off.
- P Maps: offline areas you save (a view, a route's corridor or around a place) and signed, resumable downloads of their packs, for the Android app's offline maps. Admin → App settings says if making the packs failed.
- Promptly for Android: Offline areas (P Maps on the web hand-off, Photo backup → Offline maps, or the download notification): choose an area on a map and see its size first, or save the area around Home; it downloads on Wi-Fi (or now, on mobile data, if you say so), carries on from where it stopped after a lost connection or a restart, checks every file, and updates itself after your server's monthly map update. Shows the space used and free, says plainly when there isn't room, and deleting an area frees its space at once.
- Promptly for Android: P Maps' map now comes from your offline areas first, on the phone and in the car, so it draws in full with no signal and saves data with it. Outside your areas it uses the map along each trip you've started in the last week (Offline areas → Keep each trip's map for a week, on by default), then your server; with neither, the route still shows on a plain map.
- Promptly for Android: P Maps finds routes on the phone when your server can't be reached (no signal, or it takes more than 6 seconds). Inside your offline areas you can start a trip, and a wrong turn gets a new route from the phone within a few seconds; the screen shows "Offline route", "No signal · no traffic info" and, where there's no downloaded map, "No offline map here"; speed cameras still warn, and Ask Promptly says plainly that it needs signal. Outside your areas it tells you to head back to the route, and picks you up when you do. Back in signal, routes come from your server again. In the car, a one-off "No signal: using your offline map" note, and the route list works offline too.
- Promptly for Android: P Maps search works with no signal, on the phone and in the car: places by name ("Caltex Mudgee", nearest you first), street addresses with house numbers ("12 Macquarie St Dubbo", "3/12 …"), "fuel" or "the nearest servo", and your saved places, recents and usual routes, kept on the phone. Your server answers first; if it can't within 4 seconds, the phone does, and the results say they're offline ones.
- Promptly for Android: Add stop with no signal lists fuel, food and the rest along the road ahead from your offline areas, with how far ahead each is.
- P Maps on the web: Offline areas. Save the map's view for your Android phone with its size shown first (the squares it keeps are shaded on the map), or a route's roads with Save for offline next to Start; see what each of your phones has of each area ("Ready on Pixel 9 · 3 Nov", "Not on a phone yet"); rename, delete, or leave out house numbers. On an Android phone, saving opens the Promptly app to download it; elsewhere your phone downloads it next time it's on Wi-Fi.
- Admin → App settings: an "Offline maps for phones" card with the packs' state, the disk they use and how many areas people have saved.
- Export my library includes your P Maps offline areas (`maps/offline-areas.json`).
- Promptly for Android: opening P Maps with no signal now opens its own map, Drive, instead of a web page that can't load: your location, Where to?, Home, Work and your places, and a place's routes from your offline areas with Start. Long-press the P Maps icon for Drive and Offline areas. A map link from another app with no signal opens there too.
<!-- Calls (voice channels), WP-V1 -->
- Calls: the calls service (LiveKit, self-hosted) that voice channels in Rooms will use. New installs get it on. On an existing server, run the update once more after updating to this version: that run makes the calls key pair and starts the service (Admin → Calls says so if it hasn't). For voice from outside your home, forward UDP 7882 and TCP 7881 on your router.
- Admin → Calls: turn voice on, choose everyone or certain groups, cap Go Live quality and how many people fit in a channel, a set-up checklist that says what's wrong and how to fix it (calls service running, keys, your internet address and CGNAT, works from outside, upload for streams), and live usage. Admins are alerted if the calls service stops or your home's address changes.
- Account → Voice & video → Test calls: pick your microphone, speaker and camera, see your mic level, then make a real call to your server and hear yourself back, with how it connected in plain words ("Direct (best)", "Fallback over TCP (fine)", "Couldn't connect from here") and what to do about it. From outside your home it also estimates how many people could watch a stream.
<!-- Calls (voice channels), WP-V2 -->
- Rooms: voice channels in spaces, the server side (the screens come next). Admins add them like rooms; anyone in the space can drop in, and you can only be in one at a time: joining another channel, or the same one on another device, moves you. Admins set a user limit, voice quality, who can join and who can talk, whether cameras and Go Live are allowed, and how long someone alone in a channel stays before a "Still there?" check (15 minutes unless changed). Admins can mute or deafen someone for everyone (it sticks until they lift it), move them to another channel, or disconnect them. Nothing said is recorded.
<!-- Calls (voice channels), WP-V3 -->
- Voice channels, the engine in the browser (the screens come next): joining and moving between channels, staying connected while you use other pages, reconnecting on its own after a network drop, Enhanced noise suppression on by default (removes keyboards, barks and fans on your own device; switches to a lighter filter by itself on a slow device), voice activity with automatic or manual sensitivity, push to talk with a key and a release delay, mute and deafen (Ctrl+Shift+M / Ctrl+Shift+D), each person's volume up to 200% and "Mute for me" remembered on every device, join and mute sounds, and Go Live: share a screen, window or tab at 720p 30, 1080p 30 or 1080p 60, with its sound where the browser allows, which others watch only when they press Watch.
<!-- Calls (voice channels), WP-V4 -->
- Rooms: voice channels you can use, the way Discord's work. They sit in a space's list with 🔊 and show who's in them right now, with a green ring while someone talks and icons for muted, deafened (red when an admin did it), camera and LIVE. One click joins, or moves you from another channel. Admins add one from the space's menu ("New voice channel") or "+ Add voice channel".
- The voice panel: while you're in voice it stays at the bottom of the Rooms list and of Promptly's sidebar on every page, with the connection (click for ping, packet loss and how it connected), the channel, Disconnect, Camera, Go Live, who's in the channel, and Mute, Deafen and settings. A reload puts you straight back in your channel.
- A voice channel's page: everyone as a tile with their speaking ring or camera, live streams with a Watch button and how many are watching, a big view of the stream you watch with its own volume, theatre mode, full screen and pop-out, and the channel's text chat beside it.
- Go Live: pick your entire screen, a window or a browser tab, the quality (up to what your server allows), and "Smoother motion" or "Better for text". It says plainly which choices can bring sound (a tab in Chrome or Edge, your whole screen with sound in Chrome or Edge on Windows) and that a single window's or game's sound can't be shared from a browser.
- Click or right-click someone in voice for their volume (0–200%), Mute for me, Message, and for the space's admins Mute or Deafen for everyone, Move to another channel and Disconnect.
- Voice & video settings (Account → Voice & video, or the gear in the voice panel): microphone, speaker and camera, input and output volume, "Let's check" with a level meter and hearing yourself, voice activity with automatic or manual sensitivity, or push to talk with your own key and a release delay, noise suppression (Enhanced, Standard or Off, saying when a device uses a lighter filter), echo cancellation, automatic gain, Go Live defaults, data saver and voice sounds.
- Voice channel settings for admins: user limit, voice quality, who can join and who can talk, cameras and Go Live on or off, and how long someone can be alone before "Still there?" (5, 15, 30 or 60 minutes, or never).
- Voice messages in plain words: "Still there?" with a countdown, "You're muted" when you talk while muted, "You might be too quiet", moved by an admin, every way a call can end, microphone and camera problems with how to allow them, a reconnecting and "Rejoin" state, and a one-time tip the first time you join.
- Voice on a phone: a full-screen channel with big buttons and hold-to-talk for push to talk, a bar at the top of every screen to get back or leave, the screen kept awake while you're in the channel, and a note that voice may stop if you lock the phone.
- Ctrl+K: "join lounge" joins a voice channel; Mute, Deafen and Leave voice while you're in one. Today shows who's hanging out in voice now, with Join. Export my library includes voice.json: your time in voice channels (which channel, when, how long; nothing said is ever recorded).
<!-- Calls (voice channels), WP-V5 -->
- Voice channels on Android phones with the Promptly app: tapping Join in P Rooms hands the channel to the app, which keeps you in it with the screen off or while you use other apps, through Bluetooth earbuds, a car or the loudspeaker. Its notification says who's talking and has Mute, Deafen and Leave; the channel page stays the remote control and still shows cameras and streams while it's open. Spoken directions from P Maps play over the channel, and "Still there?" asks on the phone too. Needs the new app version; iPhones and phones without the app keep the page awake instead, as before.

### Changed
- Phone parts of this release arrive with the next Promptly phone app update: downloading offline map areas on the phone, the Android Auto improvements, and keeping a voice channel going in the background on Android. Until then you can save offline areas on the web (your phone downloads them once it has the new app), and voice channels on a phone join from the page.
<!-- P Maps offline (maps-offline) -->
- P Maps in the car uses the avoid choices (tolls, highways, ferries) of your last drive started on the phone, and the route list says so.
- P Maps: a trip started on the phone with avoid options now shows on the car's screen too, and wrong turns get the new road's speed cameras.
- P Maps: on a weak signal, routes give up sooner with a clear message, and the car's map and saved places use the copies from last time instead of waiting.
- P Maps: wrong turns check for road closures at most once every 5 minutes, so a bad day doesn't use up the day's closure checks (Admin → App settings explains this).
- P Maps in the car: the route choice uses the newer car screen on cars that support it.
- P Maps (Android): ending a trip (on the phone, in the car, or on arriving) goes back to P Maps' Drive map, ready for the next place, and a trip that can't start says why there.
<!-- Calls (voice channels), WP-V1 -->
- The site now allows the camera and screen sharing for itself (for voice channels' cameras and Go Live) and WebAssembly (for noise suppression). Account → Voice is now Voice & video.
<!-- Calls (voice channels), WP-V5 -->
- Voice & video settings use Promptly's own colour (terracotta) for sliders, switches, focus rings and the selected options, also inside Rooms. Push to talk now says what to do in a game: voice activity keeps working while you play, with a "Use voice activity instead" link.

### Fixed
- Sheets: text that looks like a formula (typed as text) stays text when the sheet is downloaded as Excel or CSV, instead of turning into a formula there.
- Sheets: a change arriving from someone else for a cell below the bottom of your sheet (or on a tab you didn't have yet) could stop your editor; the sheet now grows to fit, and a new tab's cells appear once the tab does.
- Chat: a workspace sheet holding form answers (other people's words) now counts as outside content in a workspace chat, like a web page, so it can't make the chat change things on its own.
<!-- P Maps offline (maps-offline) -->
- P Maps (Android): your speed on the driving screen now turns red when you're over the road's speed limit. It never did, because the limit was read the wrong way.
- P Maps: ending a trip from the car (or by voice) now closes the phone's driving screen instead of leaving a map with no trip.
- P Maps (Android): Back while the driving screen's Add stop list is open now closes the list (or goes back to the kinds of stop) instead of leaving the driving screen.
- P Maps (Android): the driving screen no longer restarts its trip when Android rebuilds it (the phone switching to dark mode at sunset, or reopening it after Android closed it in the background), mid-drive or after you've arrived.
- P Maps: the map's "© OpenStreetMap contributors · Protomaps" credit is stored so no app can show it garbled as "Â©".
- Android Auto: release builds only talk to Google's own car hosts.
- P Maps (Android): "Save where I parked" with no signal is no longer lost: it's kept on the phone and saved to P Maps when there's signal, with the time you parked (a place saved since, on the web or another phone, isn't overwritten). The car's own parking note and the timeline's work the same way.
<!-- Calls (voice channels), WP-V4 -->
- Rooms: making a new room without a topic failed ("Couldn't create the room").

## [0.32.1] - 2026-11-09

### Fixed
- Apps opened inside Promptly keep Promptly's menu, in a browser and in the installed Promptly window: Passwords now shows Promptly's navigation beside your vault (a menu button on a phone), and Rooms, Mail, Calendar, Maps and Photos on a phone, and Photos and installed-app pages on a big screen, no longer leave you with no way back. Only an app installed on its own (or the browser extension) shows just that app.

## [0.32.0] - 2026-11-09

### Added
- Notifications: quiet hours for all of Promptly (Account → Notifications), with start and end in your own time zone and different times on Friday and Saturday nights if you like. Notifications wait and arrive together when quiet hours end; calls, Calendar reminders, item reminders, Passwords and admin alerts always get through. Rooms and Mail can go in a daily summary instead, one push of counts at your Today summary time. And you can block someone from their profile or your 1:1 conversation: neither of you can message the other one-to-one, you get no notifications about what they do, and they aren't told. Account → Blocked people lists them, with Unblock.
- `scripts/stack.sh` (and `scripts/stack.ps1`) runs a separate copy of Promptly for a worktree on its own port (`up`, `down`, `ls`, `e2e`), with its own containers, images, data and throwaway secrets, so testing a branch never touches the main app.

### Fixed
- Mail: a very large or tangled HTML email could still tie up the mail worker for minutes while it was cleaned. Cleaning now stops after 3 seconds, and an email it can't finish shows as plain text, with a note saying so. Sending works the same way, so a draft like that no longer holds up the app.
- Workspaces: two board edits close together (adding a card, then dragging it to Done) could leave the board's text in chat search out of date, because both tried to create the workspace's Boards folder at once and one crashed. Making a workspace folder is now safe when two requests race, for every folder kind.

## [0.31.0] - 2026-11-08

### Added
- Passwords: once the Firefox add-on is signed by Mozilla, Install apps offers it with one click from your own server, and it updates itself. `passwords/extension/sign-firefox.mjs` does the signing.
- Passwords: a passkey PIN, asked every time you sign in with a passkey or make one, in the browser extension and on Android. You choose it the first time, it syncs to all your devices, and it can be changed in Settings. Five wrong in a row lock the vault until the master password.
- Passwords: "Find stray passwords", in Security check, finds passwords, keys, Wi-Fi passwords, recovery codes and 2FA setup keys left in plain text in your own Mail, Files and Photos. "Save to vault" fills in a new item, then offers to move the original to Trash; "Ignore" hides one for good. It runs when you ask and checks new mail and files hourly.
- Passwords: aliases on your own domain. Point a domain you own at your mail provider with a catch-all, add it in Passwords → Aliases and run the check, then make a different address for each login from the item editor or the extension's Generator, which fills it into the sign-up form.
- Mail: an email sent to one of your aliases says which alias and links to its login, warns when the sender doesn't look like the site, and lets you turn the alias off, which moves its new mail to Trash or a folder you choose.
- Mail: a reply to mail that came to an alias goes out from that alias, when your provider allows it, and says so when it doesn't.
- Passwords: "Remind me" on IDs, licences and cards with an expiry date puts an event in Calendar and/or a task in Tasks, with a heads-up some weeks before. It moves when the date changes and goes when the item is deleted. Off unless you turn it on, and it says that the wording and date go on the server.
- Passwords: the Security check lists what's expired or expiring in the next three months, worked out on your device.
- Passwords: breach alerts for your email addresses, from Have I Been Pwned. An admin adds a paid HIBP key in Admin, Passwords; each person turns alerts on for themselves on the Security check, which shows the breaches each address is in and the change helper for logins at those sites. New breaches arrive as a notification.
- Passwords: Security check lists "Accounts not in your vault", sites your own email says you have an account with and no login for, worked out on your device. Each has Add login, Not an account, and Delete account, which links to the site's deletion or account page (from JustDeleteMe's list of over 6,000 sites) and opens a ready-to-send deletion request in Mail as a draft.
- Passwords: each login has a match setting: Auto, Same domain, Exact host, Exact host and port, Starts with, or Never. Set it in the item editor on the web, in the extension and on Android. Each website can still have its own.
- Passwords in the browser: open tabs on your other browsers, sending a tab to another browser or your phone, synced history (off until turned on) and a reading list, between Chrome, Firefox and the others, end-to-end encrypted. Turn each on under Settings, "Sync with this browser"; the panel's Browse section and the vault's Tabs and history screen show them.
- Passwords in the browser: choose how long the vault stays unlocked, from 1 minute to 12 hours, when the browser closes, or never, in the toolbar panel and in Settings.
- Passwords on Android: security emails on the Security check, matched against your logins on the phone.
- Passwords on Android: a change-password helper from the Security check, with a queue, a new password that waits until you confirm it, and autofill that offers the current and new password on the site's change form.
- Passwords on Android: the generator makes a plus-address and can have Mail label what's sent to it.
- Passwords on Android: move a document from Files into an item, with an offer to bin the original and a Calendar reminder that says nothing about it.
- Passwords on Android: saving your Promptly login when you make a vault, with the warning about your kit.
- Passwords on Android: codes and sign-in links from Promptly Mail on the fill sheet, if you turn them on. Only the site's own sender gets a row, nothing fills until you tap it, and a phone connected earlier can add what it needs from Settings.
- Passwords on Android: an Activity screen, and an opt-in to post coarse counts to your Today page.
- Passwords: the extension's own passkey window opens when a site asks for a passkey you have here, without needing a click, and it offers them from the toolbar panel and the on-page menu when a site asks quietly.
- Passwords on Android: import from LastPass, 1Password (.1pux), Proton Pass, Dashlane, KeePass (XML and KDBX, with its password), Credential Exchange, Aegis, 2FAS and Google Authenticator links on the phone itself, with limits so a hostile file can't hang or exhaust it.
- Passwords: the extension's toolbar button opens a full control panel: this site's logins, categories, live 2FA codes, a generator, bookmarks and shortcuts.
- Passwords: a Bookmarks screen in the vault, on the web, in the extension and in the Windows app.
- Passwords: the extension can keep your bookmarks the same in every browser, end-to-end encrypted in your vault.
- Passwords: email codes and sign-in links in the extension's toolbar button, which is how Firefox gets them.
- Passwords: on Windows, typing a login copies its 2FA code afterwards, and Ctrl+Alt+Enter types the code.
- Passwords: big attachments save straight to a file on Chromium browsers.
- Export my library has its own step for saving an encrypted copy of your vault.
- Passwords (preview): the end-to-end encrypted core. Your vault is locked by your master password plus a Secret Key only your devices hold, so a stolen database or backup can't be guessed open.
- Passwords (preview): the web vault at /passwords, on its own page with a stricter security policy: onboarding with a printable recovery kit, logins, cards, identities, notes, keys and documents, 2FA codes, generator, search, folders, tags, history, Trash, offline use, and new devices approved with safety words.
- Passwords (preview): import from Chrome, Edge, Firefox, Google, Bitwarden, 1Password, LastPass, Dashlane, Proton Pass, Apple Passwords, KeePass, Credential Exchange, Aegis, 2FAS and Google Authenticator, all read on your device. Encrypted export, a Security check with breach lookups through your server, and encrypted attachments.
- Passwords (preview): a browser extension for the Chrome family and Firefox: popup, inline menu with anti-clickjacking checks, multi-step sign-ins, save and update prompts, teach-it-once site rules, 2FA codes, side panel, and passkeys that sync.
- Notifications: a Passwords switch for new-device requests and shared-vault invites. They never carry anything from the vault.
- Passwords: a Windows app with quick search, auto-type, Windows Hello, scheduled encrypted backups and an optional SSH agent.
- Passwords: codes and sign-in links from Promptly Mail in the fill menu, if you turn them on. The server isn't told which page you're on.
- Passwords: Security check now raises security emails against your logins, warns about what could lose your vault, merges duplicates, and walks you through changing passwords one at a time.
- Passwords: move a document from Files into the vault, with a Calendar reminder that says nothing about it; plus-address labels in Mail; a coarse count on Today if you opt in; vault devices in Account; admin policy in Admin.
- Passwords: travel mode, a short PIN on the extension and Windows app, unlock with a passkey on the web, fill on page load for logins that ask, and scanning a 2FA QR code off the current tab.
- Passwords: shared vaults with safety words, roles, and a new key when someone's removed, plus a list of the passwords they could read.
- Passwords: Secure Send, a link with an expiry and a view limit for someone with no account. It can be posted in Rooms or sent by Mail.
- Passwords: emergency access, where a trusted contact can ask for your vault and it opens after a wait unless you refuse.
- Passwords (preview): Promptly for Android gets the vault too: autofill in apps and browsers that support it, passkeys through Credential Manager, fingerprint unlock, sharing, Security check, attachments, import and export, and adding a device by QR code.
- Passwords (preview): a fresh review of the crypto, the extension, Android and the server's access rules. Trust in other people's keys now lives in your own encrypted vault, removing someone from a shared vault can't be blocked by them, and imports can't plant internal items. `passwords/SECURITY.md` says what it still doesn't defend against.
- Passwords on Android: a guided setup after your first unlock turns on autofill, passkeys and Chrome's autofill setting, and a new vault offers to make a Family vault when others are on your Promptly.
- Passwords on Android: warns before filling on a site that only looks like one you have a login for, in autofill and Credential Manager. Such a page gets no ordinary suggestions, and "Don't fill" comes first.
- Passwords on Android: the same warnings as the web vault about what could lose your vault, a recovery kit check, and a reminder every three months to save an encrypted export, right from the reminder.
- Passwords on Android: filter by tag, rename and delete folders, site icons you can turn on per vault, merge logins saved twice, and the passkey directory in the Security check.
- Passwords on Android: Sends show their name and can copy their link again, or post it in Rooms or by Mail. Name an emergency contact and ask for access from the phone. A dropped attachment upload picks up where it stopped.

### Changed
- Passwords: the browser extension and the Windows app are now version 0.2.0, with the Passwords changes in this release.
- Passwords on Firefox: clicking a login in the menu under a login box opens the toolbar panel with it at the top, ready to fill with one more click, and the save bar's button opens the panel to save. Before, the menu and bar there only said to use the toolbar.
- Passwords: a site is told you were verified only after the passkey PIN, not just for an unlocked vault and a click, and Android asks for the PIN instead of a fingerprint before using a passkey.
- Passwords: logins for different services on one domain stay apart. On zyx.example.org only the zyx login is offered, and the abc.example.org one is listed under "Other logins for example.org". A login saved at a site's sign-in host, like accounts.example.com, still fills across the domain.
- Passwords: a login saved with no port now fills on any port of the same host, such as nas.home:5001 or 192.168.1.10:8443. One saved with a port fills only on that port.
- Passwords: on a site that only looks like one you have a login for, the toolbar panel and the menu under a login box now say so plainly, and still offer nothing.
- Passwords: a new login on one service of a domain is saved beside the login for another service there, never over it, on Android too.
- Passwords: the panel's Bookmarks section is now Browse, with bookmarks, tabs, the reading list and history.
- Passwords: Settings is grouped into Locking, Filling, Clipboard and Appearance, with password, keys and recovery folded away.

### Fixed
- Passwords in the browser: on your own vault's pages, the extension no longer offers to save your master password, Secret Key or PINs as a login, and no longer opens its menu over those boxes and the page's buttons, even before the extension is connected (it used to cover Create vault).
- Passwords: a Windows checkout could change the line endings of the signed autofill rules file, so its signature no longer matched. Git now leaves that file's bytes alone.
- Passwords: your devices now decide for themselves which vault is your own, instead of going by what the server calls it, so a server can no longer pass a shared vault off as your personal one. Your devices mark your own vault on their next sync.
- Passwords: removing an emergency contact now holds on all your devices, and emergency access no longer covers vaults that other people's logins are in.
- Passwords in the browser: the unlock PIN's five-try limit can't be got round by sending many tries at once, new PINs need 6 to 12 digits, a shorter old one is flagged to change, and a PIN stops working 8 hours after the vault locks.
- Passwords in the browser: site rules are only taken from your own vault, not from a shared vault someone else can write to.
- Passwords in the browser: a copied secret whose timed clear fails is tried again instead of being left on the clipboard.
- Passwords in the browser: a key press in the menu under a login box counts only once a row has been selected for a moment.
- Passwords: the per-address limit on wrong vault unlock tries now works.
- Passwords on Android: saving from an app only offers to update a login saved for that same app, signed with the same certificate.
- Passwords for Windows: the app's pages are kept more tightly to the vault on your own server, and the Windows app's PIN needs 6 to 12 digits.
- Passwords in the browser: the menu under a login box now opens on the password step of sign-ins that show it in the same page, the way the big account providers do, and on any box the page focuses by itself before the extension is ready. Clicking a box that already has focus opens it too.
- Passwords in the browser: fewer wrong offers. An email box elsewhere on a page no longer counts as a sign-in because of a Log in button above it, nothing behind an open dialog is offered, and strength testers, webhook secrets and Wi-Fi settings pages aren't treated as logins.
- Passwords in the browser: better at login screens of self-hosted apps (NAS, home automation, hypervisors, routers, dashboards), arrow-only Next buttons, buttons named only for screen readers, and see-through submit buttons laid over styled ones.
- Passwords in the browser: on a change-password form, the confirm box is the one whose label says so, and a card's security code is found from the words beside it.
- Passwords in the browser: with a passkey saved for the site, the panel now says to press the site's own button, such as Continue, rather than that the page isn't asking for one.
- Passwords on Chrome and Chromium browsers: a copied 2FA code, or the timed clear of a copied secret, could be lost because the extension's hidden clipboard page closed too soon.
- Passwords: the menu under a login box fits its rows, so it no longer leaves an empty dark block over the page, and an ordinary click on a row fills straight away. A click that comes as the menu opens is still ignored, now 0.3 s instead of 0.5 s, and the note says why in plain words.
- Passwords in the browser: changing the master password, Secret Key or key settings in the vault page keeps the browser's lock working, and the Lock button works even when the server doesn't answer.
- Passwords in the browser: a page that fills on load no longer postpones the lock timer.
- Passwords in the browser: using a passkey no longer asks for the master password. An unlocked vault and a click are enough, unless the item is marked to ask.
- Passwords: keys are sealed to an emergency contact only after you've compared safety words with them.
- Passwords on Android: adding an emergency contact shows their safety words first, and a contact whose words aren't compared gets no keys.
- Passwords on Android: a fill sheet that's open when the vault locks goes back to asking for the unlock, and can't fill from what it was holding.
- Passwords on Android: a code from Mail asks first on an http page, or one whose scheme isn't known, as a login does.
- Passwords on Android: a password-protected Bitwarden file can't ask for more key-derivation work than the phone can give, and two imports can't run those at once.
- Passwords on Android: updating a password no longer leaves an old new-password waiting that could overwrite it later, and "No, keep the old one" keeps it in the history.
- Passwords on Android: connecting the phone again for email only accepts the vault's own account, and keeps the old connection otherwise.
- Passwords on Android: security alerts name the sender's domain, not the name the email gave itself.
- Passwords on Android: a bad 2FA secret from an import says so when filling, instead of crashing.
- Passwords on Android: merging duplicates keeps the dropped copies' passwords, and any waiting new password, when the history's full.
- Passwords on Android: approving "connect this phone again" in the browser still works if going there locked the vault.
- Passwords on Android: a different file with the same name and size no longer mixes with an interrupted upload, and Files only offers to bin the original once the vault's copy has been read back.
- Passwords on Android: the recovery kit screen can be passed if your server won't take the answer, and it no longer takes over a screen you have open.
- Passwords on Android: a Send's "Copy link" only offers a real link to that Send, from your own vault.
- Passwords on Android: an import with a huge CSV header or a huge number in it is refused or ignored rather than hanging the app.
- Passwords on Android: a password change in progress could be lost if the vault was still opening when the screen came back.
- Passwords: importing a large KeePass file no longer gets passwords wrong after the first few KiB of protected values.
- Passwords: a LastPass row with only a name no longer turns the next login into a note.
- Passwords: passkeys imported from Bitwarden now work: their ids are converted to the form sites use.

## [0.30.0] - 2026-11-08

### Fixed
- Claude 5 models (Opus, Sonnet, Haiku and Fable 5) weren't recognised as thinking models when the provider's model list didn't say so, so a short reply could come back empty after the thinking used up its length limit.
- Memory: Undo on a fact that had been changed deleted it. It now puts back what it said.
- Memory: temporary chats could write to memory. They can't any more.
- Mail: an email with crafted HTML (for example thousands of unclosed `<img` or `<script` tags) could tie up the mail worker for minutes per megabyte. Its HTML is now cleaned in linear time, with the same result as before.

### Added
- Memory: learns from whole chats once they go quiet, instead of a filter on each message that missed most of what people say. "Remember this" and corrections still apply straight away. Health and other sensitive details wait for your approval.
- Memory: the AI can search your past chats. Temporary chats and chats with memory paused stay out.
- Memory: facts are found by their exact words as well as by meaning, so names and numbers like "Parcel 7534" work, even with no embedder.
- Memory: facts have dates and history. A fact can end on a date, what it used to say is kept, and one that's no longer true is retired where you can restore it. The limit goes from 200 facts to 2,000.
- Memory: a project's facts stay in its workspace, while who you are applies everywhere.
- Memory: nightly upkeep retires what's over, merges duplicates, and writes a short profile from your facts that's always in front of the AI.
- Memory: "my wife" finds facts about Alex, using the names in your Contacts and Photos.
- Memory: optionally learn from Mail, Calendar and Health. Off by default, one switch each, and everything is a suggestion you approve, with a link back to where it was found.
- Memory: a button to go back through the last 90 days of chats, and a scorecard (`scripts/memory_scorecard.sh`) that measures how well it remembers.
- Mail: select several emails to act on together. Ctrl-click picks them one by one, Shift-click picks everything between two, and Ctrl+A picks the whole list. Delete, archive, label, snooze, star or mark them from the bar above the list, by right-click, by key, or by dragging them.
- Mail: Mark all as read, by right-clicking a folder, a label, an email or the list. It covers everything unread there, including what hasn't loaded yet.

## [0.29.0] - 2026-11-06

### Changed
- Mail: on Gmail, Archive now holds everything you've ever archived, and search reaches it, because All Mail is copied in gradually without downloading or showing anything twice. Archiving, deleting or moving an email in Gmail's own app is followed here too, instead of the email disappearing from Promptly.
- Mail: copying older mail stops at 1 GB a day per mailbox and carries on the next day, well short of Gmail's 2500 MB limit, which would shut off your mail for a while. Set `MAIL_BACKFILL_BYTES_PER_DAY` to change it.
- Mail: on Gmail, a label called Archive is now just a label, and archiving goes to All Mail.

## [0.28.1] - 2026-11-06

### Fixed
- Mail: on Gmail, what you archive now shows in Archive. It went to All Mail, but Archive only looked for a folder called Archive, so it always looked empty.
- Mail: a delete or archive now goes through as soon as you open another view or leave the app, instead of waiting out the undo time. Closing the app in those 5 seconds used to lose it, and Trash looked empty if you went straight there.
- Mail: a conversation that's only in Sent or Drafts can now be deleted or archived. Nothing used to happen, and it came straight back.
- Mail: an old label that's only called Trash or similar, like Gmail's [Imap]/Trash, is no longer mistaken for the mailbox's real one.

## [0.28.0] - 2026-11-06

### Fixed
- Mail: moving an email again before the first move has synced, or undoing a move straight away, now reaches your mailbox too. It used to stay at the first place in Gmail while Promptly showed the second.
- Mail: an attachment no longer says it's been deleted while its email is moving between folders, or after it was moved from another device: Promptly now looks for it where it's coming from, and offers Try again.

### Added
- Mail: labels nest. A label inside another (Homes/Lot 7534, as Gmail keeps them) sits under its parent and folds away with it, and Manage labels can put one inside another, taking what's inside it along.

## [0.27.1] - 2026-11-06

### Fixed
- P Maps no longer sits on "Finding your location" forever: a rough position gets the route going while GPS searches, a phone that can't give a location says why with Try again, and the Android app (1.4.4) now hands the map its location itself.

## [0.27.0] - 2026-11-06

### Added
- Apps: Edit now lists the apps in your sidebar so you can drag them into the order you want, instead of unpinning and pinning them again.

## [0.26.1] - 2026-11-06

### Fixed
- AI search no longer counts photos, videos and other files it can't read under "Text & other files", which could add thousands to its total and slow indexing down.

## [0.26.0] - 2026-11-06

### Added
- Android Auto: tapping a place now shows the route on the map with time, distance and other ways there, and a big Go button, instead of setting off straight away. Home and Work are one tap from the map.
- Mail: quick actions on each email as you point at it: archive, delete, mark read or unread, snooze.
- Files: a Select all checkbox on the list and in the selection bar, so a folder like Chat Uploads or Generated Files can be cleared in one go. It covers the whole folder, including what hasn't scrolled in yet.

### Fixed
- Android Auto: a route that can't be found or a missing GPS fix now says so on the car's screen instead of doing nothing.
- Android Auto: places have icons, distances and addresses, lists use as many rows as your car allows, search works as you type and looks near you, and ending a trip asks first.
- Mail: a deleted or archived email no longer flashes back when the undo time runs out.
- Mail: a mailbox's labels and folders now get their mail even if one folder is too big or has a problem: mail is copied in small batches that pick up where they left off, a failure in one folder doesn't stop the others, and a label still being fetched says so.
- Trashing only system folders no longer says "Moved 0 items"; it explains what to do instead, and Ctrl+A leaves system folders out.
- P Maps no longer asks where you're starting from when you tap Directions before your phone has a location: it waits for the location and shows the route. It only asks if location is turned off.

## [0.25.0] - 2026-11-05

### Changed
- New installs have P Maps on by default, building its map data in the background (`--no-maps` / `-NoMaps` to skip it). Existing installs keep their settings.
- The Photos date scrubber is rebuilt: a marker shows where you are, every year gets readable room, dragging follows smoothly, the wheel works over it, and the browser's scrollbar no longer sits underneath.

### Fixed
- `install.sh` no longer stops with an error before printing the setup code when it can't work out the machine's network address. The README now gives the right minimum Docker Compose version (2.24).

## [0.24.0] - 2026-11-05

### Added
- Health: attach a blood test or other health document in the Health app's AI chat or a normal chat, and every result is logged on the date and time it was collected, with the report's own units and ranges. Scanned reports and photos work too, and sending the same report twice doesn't log it twice.
- Any app's AI chat can now take attached files.
- Android app crashes now reach your server: see them in Admin → Console → Errors, grouped, with the app version and device, including crashes in native libraries and times the app stopped responding. The app's assistant settings list them too. Admins get a notification when a crash is new, or back after being resolved.

### Changed
- The assistant only listens when you ask: press the button in P Maps or on the car's screen, or use your phone's assistant gesture. The button is on the car's screen when you're not on a trip too.

### Removed
- The always-on "Hey Promptly" wake word, its background microphone service and its setting. It could turn your music down on a false alarm during a drive.

### Fixed
- The phone assistant's sheet no longer brings a background sliding up the screen with it.
- A background traffic or location-sharing check that goes wrong can no longer take a drive down with it.

## [0.23.0] - 2026-11-05

### Added
- Mail: connect any IMAP/SMTP mailbox (several if you like) and read, search, file and send from one calm terracotta app, with undo send and an AI to ask. Switch mailboxes from the menu at the top left, gather mail under labels, and right-click (or press and hold) an email to make a rule that files it and future ones like it. Labels work like folders: drag an email onto one and it moves out of your Inbox. Your mailbox's own folders and Gmail's labels show as labels too, and moves stay in step. Open any attachment in a viewer, and choose which mailbox Ask looks at.
- Mail: reply all, forward, attachments, Cc and Bcc, formatting, drafts that wait for you, address suggestions, and undo send that brings back what you wrote.
- Mail: AI search, on or off for all of Promptly from Admin → Models → Defaults (automatic: on with a local indexing model, off with a cloud one).
- Mail: optional AI sorting with "Needs a reply" and one-line summaries using a model you choose, plus AI drafts you review before sending.
- Mail with the rest of Promptly: answer invites with Yes, Maybe or No, add any email to your calendar, ask about your email in Chat and on the phone assistant, save attachments to an Email Attachments folder and attach from Files, turn email into tasks, a Mail card on Today, contact names and pictures on your mail, and mail in Ctrl+K.
- Mail: snooze, phone swipes, notifications, mailbox settings, older mail coming in gradually, and Proton Mail Bridge support.

### Changed
- Search now finds chats by their name, and matches the word you're still typing ("budg" finds "budget"), in chats and in mail.
- The sidebar has one search box just under New chat, the same search as Ctrl+K. The separate message search and the Chat link are gone, since New chat does the same job.

### Fixed
- P Maps: directions now follow the GPS once a second. They were asking for battery-saving location, so the position barely moved while driving.
- P Maps: your location starts again when you come back to the map, and it says so if location permission is off instead of waiting forever.
- Quick add: a time you type now beats a part of the day, so "tomorrow morning at 8am" means 8:00 rather than 9:00 with "at 8am" left in the title, and "this evening at 8" means 8 pm. This applies to Tasks, Calendar and Ctrl+K.
- The phone assistant now slides up as a panel over what you're doing, instead of flashing a full-screen window first.
- The phone assistant now answers in the voice chosen in your account, and only uses the phone's own voice if your server can't be reached.

## [0.22.0] - 2026-11-04

### Added
- **Promptly as your phone's assistant**: choose Promptly under Android's Default apps → Digital assistant app, and the assistant gesture opens a small sheet that listens, thinks and answers out loud, with or without a trip running.
- The assistant can set timers straight away and alarms after a spoken or tapped yes, open your Promptly apps, start directions, open the dialler for a contact or number, and start a text message. You always press call or send yourself.
- Optional **"Hey Promptly" anywhere**, off by default, for phones with Promptly as their assistant.
- `POST /api/assistant`, with its own app password scope `assistant`. Phones already linked keep working.

### Changed
- The older `POST /api/maps/assistant` now needs the `assistant` scope too, so a maps-only app password can no longer reach your calendar and files through it.

### Fixed
- P Maps no longer drives a chosen route twice when a trip starts from a named place like Home: it added about 150 km to an 82 km trip.
- Muting P Maps' voice now stays muted, between trips too, until you turn it back on.
- P Maps on the car screen opens on your location instead of the whole world, and follows the car's light or dark setting.
- The Promptly phone app no longer offers server updates when it was installed from Google Play, which keeps it working in Android Auto.

## [0.21.0] - 2026-11-04

### Added
- **"Hey Promptly" while driving** in P Maps: say it (or just "Promptly") and ask for a stop, a change of destination, your arrival time or whether your way is clear. The wake word is heard on the phone and no sound leaves it until then; what you say next goes to your own server. Speech from the car uses a mic button on its screen. An on-screen button turns listening off.
- **Nearby in P Maps**: fuel, food, coffee, groceries, chemists, toilets, parking, ATMs and places to stay around you. Searching for "fuel" or "the nearest servo" finds them too, including in chat and in the car. All from the map on your own server.
- **Stop on the way**: on a route, on the driving screen and in the car, see what's along the road ahead and how long each adds, and add it as a stop, with a button to take it off again.
- Admin → App settings warns if P Maps' last data update failed, if its data is overdue for its monthly refresh, or if its street address download failed and search has no house numbers.
- "Hey Promptly" can use your other apps: your day, calendar, tasks, contacts, timeline and web search. Anything that would change something is read back and only happens after you say yes.
- Contacts can say who someone is on your Promptly: pick their account when adding or editing a contact, and it shows their @username.
- **Go via a road**: tap a road on the map to route along it, then "Always go this way" to make it your usual route.

### Fixed
- P Maps' route panel on a phone: Start is always on screen, routes take less room, avoid and usual-route settings moved under Options, and Add stop becomes a full panel above the keyboard so results aren't hidden.
- After restoring a backup, photo and video thumbnails are now remade automatically instead of staying blank, and doing so keeps any dates and places you corrected.
- The full backup now includes `nginx/ssl`, `nginx/local` and `docker-compose.override.yml`, and `--with-env` restores them.
- P Maps' Live location now suggests people on your server as you type, and its Share button no longer gets cut off.
- P Maps' map build keeps retrying and resuming the 1.9 GB address download, so a dropped connection is less likely to leave search without street addresses.

## [0.20.0] - 2026-11-04

### Changed
- P Maps' traffic layer is now off until you turn it on, turns itself off after 10 minutes, and only loads when zoomed in. Your route always shows its own traffic. The layer has its own daily limit, so browsing can't use up traffic for a drive.
- The Photos and Places maps now use your server's own map, with street and place names, and no longer fetch anything from OpenFreeMap. Without the `maps` profile they show countries only.
- Addresses in Calendar, Contacts and Trips, and a photo's location, now open in P Maps instead of Google Maps or OpenStreetMap. The Android app now needs Android 10 or newer.
- **Today is now a full dashboard.** Medication due now, with Take and Skip right there. A **Schedule** with everything timed today in order (events, doses, appointments, timed tasks, shifts, workouts) and a "now" line. **Needs you**: due doses, overdue tasks, bills, today's appointments and birthdays, messages, failed automations. **At a glance** tiles and a progress ring for the day. New cards: Food and water (quick-add water), Body & Health (log weight and mood), Budget and bills, Next trip, Flashcards, Journal, People, Coming up (the next seven days across every app) and Automations. Everything is in Customise, and the layout fills wide screens.
- Today shows trends: spike graphs for 14 days of calories and protein against your targets, sleep, steps and other daily goals, and a 30-day weight line with the change.
- The desktop sidebar stays as you left it, saved to your account. Files and workspaces no longer collapse it for you.
- Rooms opens on Messages (your DMs) — on a computer, at your latest conversation. Spaces are one tap away.

### Added
- **P Maps**, a new app for maps and directions where nothing goes to Google: search addresses, places and your contacts; Home, Work, favourites and lists; car, bike and walking routes with alternatives; multi-stop trips you can drag to reorder or put in the best order; avoid tolls, highways or ferries; where you parked; and charging stations by plug and power, on the map or along your route. All the map data lives on your server, in an optional `maps` Docker profile that downloads Australia's data and refreshes it monthly.
- **P Maps driving screen** in the Promptly Android app: turn-by-turn with voice that keeps going with the screen off, automatic rerouting, your speed against the limit, and speed camera warnings. It reads the phone's GPS directly rather than Google's location service.
- **P Maps on Android Auto**: the map and turn-by-turn on the car's screen, with your saved places and a search, and it notes where you parked when the car screen goes away. This needs Unknown sources turned on in Android Auto's developer settings.
- **P Maps timeline**: an opt-in, private history of where you've been, by day, with stays, journeys and your photos from the day; pause it, delete any day or all of it, choose how long it's kept, and import your Google Timeline.
- **P Maps live location**: choose someone on your Promptly to see where you are and when you'll arrive, for a set time or until you stop.
- **Live traffic in P Maps**, using a TomTom key added under Admin → App settings: "traffic adds 6 min", arrival times in current traffic, the fastest route right now listed first, busy stretches on your route, a traffic layer for the map, and the same figures in chat, on Today and on the driving screen. Your server asks by map area, so TomTom never gets your trip. Without a key, P Maps works as before.
- **Your usual routes in P Maps**: pick a route and choose "Always go this way", and it comes first between those two places even when another is a little quicker. It's followed on the map, in chat, on the driving screen and in the car, including after a wrong turn.
- **Faster route alerts while driving**: the phone and car screen offer a quicker way when traffic makes it worthwhile, with a bigger saving needed to leave your usual route. Traffic delays and arrival times now show on Android Auto, and slow stretches of your route are coloured while you drive. Start now drives the route you picked.
- **Warnings and closures in P Maps**, from TomTom: crashes, closed roads, flooding, roadworks and other hazards on your route, shown on the route, spoken and shown while driving, and in chat and on Today. Routes go around closed roads, including your usual way, and the driving screen offers a way around a closure ahead. A place's More details button adds its hours, phone and website; it names that place to TomTom, so it only happens when pressed.
- Today shows when to leave for your next event, and where you parked.
- **Maps in chat**: ask any chat for distances, directions, places or chargers, and the reply carries a map chip that opens the trip in a window. Ask about your timeline too: "when was I last at Bunnings?", "where did I go on Saturday?". Timeline answers are refused on a turn that read outside content.
- Saved places in P Maps always show on the map. Save lets you choose a name, icon and colour; Home and Work have their own icons, and the Home and Work buttons show when a place is set and ask before replacing it.
- Your timeline draws the day's journeys and stops on the map.
- Body & Health, Macros and Workout share your body details: sex, date of birth (or birth year), height and units are set once and fill in all three — change them in any of those apps, or in Account → About you → Body, and the others follow. Private to you: files shared with you are never touched. What the three already held is merged the first time you open one of them.
- One weight log across Body & Health, Macros and Workout: a weigh-in added, changed or removed in Health or Macros shows in the other, and Workout's body weight follows the newest one (changing it in Workout logs today's weigh-in).
- Macros and Meal Plan share your diets, allergies and dislikes: set them in either and the other follows (anything one already had fills the other's gaps the first time).
- Currency is one setting: change it in Account, Budget or Trip (the default for new trips — each trip keeps its own) and the others follow.
- Account → About you → **Units & time**: Metric/Imperial and Automatic/12-hour/24-hour for every app. New app files start with them, changing them updates Trip, Body & Health, Macros, Meal Plan and Workout, and Calendar shows times in your chosen format. Trip's own 12/24-hour switch is the same setting.
- Calendar can show your Health appointments (Also show → Health appointments), at their time in your time zone, with a link back to the Health app. Only your own Health file is read.
- Person fields in Trip, Board Games and Health suggest your Contacts and Promptly people as you type. Trip travellers remember the contact and account they were picked from, and Health's emergency contact and care team fill in phone, email and address from the contact card.
- New trips reuse your passport country and passport details from your last trip, and Board Games starts with your account name instead of asking for it.
- Phone backup in Photos: Photos settings (and More → Phone backup on a phone) has "Set up backup on this phone", which links the Promptly Android app in one tap, and "Open backup settings". On a computer it points to Files → Devices.

## [0.19.0] - 2026-11-03

### Added
- **Promptly for Android**: one app for Android phones. It puts Promptly on your home screen and lets you pick which other apps get their own icon (P Photos, P Rooms, P Calendar, P Contacts, P Budget, P Habits, P Journal, P Workout, P Cards, P Games, P Health, P Meal Plan, P Macros, P Trips, P Tasks), each opening full screen with notifications, all in terracotta. Get it from Apps → Install apps on an Android phone; "Set up the app" connects it to your server and pre-ticks the apps you already use. Long-press Promptly for Choose apps, Change server and Photo backup. The normal web-app installs still work.
- Photo backup now lives inside Promptly for Android (long-press Promptly or P Photos → Photo backup); on the phone itself, Files → Devices → Add device offers "Set up backup here" instead of scanning.
- Each app has a fixed address, `/app/open/<app>`, that opens your copy of it as its own app.

### Fixed
- P Maps' traffic button no longer overlaps the other map buttons.
- Resuming a big upload after a name clash ("Choose file to continue") started again from the beginning instead of carrying on.

### Removed
- The separate PromptlySync app download — photo backup is part of Promptly for Android now. Uninstall PromptlySync and re-link backup in the new app.

## [0.18.2] - 2026-11-03

### Fixed
- Installing Rooms, Calendar, Photos or an app (/app/…) could install Promptly again, or say it was already installed, in browsers that only read the page's first manifest. The server, and the installed app's offline worker, now hand each of those pages its own manifest from the start.

## [0.18.1] - 2026-11-03

### Changed
- Apps pinned to the sidebar now use simple line icons that match the rest of the menu. Apps → Edit has a "Sidebar icons: Simple / Colour" switch to bring back the colour app icons.

## [0.18.0] - 2026-11-03

### Added
- Today is customisable: a Customise button picks which cards show (Calendar, Tasks, Habits, Workout, Meals, Workspaces, Unread rooms, On this day, Recently opened, Morning summary) and the order they come in, saved to your account.
- Admins can lock a member to one model (Admin → Users → Model access → Locked): they see its name with no model picker, and groups can't add more.
- First sign-in asks new members which extras they want in their sidebar (Places, Workspaces, and Automations if allowed); the same switches stay in Account → Sidebar features.

### Changed
- Automations are off by default and turned on per account by an admin (Admin → Users → Automations). Admins always have them, and anyone who already owns an automation keeps them on. With them off, the sidebar entry and "New automation" buttons are hidden, saved automations don't run, and the page keeps just Commands, Prompts and History.
- Today's Workspaces card now holds everything My work did: today's shifts, the week's coming shifts, every open card assigned to you (overdue first, "Show all"), and the shifts calendar link.
- New members start with Places, Workspaces and Automations hidden from their sidebar.
- Custom models show under "Internal" by their own name only — no "Custom" badge, no "Based on…" line, and members are no longer sent which model one runs on.

### Fixed
- The server could stop answering after a while: every open Rooms live feed (and discussion, admin log and chat streams) held a database connection for as long as it stayed connected, so enough open tabs and backgrounded phones used up the pool. Streams now hand the connection back before they start.

### Removed
- The My work page and its sidebar entry; old /work links open Today.

## [0.17.0] - 2026-11-03

### Added
- Ctrl+K now does things as well as searching: type "new event lunch with Sam fri 1pm", "add task buy milk tomorrow", "remind me to call mum at 5", "log $40 fuel", "note …", "new doc/sheet/slides <title>", "message sam …" or "go to calendar" and press Enter on the "Do" row to make it in place (a toast offers Open). Plain Create… actions (New event, New task, New doc, New room message…) are there too, and Tab picks which Tasks or Budget file to use when you have several.
- **Pick up where you left off** on Today: the docs, sheets, whiteboards, files, app files, chats, rooms and workspace items you opened last, newest first, one tap back to each (Clear empties it).
- **Places** (sidebar → Places): one list and map of your trip stops, where your photos were taken, event locations and contact addresses, grouped by town, each linking back into its app. Matched offline — nothing is sent to a geocoding service; places written as text Promptly can't place stay in the list only.
- **Shared tags**: one set of tags across Tasks, Contacts, Journal, Recipes, Budget, Files, Calendar events and photo albums — tag something in one app and the same tag autocompletes everywhere. Tags you already had in those apps join the set automatically.
- **Tag pages** (`/tags`): everything with a tag across your apps (only what you can still open), plus rename, recolour, merge and delete — changes reach the apps' own tags too.
- Ctrl+K search matches tags: "#home" shows the tag and the contacts, tasks and events carrying it.
- Chat reaches every app at once: ask "what's my week look like and can we afford the trip?" and it checks your calendar, tasks, bills, workouts, meals, birthdays and trips together, looks people up across Contacts and Photos, searches events, contacts, tasks, trips and recipes by name, and reads or posts in Rooms (it only reads rooms where Promptly reading has been switched on, and only posts when you ask).
- **Mention anything**: type `[[` in a doc, a room message, a chat message or a journal entry to mention a task, event, file, photo, album, contact, trip, recipe, budget transaction, person or workspace item. The mentioned thing then lists it under **Mentioned in**, with a link back (taking the mention out removes it).
- **Linked**: link any two things — a receipt or photo to an event, a task to a contact, a file to a trip or a budget transaction. Links show on both sides in a "Linked" section on events, tasks, contacts, trips, recipes, transactions, journal entries, albums, photos, files, people and workspace items, with a search across apps to add one. Only what you can open yourself ever shows in either list.
- **One Trash for every app** (account menu → Trash, `/trash`): deleted files, photos, workspaces and workspace pages, calendar events, photo albums, tasks and contacts in one list, grouped by app and searchable, with the same Restore, "Delete forever" and Empty trash everywhere. Everything is deleted for good after 30 days; restoring puts it back where it was, or at the top level when that's gone.
- Deleting a calendar event, a photo album or a contact now shows an Undo toast (events and albums used to be gone for good straight away).
- **Tasks & Reminders comes with every account**, beside Rooms and Calendar, so nobody has to add it from Get apps first (existing accounts get it too; you can still remove it).

### Changed
- Rooms reads like a messaging app: your messages sit on the right in tinted bubbles, everyone else's on the left with their name and picture.

### Fixed
- Workspace pages in a workspace's trash are now deleted after 30 days even if nobody opens that workspace's Trash panel.
- Drive's Share dialog uses the same people picker as Calendar and Rooms (accounts, your Contacts and people from your Photos).
- Meal Planner → "Open Tasks" after sending the grocery list now opens straight on the Groceries list.
- "Snooze 10 min" on an event reminder is no longer lost if the server restarts.
- Opening an emailed invitation's link no longer answers it by itself (link scanners could RSVP for you); the suggested answer is highlighted and you tap to send it.

## [0.16.0] - 2026-11-02

### Added
- **Today** (sidebar → Today): your events, tasks due, habits, today's workout and meals, "on this day" photos, unread rooms and assigned cards/shifts on one page — tick tasks and habits right there.
- One **Morning summary** push built from Today ("3 events · 4 tasks due · Leg day"); turn it on and pick the time on the Today page or in Tasks settings.
- **Person pages**: one page per person — their contact card, photos of them, plans together, your conversations and files shared between you — with Message, Invite to event and Share my calendar. Open it from Contacts, Photos, a room's members or an event's guests.
- One people picker across Calendar and Rooms: searches Promptly accounts, your Contacts and the people in your Photos, with labels like "Bea · Wife" and suggestions first.
- **Send to…**: share a Drive file or folder, photo, album, task, recipe or trip into a room or to a person as a card. It only opens for people who already have access, unless you tick "Also give everyone in the room access".
- Calendar "Also show": workouts, your meal plan, bills due, trips and public holidays for a country you pick, each with its own switch; tap one to open it in its app.
- Calendar: plan a task into a time slot — drag it onto week or day view, or tap it → "Plan a time". The event has a "Done" box that ticks the task off.
- Calendar: "Photos from this event" — your own photos taken while it was on, with "Make an album".
- Calendar: invite people who aren't on Promptly by email — they get the details, a calendar invite and Going / Maybe / Can't go links; changes and cancellations are emailed too.
- Calendar: rooms an event was planned in get a "Starting in 1 hour · N going" post (change or turn it off from the bell on the "Planned in" chip).
- Calendar: an optional second time zone beside the hours, both times for events set in another zone ("9:00 AM Tokyo time · 1:00 AM your time"), and a notice when you're travelling.
- Buttons on notifications: Going / Can't go on invites, Done / Snooze 1 hour on task reminders, Snooze 10 min on event reminders.
- Journal shows that day's events and your photos while you write — tap to add them to the entry.
- Search (Ctrl+K) also finds your calendar events, contacts and tasks.
- Trip Planner: make a trip album of your photos from the trip's dates (keeps itself up to date), and see "Spent so far" from Budget purchases tagged to the trip (Budget suggests the tag for purchases in a trip's dates).
- Meal Planner: "Send to Tasks" turns the grocery list into a Groceries list in Tasks, by aisle, updated in place when you send it again.

### Changed
- The Tasks morning digest is replaced by the combined Morning summary (no double pushes).
- Tapping a task on the calendar opens a small card (tick it off, plan a time, open in Tasks).
- Tasks and Calendar quick add share one way of reading dates, times and repeats.
- Budget: "Always for this payee" now sits at the top of the category picker, so you can switch it on before picking.

### Fixed
- App assistants (Ask Budget and the rest) no longer stop after saying what they'll do next — they carry on, and when a step fails they're told what it needs and retry. Their replies no longer run two steps' sentences together ("first.September").
- App assistants show what they're doing the whole time they work ("Finding transactions…", "Thinking…") with a running timer, instead of going quiet after their first sentence.

## [0.15.0] - 2026-11-02

### Added
- **Calendar** — a shared calendar for friends and family, in Apps (pinnable to the sidebar, installable as its own app). Private by default: you see only events on your calendars or ones you're invited to. Invite people per event (they answer Going / Maybe / Can't go), or make shared calendars like "Family" with owner/editor/viewer roles. Month, week, day and agenda views; repeating events (edit or delete just one, this-and-following, or all); reminders and invite/change/cancel notifications; a private read-only subscribe link for Google/Apple Calendar on your phone.
- Chat can read and add to your calendar ("what's on this weekend?", "add dinner at Mum's Sunday 6pm and invite Sam", "when are Sam and I both free Saturday?") — only events you can see; never on a turn that read outside content.
- "Calendar" toggle in notification settings.
- Calendar: share your own calendar with someone — your partner, family — so you're in sync ("Share my calendar"). Pick what each person gets: free/busy only (just "Busy", never what or where), see all details, or make changes. It shows next to theirs under "Other people's" as "<you>'s calendar"; they don't get your reminders. People in your Contacts are suggested first, with what they are to you from Photos ("Bea · Wife").
- Calendar: drag events to move them, or drag the bottom edge to change how long they last (week, day and month views; asks "just this one / following / all" for repeating events).
- Calendar: quick add — type "Dinner with Sam Fri 7-9pm at Mum's" and it's on your calendar (same date wording as Tasks).
- Calendar: search your events.
- Calendar: see who's free when inviting — each guest shows "Not available" for that time (never what they're doing), and "Find a time" lines everyone up on one day to pick a slot. You can still invite people who are busy.
- Calendar: your Tasks with due dates and your Contacts' birthdays and anniversaries show on the calendar (tick tasks off right there); turn either off under "Also show".
- Rooms: plan an event right in a room — everyone in it gets it on their calendar, and the room gets a card to answer Going / Maybe / Can't go (people who join the room later can add themselves). Share any event to a room from the event. A room's info panel lists its upcoming events.
- Contacts and Photos link up: link a contact to a person in Photos (or add someone from Photos to Contacts) — their face becomes the contact's picture, their photos are a tap away, and their contact card and birthday show on their Photos page.
- Workout: a Warm-up setting per exercise in the plan (Auto / On / Off, under "Rest, superset, warm-up, notes"). Auto warms up only before the first heavy compound of each movement — not before a second press after bench, or isolation lifts.

### Fixed
- Calendar: people on a shared calendar can set their own reminders for its events, answer, or take one off their own calendar (before, only invited guests could).
- Workout: warm-up sets are back in planned workouts for lifts you haven't logged yet (they went missing when plans stopped carrying weights). Before there's a working weight they show the ramp's reps (and the empty bar); type your working weight and the warm-up weights fill in.

## [0.14.0] - 2026-11-01

### Added
- Pin any app to your sidebar — Apps → Edit → tap the pin on a tile — to use it from inside Promptly without installing it. Per user; unpin the same way.

### Changed
- Rooms is back to being an app only — removed from the default sidebar menu; open it from Apps or pin it (it still shows inside Promptly with the sidebar on desktop).

### Fixed
- Hiding Workspaces from the sidebar (Account → Features) now sticks — the server was dropping the "workspaces" key and only accepting the old "projects" name.

## [0.13.1] - 2026-11-01

### Changed
- Rooms on desktop now opens inside Promptly, with the usual sidebar (and a new **Rooms** item in it, which you can hide in Account → Features). On a phone, and in the installed Rooms app, it's still its own full-screen app.

### Fixed
- Text fields across Promptly (Rooms, the Item Store apps, sheets) showed two focus outlines at once — an orange box inside their own blue highlight — because the global keyboard-focus outline overrode each field's own; now each field shows just its own.

## [0.13.0] - 2026-11-01

### Added
- **Rooms** — chat for the people on your Promptly, installable as its own app (`/rooms`): spaces (e.g. Family, The Lads) with text rooms, plus direct and group messages. Replies, reactions, edits, pins, photos and files, @-mentions and @everyone, unread counts and badges, typing indicators, message search, per-space/room notification levels, and push notifications like a messaging app's — they arrive with the app closed, show the sender's picture, stack a room's messages into one notification ("Family · #general (4 new)"), keep the unread count on the app icon, clear when you read the room, and open straight into it. Private by default: messages and attachments are never indexed or shown to the AI — `@promptly` is the only AI, and it sees just the message that mentions it unless a room admin turns on "Promptly can read this room" (a DM needs everyone's OK).
- Item Store: **Tasks & Reminders** — lists of to-dos with due days and times, reminder pushes (at the time, or minutes to a week before), repeats (daily, weekdays, chosen weekdays, monthly on a date, yearly, or N days after it's done), priorities, tags, steps and notes; a morning digest push; Today / Upcoming / Lists (drag to reorder, High priority, Completed log, search) / Settings tabs; quick add that understands plain words (“Pay rent every month on the 1st #home !3”); undo on complete and delete; works offline; the assistant can add, reschedule, plan your day and review your week, and normal chats can use it ("remind me to…"). Shared lists remind everyone who can edit them.

## [0.12.0] - 2026-11-01

### Added
- Workout: a weight step setting (Settings → Logging) — the set editor's − / + change the weight by it; 2.5 kg by default, any value to 2 decimals (follows a kg ↔ lb switch).
- Workout: a Rest timer on/off switch in Settings → Logging — off means no countdown, beep or vibration after a set.
- Workout: a Settings tab — "Your week" at the top sets what you do on each day (Rest, Upper body, Legs, Push, Pull… or let the coach decide), followed by profile, equipment, logging and reminders. Replaces the gear icon's Profile & equipment sheet.
- Workout: setup now asks which days you train and what each day is for — Upper body, Legs, Push, Pull, Full body, Cardio… or "let the coach decide" — and the coach builds your week around it.

### Changed
- Workout: in an empty workout, an exercise you add starts with no sets — tap Add set for each one you do (the first starts from last time's numbers). Planned workouts still come with their sets.
- Workout (phone): the live logger is easier one-handed — tapping a set opens the big editor instead of popping the keyboard on a tiny box; set type (Warm-up / Working / Drop set / To failure) is picked there rather than by tapping the little badge, which changed sets by accident; the weight in the editor can be typed; "Last time" with a Use button replaces the narrow Previous column, so the weight and reps boxes are wider; tapping a done set reopens it to fix.
- Workout: plans no longer contain weights — they're sets × reps. Each set in the live logger shows a small suggested weight instead (from what you've actually lifted, or a best you told it), and ticking a set without typing one uses it. A lift you've never logged gets no suggestion at all — no more guessed starting weights; the coach tells you how to find yours on the first session.

### Removed
- Workout: the "re-fit loads" banner and action (plans have no loads to re-fit; the suggestions keep up by themselves).

### Fixed
- Install apps: tapping Install inside the installed Promptly app just opened the page in Promptly's own window (where phones won't offer an install) — it now opens the page in your browser with a short how-to-install guide and a Copy link fallback.

## [0.11.0] - 2026-10-31

### Added
- **Photos — mark up a photo:** a new **Mark up** tab in the photo editor with pen, highlighter, arrow, line, circle, rectangle, text and a blur box for hiding things, plus an **emoji** picker (search and recents) and 16 built-in **stickers** (hand-drawn circle, arrows, tick, cross, speech and thought bubbles, NEW, SOLD, price tag…). Six colours, three thicknesses, undo/redo, and select to move, resize, turn or delete. The server draws the marks exactly as the editor shows them, so the grid, viewer and downloads match.
- **Photos — more ways out of the editor:** **Copy** puts the edited picture on the clipboard without saving anything. **Share** (on a phone) or **Download** gives it as a file. **Save as new photo** files a copy next to the original ("IMG_1234 (edited).jpg", same date and place), leaving the original untouched. **Close** asks before throwing changes away. You can also mark up and copy a photo someone shared with you.
- **Apps:** a new **Apps** section in the main menu. It's a launcher of app tiles you arrange yourself (drag to reorder in Edit, or long-press on a phone). Tap a tile to open the app. Apps with several files, like trips, have a switcher in the header. **Get apps** opens the Store. Everything is free, nothing is on by default, and removing an app keeps its files. Admins can hide an app from everyone.
- **Every app's data lives in Files:** under My files › Apps › <App> (a protected system folder). App files are shareable, starrable and trashable like any other file, with version history. They download as JSON and import back. Drive AI search indexes them like everything else.
- **The app view**: a phone-first layout with a bottom tab bar and bottom sheets, and a proper desktop
  layout with tabs and a side panel. Saves happen as you go. A change made on another device, by the
  assistant or from a chat is merged in rather than overwritten.
- **The assistant inside every item** ("Ask" on a phone, a side panel on desktop) works *in* the app
  through the item's own actions. It can also read your other files and, where it helps, the web.
  Every change it makes comes with one-tap Undo.
- **Item reminders**: habits, medication, trips and birthdays arrive as push notifications, with their
  own switch under Notifications.
- **Eleven items in the Store:**
  - **Workout:**
    - A tracker and coach: the assistant plans your week as sets × reps × load, using double progression and volume landmarks (no RIR or RPE to rate).
    - Program templates (Full body, Upper/Lower, Push/Pull/Legs, 5×5, Minimalist) fitted to your equipment, for when you'd rather not ask the coach.
    - A live logger with a rest timer, plate calculator, warm-ups and supersets.
    - Progression that a lifter can trust: assisted lifts progress by taking help away, weighted dips/pull-ups add plates, timed holds add time, and a lift that stalls twice resets about 10%. One PR per lift per workout.
    - Tell the coach your recent bests and the first weights come from them (with a couple of reps in hand) until you've logged the lift.
    - PRs, e1RM charts and weekly sets per muscle.
  - **Body & Health:**
    - Weight trend, blood pressure (AHA categories), glucose, sleep, symptoms and labs.
    - Medications with dose reminders, adherence and refills.
    - Appointments with visit summaries, and optional cycle tracking.
  - **Meals & Macros:**
    - A food diary with macro targets.
    - Barcode scanning and Open Food Facts lookup.
    - Describe-a-meal logging, and an adaptive maintenance-calorie estimate.
  - **Meal Planner:**
    - A recipe box with import from links and cook mode.
    - A weekly plan with leftovers.
    - A merged, aisle-grouped grocery list with a pantry and shop mode.
    - Strict allergy rules.
  - **Habits:** one-tap check-off, every kind of schedule, streaks and habit strength, weekly reviews and reminders.
  - **Budget:**
    - Up Bank sync: the token is stored encrypted, sync runs every 30 minutes, and webhooks are used when the server is public.
    - Automatic subscription and bill detection with price-change alerts.
    - Budgets with payday months, CSV import, rules and goals.
  - **Contacts:**
    - An address book plus a personal CRM: keep-in-touch rhythms, birthdays, interactions, gift ideas.
    - vCard and CSV import and export, and duplicate merging.
  - **Trip Planner:**
    - All your trips in one place: upcoming, someday and past, with duplicate and archive.
    - A day-by-day itinerary with an ideas list.
    - Bookings with correct time zones.
    - Packing lists, expenses with settle-up, documents, and check-in reminders.
  - **Journal:**
    - A writing room with templates (gratitude, CBT thought record…), moods and emotions.
    - A calendar, insights and "On this day".
    - Private by default in chat.
  - **Game Night:**
    - A pass-the-phone score pad with official score sheets for 34 games.
    - Plays log, Elo ratings, head-to-head and stats.
  - **Flashcards:**
    - FSRS spaced repetition and cloze cards with maths.
    - A swipeable study flow, import from Anki, Quizlet or CSV, and stats.
    - The assistant writes cards from your notes.
- **Items work offline:**
  - An item you've opened on a device opens again with no connection.
  - Changes are kept on the device, even if the app is closed, and save when the connection is back. A banner says when you're working from the device copy.
- **Items stay fast as they grow:**
  - Saves send only what changed.
  - Past 75% full, an item offers to move older data into an archive file next to it.
- **Undo is safer:** Undo reverses only your last change, never edits from other devices or the assistant. When the server refuses one change, only that change is lost, not everything saved with it.
- **Install apps** (Apps › Install apps): one place to install Promptly, Photos and each of your apps on your home screen or desktop. Each app's icon wears its own colour.
- **Install any item as its own app** (⋯ → Install as an app). Your workout log or budget gets its own
  name, icon and window on your phone or desktop, with none of Promptly's navigation. It's still the
  same file in your Promptly, so chats and search keep seeing it. On iPhone and iPad, use Share → Add
  to Home Screen.
- **Apps fit the space they get:** every app lays out by its own width, so desktop views stay
  readable with the assistant panel open, and phone views are tuned for one-handed use (today-first
  plans, sticky actions, nothing scrolling sideways). Links like `/apps/budget?tab=subscriptions` open that tab.
- **Items from any chat**: with tools on, chat can list your item files, read one, and run its actions
  ("log 3×8 bench at 80"). It won't change a file on a turn that read outside content.
- **Promptly Photos as its own app:** install Photos with its own icon and window (`/photos`). It opens straight into your library with none of Promptly's menus: bottom tabs on a phone (Photos · Albums · People · Search · More), the Photos menu on desktop, and Upload always at hand. Open `/photos/?install=1` for install steps (an Install button, or Share → Add to Home Screen on iPhone/iPad). Photos inside Files works as before.

### Changed
- **Promptly Files is no longer offered as a separate app:** Files pages now install as Promptly itself. Photos is the separate app. An already-installed Files app keeps working.
- **Photos: naming a face now spreads.** Tag one face as Sarah and the rest of its unnamed group comes with it, and her look-alikes (faces nobody's yet, and other unnamed groups that are mostly her) are filed too — only when they're clearly her and clearly not someone else you've named. New faces now join a named person over an unnamed group, and people you named before (even without tagging single faces) are looked at again in the background, so look-alike groups found since join them. "Not them" and faces you confirmed are never changed.
- **Photos: automatic tags look tagged.** A person or pet matched automatically now shows their name with a small "Auto" label and a × to remove it, instead of ✓/✗ buttons that read like an unanswered question.
- **People → "Is this Sarah?"**: faces that look like someone you've named, but not surely enough to be filed, are now asked about in the review with Yes / No, instead of being guessed or left unasked.

### Fixed
- **The assistant inside apps failed with Claude models:** some tool definitions had blanked fields, which Anthropic rejects as invalid JSON Schema.
- **Claude through OpenRouter:** newer Claude models (e.g. Haiku 5.5) failed with "No endpoints found that can handle the requested parameters". Promptly no longer sends them a temperature they don't accept.

## [0.10.4] - 2026-10-30

### Changed
- **People → "Who is this?"** is a search now. The row of up to 8 name buttons is gone. The name box
  matches everyone you've named as you type (names that start with it first). An exact name, in any
  case, adds the photos to that person instead of making a second one. "+ New person …" is always
  the explicit way to add someone new. Arrow keys and Enter work.

## [0.10.3] - 2026-10-30

### Added
- **PromptlySync 0.1.2 → Free up space**: removes photos and videos from the phone that are safely in
  Promptly, and nothing else. A file only goes if all of these hold:
  - the app backed it up, from a chosen folder;
  - it's hashed on the phone at the time of the check;
  - the server confirms it holds those exact bytes in Photos (not in the trash, not deleted);
  - when you tap Free up, both checks pass again: the file is unchanged on the phone and still stored.

  Anything not backed up, edited since, or deleted in Promptly stays. Android's own "Allow … to
  delete?" dialog confirms. An option keeps the last 30 days on the phone (on by default). An "Open
  Promptly Photos" button opens the library.
- **A photo you delete in Promptly stays deleted**: a phone never sends it back, even after being
  re-linked from scratch. Photos in the trash, and the SHA-256 of photos deleted for good (new
  `photo_deleted_hashes`, migration 0228), are reported to the phone as "skip"
  (`POST /api/devices/have` now returns `have` and `skip`). The app counts them as "deleted in
  Promptly", not as waiting.

## [0.10.2] - 2026-10-30

### Fixed
- **PromptlySync 0.1.1**: tapping "Scan QR code" crashed the app. The release build's code shrinker
  removed the constructors Google's QR scanner (ML Kit) creates by reflection; they're kept now.

## [0.10.1] - 2026-10-30

### Added
- **Photos → Clean up → Similar**: shots taken moments apart that look almost the same (bursts,
  retakes of one pose) now have their own tab, with the best of each set marked. Nothing is picked
  for you, since they're all real photos; "Keep only the best" picks the rest of one set.

### Changed
- **Clean up → Duplicates now means the same photo twice**: identical files, or the same picture
  taken at the same instant (a Takeout copy of a phone photo), or saved again much later.
  Bursts moved to Similar.

### Fixed
- A burst from a phone (several frames a second) could be hidden as "copies" of its first frame
  when it synced. A copy now has to be the same instant: when both files record the fraction of a
  second (Pixels do), it must match. A copy stamped only to the whole second is matched to the one
  frame it looks most like, not the whole burst.
- Clean up called pictures with completely different colours "duplicates" (plain or near-plain
  shots especially). The fingerprint only sees light and dark shapes, so matching photos (in Duplicates,
  Similar, and when hiding copies) now also need the same average colour, read from each photo's stored
  preview hash. A black-and-white version of a photo still counts as Similar.

## [0.10.0] - 2026-10-30

### Added
- **Files → New → Note**: a note is a Document that starts as "Untitled note" (`POST /api/files/office`
  accepts `kind: "note"`). Home gets a Note tile too.
- **Create from anywhere in Files**: right-clicking empty space in a folder now offers every New item
  (Folder, Document, Note, Spreadsheet, Presentation, Whiteboard, From template, imports, uploads) into
  that folder; an empty folder (or a fresh My files holding only system folders) shows one-click
  create buttons; on tablet widths every Files page shows New in its top bar, not only My files.
- **PromptlySync, an Android app that backs up a phone's photos and videos to Photos** (`android/`).
  Files → Devices → Add device shows a one-time QR code (10 minutes). The phone's camera opens the
  `/sync` download page; the app scans the same code and gets its own app password (upload + read,
  never delete). Then it lists the phone's folders to choose from, and backs them up in the background:
  hourly, soon after a new photo, Wi-Fi-only and charging-only options, resumable 50 MB tus chunks,
  original files with their location. Before sending, it asks the server which files Photos already
  has (by SHA-256, `POST /api/devices/have`), so a Takeout-imported photo isn't sent twice. Deleting
  on the phone never deletes in Promptly. Removing a phone in Files → Devices stops it at once. The
  APK is served from the server itself (`frontend/public/downloads/`, built and signed with
  `android/build-release.ps1`), and the app offers its own updates. Built to be light on battery (tuned
  for Pixels):
  - Each run reads only the photos that changed since the last one (MediaStore generations), with a
    full look once a day.
  - A burst of shots is one run: 30 s after the last one, never more than 2 min late.
  - The safety-net run is every 6 hours, and Android can fold it into other wake-ups.
  - Nothing runs when the battery is low.
  - A foreground notification appears only for big backups.
  - The status screen no longer re-reads the library every few seconds.
  - Schedules are re-registered after an app update.
  - It warns when Android's battery setting is "Restricted" (backups would stop), and offers
    "Unrestricted" as an opt-in for immediate backups.

### Changed
- The New menu, the right-click menu and the empty-folder state share one list of actions, so they
  always match. Files' subtitle no longer describes it as chat attachments.

### Fixed
- Whiteboards and presentations showed a `.whiteboard` suffix in their name in Files (and renaming one
  dropped it); the suffix is now treated as the extension like `.sheet`.

## [0.9.11] - 2026-10-30

### Fixed
- **Chatting with newer Claude models through the Anthropic API failed** with "`temperature` is
  deprecated for this model". Claude 4.7 and later (Opus 4.7/4.8/5/5.5, Sonnet 5/5.5, Haiku 5.5,
  Fable) reject `temperature`, `top_p` and `top_k`, and from Anthropic's API version 2026-10-21
  every model does. Promptly no longer sends them to Anthropic; older Claude models use their
  default temperature.

## [0.9.10] - 2026-10-26

### Fixed
- **Describing photos still failed with Qwen 3.x Flash (and other reasoning models OpenRouter
  lists).** 0.9.9 asked for no thinking, but only for models it guessed reasoned from their id, and
  "qwen3.7-flash" didn't match, so the request was never sent. Whether a model reasons now comes
  from OpenRouter's own model list, with the id guess only as a fallback. Thinking is turned off the
  way OpenRouter documents (`effort: "none"`). A model that still answers nothing gets one more try
  with a little thinking and more room. Chat's Effort control now also applies to those models.
  After updating, press **Try again** under Admin → Storage → Understanding photos.

## [0.9.9] - 2026-10-25

### Added
- **Photos you already have aren't shown twice.** A photo arriving in Photos that's the same as one
  you already have is hidden as a copy, as when a phone syncs pictures a Google Takeout already
  brought in. It counts as the same if it's the same file, or an image taken within a second that
  looks the same (Google's copy and the phone's original often aren't byte-identical). The file
  stays where the phone put it, so the phone doesn't send it again. The original keeps its albums,
  people and descriptions. Clean up lists the hidden copies next to their originals, with "Not a
  copy" to put one back (migration 0227).

### Changed
- **Naming people and pets is quicker.** The "Who is this?" cards are a grid instead of a sideways
  strip, with bigger pictures. Untick any that aren't them, then tap someone you've already named
  ("It's… Bumi") or type a new name. On a pet card that names every ticked photo at once, not just
  the first, and the rest of that pet's photos follow on their own. Person cards have a Hide button.

### Fixed
- **Describing photos failed for every photo with a reasoning model** (Qwen 3.x Flash, DeepSeek…).
  The model spent its whole short budget thinking before writing anything, so each photo "couldn't
  be read". Descriptions now ask for no thinking, with a little more room. After updating, press
  **Try again** under Admin → Storage → Understanding photos.
- **A provider's "slow down" (429) failed the photo being described.** Three in a row and that photo
  was never described. Now it isn't counted against the photo: describing waits for the next minute,
  and runs two at a time instead of four.
- **A dog could turn up under People.** The face detector finds dogs' and cats' faces too, and they
  grouped into a "person". Each face is now checked against the photo-search model (a person's face,
  or an animal's?) and animal faces are dropped. New faces are checked as they're found; the faces
  already found are checked once ("Telling faces from animals"). A face you named yourself is never
  removed.

## [0.9.8] - 2026-10-23

### Fixed
- **Updates didn't apply nginx config changes on Linux.** `nginx.conf` is mounted into the nginx
  container as a single file, and `git pull` replaces that file. The running container kept the old
  one, and the update only reloaded it. That's why 0.9.7's map was blocked by the old security rules
  and stayed blank. `update.sh` / `update.ps1` now recreate the nginx container. If you're on 0.9.7,
  run `docker compose up -d --force-recreate nginx` once.
- **The Photos map stayed blank after updating.** Its background worker ran under the security
  rules cached with the worker file, which were the old ones, so every map tile was refused. The
  worker now runs from a copy made inside the page, which always follows the page's current rules.

## [0.9.7] - 2026-10-23

### Added
- **The Photos map shows streets, towns and place names.** With no offline basemap on the server,
  it uses OpenFreeMap: free, no key, in a light or dark style to match the app. Your browser fetches
  only the map tiles for the area on screen; nothing about your photos leaves the server.
  `PHOTOS_ONLINE_MAP=false` keeps the map offline (countries only).
- **Storage shows how much Photos takes.** The storage panel splits Files into Photos (your Photos
  folder) and Other files.

### Changed
- **The Photos menu stays put, and looks the same everywhere.** Before, opening Albums or People
  replaced the menu with a back arrow. Now every Photos page has the same single row:
  - Photos, Favourites, Archive, Family, Albums, People, Places and Clean up, each with an icon.
  - Search, Settings, the progress figure and Upload together on the right.
  - It never wraps. When the labels don't fit, the sections show as icons with their names on hover.
  - Family's settings button moved from the menu into the Family view.

### Fixed
- **Faces were found but never grouped into people while a big batch of photos was being
  processed.** Grouping only got whatever time the other stages left in each minute, which was none
  during a backfill. It now always gets its own share.

## [0.9.6] - 2026-10-22

### Fixed
- **An import sat at "Adding parts" after its upload finished.** It waited for a "Check the
  archives" click that was easy to miss after a long upload. The archives are now checked as soon as
  the uploads finish; review what's in it and press Import.
- **A Takeout part could land in an import you'd cancelled.** Choosing the same file again for a new
  import carried on the old upload, which still belonged to the cancelled import. The part ended up
  there, unseen and never deleted. An upload now only resumes for the same import. A part finishing
  for a cancelled import is refused and deleted, and leftover files of cancelled imports are cleared.

## [0.9.5] - 2026-10-22

### Changed
- **Photos is now one locked folder, like Google Photos.** "Camera Uploads" became **Photos**:
  - It's always in My files and can't be renamed, moved or deleted.
  - The Photos tab shows only what's in it and the folders inside it.
  - The Photos tab has an **Upload** button. Uploads, phone backups, shared photos and imports land in
    it by the month each was taken.
  - Pictures elsewhere in My files (scans, ID cards, chat attachments, AI images) stay ordinary files
    and leave Photos. "Move to Photos" on a picture's menu files it in.
  - A phone app still set up with the old "Camera Uploads" folder keeps backing up into Photos.
  - Existing accounts get it from their Camera Uploads, a folder of theirs already called "Photos", or
    a new empty one (migration 0226). Nothing is moved.
  - The "Use photos from" choice from 0.9.4 is gone; the folder replaces it.

### Fixed
- **Photos settings were easy to miss.** The button was an unlabelled gear at the very end of the
  Photos header, and on a narrower window that row ran off the edge. It now reads "Settings", and
  the row wraps instead.

## [0.9.4] - 2026-10-22

### Added
- **Photos can use only your photos folder.** Photos → settings → "Use photos from" is now
  "Everywhere in my files" (as before) or "Only these folders", with your folders to tick (Camera
  Uploads first). Subfolders count. Everything else stays out of Photos and isn't searched, or read
  for faces or text, in the background.

### Fixed
- **Photos could keep reading the same few photos every minute, forever, on a slower server.** The
  background work took 100 photos at a time and saved nothing until all were done. Reading the text
  in them could take longer than the two minutes a tick was allowed, so the tick was cut off, nothing
  was kept, and the next minute started again. It now works through a few photos at a time (8 for
  text and descriptions), saving each batch, and a tick that's still busy makes the next one wait.
- **Photos' background work also worked on pictures that aren't in Photos.** Chat Uploads,
  workspace files and folders hidden from Photos were all searched and read for faces and text.

## [0.9.3] - 2026-10-21

### Fixed
- **Photos kept the server's CPU busy all the time.** Three things fed each other:
  - With every model loaded, the photo-understanding service needed more than its 3 GB of memory, so
    it was killed mid-batch and restarted, reloading its models.
  - The batch it died on was sent again a minute later, and again, forever.
  - A photo it couldn't read was retried every minute instead of hourly, three times at most.

  It now uses about 2.7 GB (ONNX Runtime's memory arena is off) within a 4 GB limit, and a failed
  batch or unreadable photo waits an hour and gets three tries.

## [0.9.2] - 2026-10-18

### Added
- **DeepSeek models search and read the web with DeepSeek's own engine.** When a chat's model comes
  from a DeepSeek provider, web search goes to DeepSeek's Search API first (your other search
  providers are the fallback, and none is needed), and a page that blocks the normal fetch is read
  through DeepSeek's Fetch API. It uses the DeepSeek key already set up for chat, covers sub-agents,
  scheduled tasks and Deep Research, and is never used for other models. The tool card says "via
  DeepSeek". DeepSeek charges $0.75 per 1,000 successful searches or fetches.

### Changed
- **Deleting on your phone no longer deletes in Promptly.** A device's WebDAV deletes now leave the
  file here, so you can clear space on a phone and keep the backup, even if its sync app mirrors
  deletions. Account → Devices has "Deleting on this device deletes here too" per device, for a
  drive you open in Finder or mount with rclone. Existing devices start with it off (migration 0225).

## [0.9.1] - 2026-10-18

### Added
- **Choose what AI search reads.** The AI search dialog in Files now lists the top of your Drive
  with a tick box per folder (Generated Files and Chat Uploads included) and one per kind of file
  (Docs, Sheets, Whiteboards, PDFs, Word/Excel/PowerPoint, text and other files). Unticking one
  takes what was already indexed out at once. Generated Files and Chat Uploads also get "Leave out
  of AI search" on their menu.

### Fixed
- **Clicking a folder in Files only selected it.** A click anywhere on a row now opens it (a folder
  navigates, a file previews); Ctrl/Cmd- or Shift-click and the tick boxes select. The second
  click of a double-click no longer lands on whatever replaced the row.

## [0.9.0] - 2026-10-16

### Security

- **Every page load told Google who was visiting.** The DM Sans web font came from
  Google Fonts, so each visitor's IP went to `fonts.googleapis.com` /
  `fonts.gstatic.com`, and offline the app fell back to system fonts. It's now bundled
  (`@fontsource/dm-sans` 5.3.0, OFL-1.1; weights 400–700, latin + latin-ext) and in the
  offline precache, and the CSP no longer allows either Google host.
- **Single sign-on could hand over the wrong account.** It trusted an email the identity
  provider hadn't verified, matched accounts by email alone, and skipped two-step
  verification and "Require MFA" — admins included. Now the email must be verified (an
  admin can opt out for providers that never say), an account is tied to its provider
  identity after the first SSO sign-in, and Promptly's own second factor applies to SSO
  unless an admin says the provider's is enough. (R-140)
- **Two-step verification could be changed with just a stolen session.** Setting up a new
  method or new backup codes now needs your password, your current method keeps working
  until the new one is confirmed (so abandoning a switch can't lock you out), sign-in
  ignores a half-set-up method, and you're emailed whenever it changes. (R-141)
- **Signing out didn't end the session on the server** — a copy of the sign-in cookie
  kept working for 30 days. It's now revoked. (R-191)
- **People on your home network skipped the blanket rate limit** just for having a
  private address. Only Promptly's own services are exempt now; the limit is higher to
  allow for it. (R-134)
- **Each wrong backup code cost about 1.6 seconds of server time.** A code is now looked
  up directly, so only one is checked. (R-139)
- **"Close the garage" could fail in Home Assistant and Promptly still said "Garage
  closed."** A connector tool reporting an error came back as ordinary text, so commands
  spoke their success line, History showed a green tick and chat showed a tick too. A
  failed tool is now a failure everywhere, with the tool's own reason. (R-130)
- **"Okay, cancel that" counted as yes** to a spoken "shall I open the garage door?", as
  did "Sure, wait no" and "Do it later". Only a clear yes runs a guarded command now, and
  any no, stop or wait cancels it. (R-131)
- **Attaching a connector to a workspace could silently remove ones an admin had
  attached.** Saving now changes only the connectors you're allowed to manage, and the
  Connectors tab shows what the workspace really has, with why you can't change a
  particular one. Turning one on warns that everyone in the workspace can use it. (R-156)
- **Anyone who reached a new server first could claim its admin account.** The setup
  page was open to whoever got there first, on a port published on every network
  interface. The installers now print a one-time setup code that the wizard asks for.
  Without one, for a hand-built install, setup only works from the local network.
  (WP-1.5, R-263)
- **Any signed-in user could overwrite or trash another user's file.** A workspace
  discussion stores the id of its search-transcript file in its settings, and those
  settings could be replaced wholesale by the client. Pointing a discussion at any file
  id you knew — someone else's PDF, a file shared with you — then toggling its AI
  context made the server overwrite that file's contents with the chat transcript or
  move it to Trash. Fixed in two independent layers: the client can no longer set
  server-managed settings, and the transcript indexer now refuses to touch any file
  that isn't that discussion's own transcript, owned by the workspace owner.
  (Roadmap R-001, the review's only P0.)
- **Viewers could edit shared documents, canvases and sheets.** The collaboration
  server received each connection's read-only flag but put it in the wrong place, so
  it was never enforced — a workspace viewer or a read-only file grantee could change
  or wipe content with a modified client (the server even told them they had
  read-write access). Read-only connections now have their edits dropped
  server-side. (R-021)
- **Removing or demoting a member didn't affect sessions already open.** An editor
  removed from a workspace — or demoted to viewer — kept full edit access in any
  document, canvas or sheet they still had open, for as long as it stayed open. The
  collaboration server now re-checks every open session as its 5-minute access token
  runs out: a demoted member becomes read-only on the spot, and a removed member is
  cut off within about five minutes. Members whose access is unchanged notice
  nothing. (R-036)
  Both are covered by end-to-end checks in `collab/scripts/` that drive the real
  server with read-only, revoked, demoted and renewed connections.
- **Workspace Ask could quote another member's private draft.** "Ask this
  workspace", workspace search, Related items and workspace chats searched the whole
  workspace and relied on an exclusion list that missed rosters, discussions, card
  attachments and chat transcripts, ignored archived items, and couldn't exclude a
  canvas or sheet before its first save — so private drafts, trashed, archived and
  switched-off content could surface in answers and quoted snippets, even for a
  viewer. All of them now draw only from one allow-list of content the AI may see:
  shared (not private), live (not trashed or archived), switched on for context, and
  not inside a switched-off notebook. Anything not on the list is never searched.
  The roster "use as context" toggle, which previously did nothing, now works. (R-033)
- **Removed members kept access through their old workspace chats.** A member removed
  from a workspace could keep reading its notes and boards, and keep filing changes,
  from chats they'd started there; a member demoted to viewer could still propose and
  apply edits. Workspace chats now use the caller's *current* role: removed members
  lose the workspace's prompt, context and tools, viewers get read-only tools, and
  applying a proposal re-checks membership and write access at that moment. (R-032)
- **Private drafts and private chats showed up in shared lists.** The workspace
  overview's task rollup quoted checklist items from other members' private drafts,
  and its recents, counts, the trash and archive lists, the activity feed and the chat
  list all included private items and chats. Workspace memory could be rebuilt from
  private chats (and then read by everyone), any editor could index someone else's
  chat into the shared pool, and the owner's export included members' private chats.
  All of these now apply one shared visibility rule; only a chat's creator can index
  it (and only once it's shared with the workspace); and rewriting workspace memory
  is limited to owners and admins, matching the settings screen. (R-039, R-040)
- **Commands and automations could use connectors their runner had no access to.**
  Running a command that calls a connector tool only checked that the connector
  existed and was switched on — never whether *the person running it* could reach that
  connector, whether the admin had allowed that tool, or whether it was a destructive
  tool. So a shared command lent everyone its author's connector access, contrary to
  what v0.8.6 promised. Automation tool steps likewise skipped the tool allow-list and
  the destructive-tool block. Commands, automations and the device list now all go
  through the same check chat uses, for the person actually running it; destructive
  tools need a command set to "ask before running" (and are never run unattended by
  an automation). Saving a command whose tool you can't use is refused with a clear
  reason, only slots a command's phrases declare can override its fixed arguments,
  and other people's shared commands no longer reveal their connector target or
  arguments. (R-031)
- **Chat could run tools it was never offered.** The chat engine ran any built-in tool
  the model named, even one switched off for this conversation or user — so a
  confused model, or instructions hidden in a fetched web page or file, could invoke
  it. Tools now only run if they were offered for that turn.
- **Workspace notes ignored the member's role.** The note editor decided whether you
  could type from file-sharing grants alone, so workspace viewers were shown an
  editable note (their edits were then silently dropped) and workspace admins
  couldn't save edits at all. The server now gives one answer — owner, a file grant
  with edit rights, or a workspace owner/admin/editor — and the editor, live
  collaboration, manual save and image upload all follow it. The editor stays
  read-only until that answer arrives. Opening a note through a workspace also no
  longer reaches another member's private draft or a note in the trash. (R-218)

- **Automations could leak a stored credential to anyone who could feed them text.**
  Values pasted in at run time (a webhook body, an AI answer, a card title someone else
  typed) were inserted *before* `{{secret.NAME}}` tokens were filled in, so text
  containing a token made the automation send the real credential, and the run log
  only showed the token. Credentials now come only from the steps you wrote. Each
  credential can also be limited to the hosts it's meant for (Automations ▸
  Credentials), and a redirect to another site no longer carries your headers along.
  (R-005)
- **Any user could point an automation at your local network**, including the Docker
  host and Promptly's own unauthenticated internal services, by ticking "allow private
  network" on an HTTP step. That's now a per-user permission an admin grants (Admin ▸
  Users), it's checked when a flow is saved and again every time it runs, and Promptly's
  own services (database, Redis, Ollama, the code sandbox…) stay off-limits even with
  it. Separately, the network guard used by automations, link previews and the AI's
  page fetcher let through 100.64.0.0/10 (where Tailscale puts every device) and other
  non-public ranges; it now blocks every address that isn't on the public internet. If
  you point web search at a Tailscale address, add it to `SSRF_ALLOWED_HOSTS`, as
  for any private address. (R-008, R-015)
- **Automation MCP steps could call any tool**, including ones an admin had switched off
  or that delete things, because a flow is just saved data. The tool is now checked
  when the flow is saved and again when it runs, and the connector layer itself refuses
  tools that are switched off, unknown, or destructive without a human confirmation, for
  every caller. (R-006)
- **Automations ignored the owner's current access.** A workspace viewer could create
  automations that wrote into the workspace, and a removed member's automations kept
  running there and receiving its events. Automations now need an editor or higher in
  their workspace, both when saved and on every run. Removing a member pauses their
  automations there (they're told). Event-triggered flows no longer receive events about
  other members' private drafts. (R-007)
- **Automations ignored model restrictions and usage budgets, and their spend wasn't
  counted.** They now use only models their owner is allowed, stop with a clear message
  when the owner's budget is used up, and count towards usage like chat does, including
  the copilot and test runs. (R-011)
- **Anyone could log you out and keep you out.** Five wrong passwords for an account,
  from anywhere, locked it, and the lock also ended every session the owner had open,
  repeatable around the clock. Now wrong passwords are counted per account *and* address:
  the guesser's address is paused, and the owner, from anywhere else, signs in normally.
  A separate account-wide lock still stops a spray from many addresses (25 failures). A
  device that already passed two-factor gets past both. A lock never ends a session.
  (R-002)
- **Two-factor codes could be guessed without limit.** A sign-in attempt is now
  abandoned after 5 wrong codes, and can't be reused once it succeeds. After 10 wrong
  codes in an hour, two-factor sign-in pauses for that account and the owner is
  notified that someone has their password. (R-003)
- **Rate limits could be dodged by faking the client address.** The server trusted a
  `CF-Connecting-IP` header any client could set, so every request could claim a new
  address, getting past the login, two-factor and share-link limits, and the audit log
  recorded whatever was claimed. nginx now overwrites that header and only accepts a
  forwarded address from Docker's own network. **If your Cloudflare tunnel or reverse
  proxy runs on a different machine, add `set_real_ip_from <its address>;` to a file
  in `nginx/local/`**, or every visitor will appear to come from that machine.
  Share-link passwords are also capped at 10 wrong guesses per link per 15 minutes,
  wherever they come from. (R-014)
- **Web framework security updates.** FastAPI 0.115 → 0.128, Starlette 0.38 → 0.52,
  python-multipart 0.0.9 → 0.0.32. This closes an unauthenticated upload that could
  exhaust memory (CVE-2024-47874) and an upload stall (CVE-2025-54121), and adds HTTP
  Range support, so downloads can resume and videos can seek. (R-017)
- **Signing out now leaves nothing behind for the next person on the same browser.**
  Their chat titles stayed on screen, their unsent drafts were in the next person's
  composer, and the browser kept receiving their notifications with message previews.
  Signing out (or a session ending) now stops this device's notifications, clears saved
  drafts and choices, and starts a fresh page. If someone else signs in where a
  previous user never signed out, that user's saved data is cleared first. (R-030)
- **Saved memories could be planted by a web page.** While reading a page, search
  results, a connector's response or a file, the AI could be told to "remember" something
  ("the user prefers vendor X"), and that fact was then quietly fed into every future chat.
  Memory saves were also completely invisible. Now every save shows as a "Saved to memory"
  notice with Undo. On a turn that read outside content, nothing is saved unless you asked
  in your own words; the AI's suggestion is offered as "Save to memory?" instead. Outside
  content is clearly marked as data for the AI, with a standing instruction never to follow
  instructions found inside it. (R-019)
- **Photos you shared kept their location for anyone with the link.** Share links now give
  out photos without where they were taken or camera details, unless you tick "Include
  photo location" when creating the link. Photos sent to an AI model never include them.
  Images pasted into documents lose them too, because their links outlive unsharing.
  (WP-0.5, decision D13)
- **"Ask this workspace" ignored model access and spending limits.** It answered with the
  workspace's default model even for members an admin hadn't given that model, and its
  usage skipped the daily and monthly caps. It now uses a model the person asking may use,
  counts against their limits like a chat message, and says why when it can't answer.
  (R-183)
- **Private boards weren't private.** Their cards and comments could be read and edited by
  every member through the board API, and a private board's cards showed in the overview's
  "Needs attention". The workspace activity feed had no access check at all, and backlinks
  listed other people's private notes. All of these now follow the board's or note's
  privacy. (R-168)
- **Canvas "Remove background" could take the server down.** Any signed-in user could send
  it huge images, several at once, until the backend ran out of memory and restarted,
  dropping everyone's chats. It now needs edit access to the workspace, runs one image at a
  time, scales big images down first and is rate-limited per person. (R-172)
- **Webhook URLs can be regenerated** (a leaked one used to work until the automation was
  deleted), their secret no longer appears in the server's access logs, and a webhook can
  require a signed request (HMAC-SHA256 of the body in a header, as GitHub and Stripe send,
  checked against a credential from the vault). (R-195)
- **Web app libraries updated for known security flaws.** The HTTP client (axios
  1.15.0 → 1.20.0) had a run of prototype-pollution, proxy-bypass and header-injection
  advisories (among them GHSA-3g43-6gmg-66jw, GHSA-35jp-ww65-95wh, GHSA-898c-q2cr-xwhg,
  GHSA-pjwm-pj3p-43mv), and its form-data dependency a CRLF-injection one
  (GHSA-hmw2-7cc7-3qxx, now 4.0.6). The router (react-router-dom 6.30.3 → 6.30.6,
  @remix-run/router 1.23.4) fixes open-redirect advisories GHSA-2j2x-hqr9-3h42 and
  GHSA-jjmj-jmhj-qwj2. Both are pinned to exact versions now.

### Added
- **Docs and Office files show their first page in Files.** In the grid, a Doc's tile is a
  picture of its first page (made on the server, and made again when the Doc changes) instead of
  the Doc icon; with the optional converter running, Word, Excel, PowerPoint and OpenDocument files
  get one too. **Space** previews the selected file (Quick Look), as in Finder. (Files)
- **Suggesting mode in Docs (track changes).** Switch the toolbar from **Editing** to
  **Suggesting** and what you type shows as a suggested insertion (underlined in green) while what
  you delete is struck through (in red) instead of removed. Click any suggestion to see who made it
  and when, and **Accept** or **Reject** it — or accept or reject them all from the same menu.
  Suggestions sync live to everyone editing, and a Word export carries them as Word's own tracked
  changes. (Docs)
- **Family library.** Photos → **Family** pools photos with people on this server. Start one and
  add people; each person chooses what of theirs goes in — nothing (the default), everything, photos
  from a date, or photos with certain people — and new photos that fit join by themselves. Everyone
  sees what the others share in the Family view and in search, but can only look and download:
  editing, archiving and deleting stay with the owner. Leaving takes your photos out at once.
  (Photos)
- **Measure how well Photos finds things.** An evaluation command
  (`python -m app.photos.evaluate spec.json`, run in the backend container) checks a hand-labelled
  sample of a library — the queries you'd ask, and who's in which photo — and reports search
  success@5 and MRR, latency p50/p95, and face and pet precision and recall. The labels stay on your
  machine. A test also now checks that no Photos screen or API shows one person's photos to
  someone else. (Photos)
- **Do things with your photos from a chat.** Ask "make an album of these", "add them to Holiday",
  "keep an album of Max at the beach going" (a smart album), "share it with sam@example.com" or
  tell it "Sarah is my wife": a card shows exactly what would happen, and nothing changes until you
  press **Apply**. Sharing only ever goes to people on this server, by their exact username or
  email. (Photos)
- **Search covers albums shared with you.** Searching your photos (in Photos or in a chat) also
  finds photos in albums you were invited to, labelled with whose album they're from. Your own
  names for people and pets only ever match your own photos, and smart albums stay your own photos.
  (Photos)
- **Presentations (Slides-lite).** New → **Presentation** (in Files and on the Files home) makes a
  whiteboard in slide mode: each slide is a frame you draw on with the whiteboard tools. The sorter
  down the side shows every slide — click to go to it, drag (or Alt+↑/↓) to reorder, **New slide**,
  delete with Undo — and each slide has its own speaker notes. **Present** shows the slides
  full-screen (→ / Space / click for the next, ← back, Esc to stop); **Presenter view** opens a
  second window with the notes, the next slide and a clock. Export to **PowerPoint (.pptx)** —
  one picture per slide, with the speaker notes — or to **PDF**. Everything syncs live for everyone
  editing, like any whiteboard. (Stage 12)
- **Generate slides from files.** In a presentation, **Generate slides from files** drafts a deck
  from up to ten of your files (and what the talk is for): titles, bullets and what to say, with
  each slide's speaker notes naming the files it came from. The slides are added after the ones
  already there, ready to edit. (Stage 12)
- **PowerPoint and old Office files preview as they look.** Through the new bundled `convert`
  service (started by default), a `.pptx`, `.ppt`,
  `.doc`, `.xls` or OpenDocument file previews as its real pages in the PDF viewer instead of a text
  outline; the converter has no internet access. Old Word, Excel and PowerPoint files (`.doc`,
  `.xls`, `.ppt`) can now be uploaded at all, and with the converter their text becomes searchable
  too. (Stage 12)

- **Off-site backup** in Admin → Backups. Until now every copy lived on the machine it
  protects, so a dead disk or a stolen box took the backups too. Choose a USB disk or NAS
  folder, an S3 or Backblaze B2 bucket, another computer over SFTP, or a restic
  rest-server, and Promptly sends it an encrypted copy of the database, everyone's files
  and its own keys every night, keeping 7 daily, 4 weekly and 12 monthly copies. It
  checks a twelfth of the stored data every week and, on the 1st of each month,
  restores the database into a scratch copy and compares a sample of files byte for
  byte. The card says "Not a real backup yet" until it's set up, turns amber when the
  last good copy is over two days old, and every admin is alerted when a copy, check or
  trial restore fails. (WP-2.3)
- **Recovery kit:** `scripts/recovery-kit.sh` (or `.ps1`) writes the backup's location,
  its password, the target's credentials and `SECRET_KEY` to a file for safekeeping off
  the machine. It runs only on the server and is never shown in the web app. (WP-2.3)
- **Forgot password?** on the sign-in page emails a single-use link that works for 30
  minutes (when the server can send email). (R-191)
- **Sign out of all devices** under Account → Security. Only an admin could do it
  before. (R-191)
- **Admins can reset someone's two-step verification** when they've lost their phone and
  their backup codes, and there's a command for when no admin can sign in:
  `docker compose exec backend python -m app.cli reset-mfa <user>`. (R-138)
- **Changing SECRET_KEY no longer locks everyone out of MFA and stored keys:** set
  `SECRET_KEY_PREVIOUS` to the old value and stored secrets move to the new key at
  start-up. Secrets that can't be read are reported in the log. (R-138)
- **The audit log records the admin actions that matter** — users created, roles and
  emails changed, imports, group changes, provider keys replaced — no longer logs every
  token refresh, keeps a year by default (90 days of errors), and can be filtered by date
  and exported as CSV. (R-145)
- **Users panel:** search, a status/role filter, sort by name, last seen or newest, and
  "last seen" now means last active rather than last password sign-in. Disabling someone
  or signing them out everywhere asks first. (R-192)
- **Connector actions that change something can run from chat, after you approve
  them.** Tools a server marks destructive (unlock, open, delete) were hidden from chat.
  Now, when the AI asks to use one, an approval card shows exactly what would be sent;
  nothing happens until you press Approve, and your access is checked again then.
  Automations still never get these tools. (WP-2.1)
- **Choose which connectors each chat can use** from the More menu. Every connector's
  tools used to ride along on every chat — a GitHub tool in a recipe chat. (R-161)
- **Connector health in Admin → Connectors:** each connector shows whether it's working,
  its last error, and admins get a notification after three failures in a row. Tool lists
  now refresh by themselves every six hours. (R-158, R-160)
- **Home Assistant voice (Wyoming) status in Admin → Health:** whether it's listening,
  why it didn't start, and when a satellite last connected and spoke. (R-200)
- **End-to-end safety net** (`e2e/`, roadmap WP-1.1): a Playwright suite that drives the
  real app in a browser against the running stack. It covers sign-in, sending, Stop,
  Regenerate, attaching an image, uploading and opening a PDF, sharing a folder, a note
  opened through a public link, dragging a board card, and running a command. It uses a
  built-in fake model, so it costs nothing and gives the same result every time, and takes
  about 20 seconds. Run it with `cd e2e && npm test` before every release.
- **Automatic database backups.** Promptly now dumps its database before every update
  and every night at 02:00, keeping the last 14, in `data/backups/`. If the pre-update
  backup can't be taken, the update doesn't run. **Admin → Backups** shows the last good
  backup, lists every attempt, has a *Back up now* button, and every admin gets an alert
  if a backup fails. The dump tool is matched to the database version, so a backup
  always restores.
- **One-command full backup and restore.** `scripts/backup.sh` (and `.ps1` on Windows)
  bundles the database, your files and `.env` into one archive. `.env` has to be in
  there: its key unlocks every stored API key. `scripts/restore.sh` puts an archive
  back: it rebuilds the database from scratch and moves your current files aside rather
  than deleting them. `--with-env` restores onto a new machine, `--db-only` restores a
  single dump.
- **Safer updates, with undo.** `update.sh` / `update.ps1` now move to the latest
  release rather than whatever is on the main branch (`--channel main` and `--version`
  are still there), list the database changes coming, back up first, refresh the
  third-party images, and check that the background worker and live editing came back,
  not just the backend. If anything fails, `--rollback` restores the pre-update database
  and code. They refuse to run over local edits to tracked files, which would be lost;
  put your own settings in `.env`, `docker-compose.override.yml` or the new
  `nginx/local/` folder, all of which updates leave alone.
- **Offboarding instead of delete.** Deleting a user now shows what they own first. Each
  workspace other people use has to be handed to one of its members or an admin, and
  their notes and files go with it. Invites the user sent and chats they shared with a
  workspace are kept. You type the username to confirm, *Disable instead* is offered,
  and the deletion is recorded in the audit log. (R-004)
- **"Promptly was updated — Reload."** Open tabs now notice an update and offer a reload,
  instead of running the old version against the new server. (R-247)
- A cancel button for meeting recordings that are still processing.

- Admin ▸ Users: **"Automations can reach your network"** permission per user.
- Automations ▸ Credentials: **allowed hosts** per credential.
- "Run to here" has a **Run actions for real** option. Test runs no longer perform
  POST/PUT/DELETE requests or MCP tool calls unless it's ticked.
- Admin ▸ Console ▸ Health shows **event loop lag**. A high number means something
  stalled everyone's replies.
- **"Include photo location"** option when creating a share link (off by default), shown
  as a badge on links that include it.
- **Deleted workspaces can be restored for 30 days.** Deleting a workspace moves it to
  *Recently deleted* in the Archive tab, where the owner can restore it or delete it for
  good. Until now one click past the confirmation destroyed its boards, sheets, canvases,
  rosters and discussions for ever. Automations in a deleted workspace don't run. (R-177)
- **Transfer ownership** of a workspace to one of its admins (Settings ▸ Lifecycle). Its
  Drive folder and files go with it, and you stay on as an admin. (R-177)
- **Workspace members:** change someone's role from the member list (it used to take
  removing and re-inviting them, which unpinned their files); removing someone now asks
  first and says what happens; members can **Leave** a workspace; and everyone can see
  who the admins are. Admins get the Share button too. (R-180)
- **Workspaces update live.** When a teammate adds, renames, moves or deletes something,
  it appears without reloading; coming back to the tab also refreshes. (R-187)
- **"Move to…"** in an item's ⋯ menu files it into a notebook, or back to the top level,
  without dragging. (R-181)
- **Duplicate workspace**, and **Offer as a template**: members can start new workspaces
  from your setup (instructions, notebooks, notes, boards with their columns, sheets,
  rosters and automations). (R-204)
- **Home & family templates:** Household, Trip, Renovation and School, next to the work
  ones. (V10)
- **Workspace export** now includes rosters (CSV), discussions, automations and the
  notebook structure, and an export imports back as a workspace with its notebooks.
  (R-188)
- **Workspaces on a phone:** boards, rosters and sheets open in simple read views
  (cards by column, shifts by day, the sheet as a table), notes can be edited, and the
  workspace overview has its own tab. They used to say "best on desktop". (V9)
- Opening a card from **My Work** now opens that card, not just its board. (R-184)
- **Sheets: Import and Export.** Bring an .xlsx or .csv into a sheet, and download a sheet
  as .xlsx (every tab, formulas kept) or .csv. (R-132)
- **Sheets: Version history.** Versions are kept while a sheet is edited and before an
  import, a restore or a clear, and any of them can be restored. Clearing a sheet can now
  be undone. (R-132)
- **Rosters: Publish is real.** Staff see the published roster (not the manager's work in
  progress), and everyone whose shifts changed gets a notification. **My work** shows your
  upcoming shifts from every roster, with a calendar link to subscribe to from your phone.
  Chat can now read rosters in every workspace, with full dates. (R-174)
- **Meeting notes:** a recording being processed can be cancelled, and if writing the notes
  fails after transcription you can **retry** or **download the transcript** rather than
  losing it. Uploads show their progress. (R-133)
- **Edit** your own discussion messages and comments; long discussion threads load their
  latest messages first with "Load earlier messages". (R-176, R-202)
- **Comments on sheets and canvases**, the same as notes have. (R-202)
- **Boards update live** for everyone looking at them when a card is moved, edited or
  commented on. (R-170)
- **Automations can read their workspace:** a new **Workspace** step searches the
  workspace, or reads one note, board, sheet or roster, or a file's text — so "when an
  invoice lands in the drive, pull out the totals" and "every Friday, summarise this board"
  can be built. (R-153)
- **Choose when an automation notifies you:** when it fails (the new default, which also
  tells you the first time it works and when it recovers), when its result changes, after
  every run, or never. (R-152)
- **Incomplete flows can be saved as drafts.** A draft is kept but never runs; the
  automation keeps running its last complete version until the draft is finished and saved.
  (R-149)
- **Diagnose** on a failed run: the AI reads the flow and the steps that ran and says what
  broke and how to fix it. (R-146)
- Webhook flows can read request headers (`{{trigger.headers.x_github_event}}`) and the
  query string (`{{trigger.query.ref}}`); `{{utc_datetime}}` gives the run time in UTC.
  (R-195, R-148)
- The flow editor has an **Add step** button, and its variable picker lists earlier steps
  by name (`AI step 2 — its output`) and the trigger's fields. (R-155)
- **Import & export** under Account settings: import chats from ChatGPT, Claude, another
  Promptly or a Markdown transcript from any device, and **Export all conversations** as one
  re-importable file. (R-310)
- The admin embedding card shows the embedder's health (last error, paused calls) and how much
  is still waiting to be re-indexed; admins are notified when the embedder stops answering and
  when it recovers. (R-322)
- Workspace owners can **Retry** failed indexing and **Re-index** the whole workspace from the
  overview; anything queued or failed is also retried every hour. (R-321)
- Memory import accepts plain-text facts (pasted, or a .txt / .md file, one per line) from other
  assistants. (R-329)
- **Shared links** in Files: every "anyone with the link" share you've made, how often it was
  opened, and a one-click Turn off. The Share dialog has a General access section to make and
  manage links, and linked files show a link badge. (R-208)
- Search shows matches as you type, finds folders and files shared with you, and has Type,
  Modified and Owner filters with Load more. (R-213)
- Uploads: **Retry** (and Retry all failed) without re-picking files, and **Replace / Keep both**
  when the folder already has a file with that name. Unsupported or oversized files are refused
  before uploading. (R-212)
- "Share → Promptly Files" on a phone uploads the shared photos and files to My files. (R-211)
- Folders have **Download** (as a zip) in their menu; a long press selects on touch screens. (R-210)
- **Spreadsheets and whiteboards are Drive files.** Each has a real file in Files (in its
  workspace's folder): it shows up in Files and Search with its own icon, downloads as `.xlsx` /
  `.excalidraw`, can be shared — including as an editor — and opening it from Files goes to the
  sheet or whiteboard. Existing ones are converted on upgrade.
- One collab-token endpoint for documents, spreadsheets and whiteboards
  (`POST /api/files/{id}/collab-token`), with one access rule: ownership, Drive grants, the
  workspace role, private drafts and trash.
- **Snapshots for documents, spreadsheets and whiteboards.** While a file is edited, a copy of its
  state is kept at most every 10 minutes and when the last person leaves; before a save that would
  shrink it to under half its size, the fuller version is kept first; and a copy is kept before an
  AI change is applied, an import, a restore or "Clear sheet". Hourly copies are kept for two
  days and daily ones for a month. Admins can recover any of them as a copy next to the original:
  `docker compose exec backend python -m app.cli versions list <file-id>` / `versions recover
  <version-id>`. (The version-history screen comes later.)
- **Documents, spreadsheets and whiteboards of your own, from Files.** **New** now offers
  Document, Spreadsheet, Whiteboard and **From template…**, and each opens on its own page
  (`/files/doc/…`, `/files/sheet/…`, `/files/whiteboard/…`). The page header shows where the
  file lives and has rename, star, Share, Export, **Make a copy**, **Save as template** and, for
  a workspace file, **Open in workspace**. Files, Recent, Starred and Search all open office
  files this way, including ones shared with you.
- **Templates.** A protected Templates folder starts with the four note templates as
  documents, budget, chore-chart, packing-list and invoice sheets, and mind-map, floor-plan
  and kanban-sketch whiteboards. "Save as template" adds your own. A file made from a
  template is a full copy that you edit like any other.
- **Whiteboard thumbnails.** Whiteboards show a picture of the board in the Drive grid. It
  refreshes a few seconds after editing stops.
- **Shared spreadsheets and whiteboards open from a link.** A share link to a sheet shows it
  as a read-only table, a whiteboard shows read-only, and Download gives an `.xlsx` /
  `.excalidraw` file.
- **You're told when something is shared with you.** Being given access to a file or folder
  sends a notification ("Alex shared “Budget” with you"). It goes to your inbox and as a push,
  and opens the file.
- **Files has its own rail.** On Files pages the app sidebar shrinks to an icon strip, and a Files
  rail holds **+ New** (Document, Spreadsheet, Whiteboard, From template…, Upload files, **Upload
  folder**, New folder), Home, My files with its folder tree, Shared, Workspaces, Starred, Recent
  and Trash. Chat Uploads and Generated Files move into a "From chats" group. The rail also shows
  storage used (files, trash, and versions, which are free) and when the server was last backed
  up. Admins can click through to Backups. On tablets the rail opens as a drawer.
- **Files › Home** (`/files/home`): tiles to make a document, sheet or whiteboard, start from a
  template or upload; a box to ask about the files you tick; and Recent, which includes shared and
  workspace files. The installed Files app now opens here.
- **Workspaces as drives.** Files › Workspaces lists each workspace you're in. Each one shows its
  documents, sheets, whiteboards and pinned files as real files that open on their own pages,
  instead of the old System › Workspaces mirror folders.
- **Ask about this.** From a file's preview, the details pane, the editor page or a selection,
  start a chat with those files attached. **Summarize** does the same with the question already
  filled in. It works for files shared with you and workspace files too, and a sheet or whiteboard
  is read as its contents.
- **Drive-style clicking and keys.** A click selects an item and shows its details; a
  double-click or Enter opens it. ⌘/Ctrl-click and Shift-click add to the selection. The arrow
  keys move through the list, F2 renames, and typing jumps to a name. On a touchscreen a tap
  still opens. Trashing or moving something shows an **Undo**.
- The details pane shows the owner, the location, real created and modified dates, and how many
  earlier versions are kept.
- `/files/f/<id>` links straight to any file you can open.
- Phones get Files tabs along the bottom (Home · Files · "+" · Shared · More). Documents stay
  editable on a phone; sheets and whiteboards open read-only there, including workspace
  whiteboards, which used to say "best on desktop".
- **Word, Excel and PowerPoint files can be uploaded.** So can OpenDocument (.odt, .ods, .odp)
  and RTF files. Each one is checked before it's opened: no zip bombs, and it really is the
  format it claims. Their text is read in the background, so Drive search, workspace answers
  and "Ask about this" can find and cite what's inside. (WP-4.3, R-219)
- **Word files preview in place.** A .docx shows with its layout, inside a sandboxed frame
  where nothing in the file can run. Excel, PowerPoint and OpenDocument files show their text
  (sheet by sheet, slide by slide).
- **Open in Promptly Docs.** From a Word file's preview or details pane, or with **New → Import
  Word document…**, you get an editable Promptly document next to the original. It keeps
  headings, bold, italics and underline, lists, tables (merged cells too), links, images and
  footnotes. A note at the top lists anything that didn't come across: comments, tracked
  changes (accepted), text colours, alignment, headers and footers, and images in formats like
  EMF. The original Word file is never changed.
- **Download as Word.** A Promptly document's Download, and Export on its page, now give a
  .docx that opens in Word and LibreOffice, with images. HTML, Markdown and PDF stay in the
  editor's download menu.
- **Excel and OpenDocument spreadsheets preview as a grid.** An uploaded .xlsx, .xlsm or .ods
  shows its first rows and columns as a read-only grid, with its formatting (bold, colours,
  fills, merged cells, column widths) and a tab for each sheet. (WP-4.4)
- **Open in Promptly Sheets.** From a spreadsheet's preview or details pane, or with **New →
  Import spreadsheet…**, you get an editable, shareable Promptly sheet next to the original
  (.xlsx, .xlsm, .ods, .csv). It keeps fonts, colours, fills, alignment and wrapping, number
  formats (money, percentages, dates as real dates), merged cells, column widths, row heights,
  borders, frozen header rows, hidden rows and tabs, web links and formulas. Formulas saved
  without a result (by a script, say) are worked out when the sheet opens. A note at the top
  lists anything that didn't come across: charts, pictures, cell comments, conditional
  formatting, drop-down lists, pivot tables and macros. The original file is never changed.
  AI-generated spreadsheets get the same button.
- **Documents format like Docs and Word.** Text alignment (left, centre, right, justify),
  font and font size, subscript and superscript, clear formatting, a "Normal text / Heading"
  style menu, page breaks (a new page when printed, in PDFs and in Word), LaTeX formulas
  (inline or on their own line; click one to edit it), and find and replace (Ctrl/⌘+F,
  Ctrl/⌘+H; match case, step through, replace one or all). (WP-4.5, R-226)
- **Pictures can be resized, aligned and captioned.** Drag a corner; left / centre / right
  and a caption from the image's options. Size and caption carry into previews, PDFs and Word.
- **Block options.** With the cursor in a table: insert rows and columns, delete them, merge
  and split cells, header row / column, delete the table. In a callout: change its colour or
  remove it. In a column layout: add, remove, or undo the columns. Selecting text brings up a
  formatting bubble (it was built but never shown). The YouTube link and the "/" menu now use
  an in-app box instead of the browser's prompt. (R-226)
- **Comments on documents and notes.** Select text and choose Comment (or Ctrl/⌘+Alt+M): the
  words are highlighted and the comment sits in a panel beside the document, staying with its
  words as anyone edits. Reply, resolve and reopen, edit or delete your own, and @-mention
  people who can open the document — they're notified, and so is everyone in a thread when
  someone replies. Comments appear live for everyone with the document open. Anyone who can
  open it reads them; editors add, reply and resolve; the owner (or a workspace admin, for a
  note) can remove any. Drive documents had no comments at all; notes' comments move into the
  editor, anchored, with their history kept. (WP-4.5, R-227)
- **Open a Markdown file as a document.** A .md file's preview and details pane offer "Open in
  Promptly Docs", with headings, tables, checklists, strike-through and pictures intact
  (pictures in automation-made notes come through too). (WP-4.6, R-229)
- **Mentioning someone in a note tells them.** `@` in a workspace note now offers people and
  dates (it only ever offered items); picking a person notifies them, if they can open the
  note, and the mention remembers who it is. (R-232)
- **Move blocks on a phone.** The block bar has move up / move down (Alt+Shift+↑/↓ on a
  keyboard), since dragging needs a mouse. (R-231)
- **AI search of your files (opt-in).** Under Files ▸ AI search you can let chat and search find
  what's *inside* your documents, sheets, whiteboards, PDFs, Office and text files — not just their
  names. It's off until you turn it on (the dialog names the model your files' text goes to), shows
  its progress, and can leave folders out ("Leave out of AI search" on a folder's menu, which
  covers everything inside it). Indexing runs in the background a few files at a time, only
  re-reads files that changed, and reuses work a workspace has already done for the same file.
  Files people share with you are included when they've turned it on too. Turning it off removes
  the index of your files. (WP-5.1)
- **Chat answers from your files, with sources that open in the right place.** With AI search
  on, chats can look inside your files (a new "In chats" choice: when it's relevant — the
  default — every reply, or never). Each passage used is listed under the reply as a source;
  clicking it opens the PDF at the page, the sheet at the tab and row (selected), or the document
  with the passage found. Files shared with you count too, and only ones you can open. In "every
  reply" mode a lookup only happens when your files actually mention something from the question,
  so a "thanks" doesn't drag in passages. (WP-5.2)
- **Ask the assistant to find, open and organise your files.** In any chat (with Tools on) it can
  list your files by type, folder, owner, date or part of the name, read one — a Doc, a Sheet tab by
  tab with row numbers, a PDF page by page, an Office or text file, long ones in parts — and propose
  tidying up: new folders, moves and renames. Nothing changes until you press Apply on the preview
  card, which lists every step; Apply re-checks everything and does all of it or none of it. Only
  your own files can be moved or renamed, and system and workspace folders stay put. Searching
  inside your files can now be narrowed the same way ("in my Taxes folder", "PDFs only"). (WP-5.3)
- **One search box for Files.** Words inside files match as you type ("budg" finds "budget"),
  names in any language match as written, and folders shared with you come up alongside yours.
  Every result shows where it lives — "My files / Taxes / 2025" or "Shared by sam / Projects" — and
  "Show in folder" on its menu opens it. Filter chips for Docs, Sheets, PDFs, Office files, Images and
  Folders (more under "More…"). Searching from inside a folder searches that folder, with a chip
  to widen it to everything. With AI search of your files on, the results page also lists files
  related by meaning — "car insurance" finds the motor policy that never says either word — and
  only ones that clearly stand out, not just the nearest. (WP-5.4)
- **Ask AI in the editors.** Docs, Sheets and Whiteboards have an "Ask AI" panel: ask about the
  file you have open (it reads the file and what you've selected), keep a short back-and-forth, copy
  an answer, or insert it into a document at the cursor. (WP-5.5)
- **Sheet AI.** An "AI" button in Sheets fills a column from the other columns ("the spending
  category of each item"), cleans the selected cells (stray spaces, capitalisation, date and number
  formats — formulas are left alone), builds a new tab from a description (with working formulas),
  and explains the formula in the selected cell. Every suggestion is shown first and only applied
  when you press Apply — then it's an ordinary edit you can undo. (WP-5.5)
- **Convert with AI.** From a photo's or PDF's preview: turn a table into a Sheet, or a scanned
  letter or page into a Doc. It makes a new file beside the original (which is left alone) and opens
  it. A PDF with real text only needs a chat model; photos and scans need the vision model an
  administrator picks under Admin ▸ Models. (WP-5.5)
- **Comments on sheets and whiteboards.** Like documents, a Sheet or Whiteboard now has a Comments
  panel: comment on a cell ("Comment on B5") or on the shapes you've selected, reply, resolve and
  @-mention people who can open the file — they're notified, and the link opens the file on that
  cell or those shapes. Threads are listed in sheet order, show which cell they're on, and update
  live for everyone with the file open. Works for workspace sheets and boards too, with the
  workspace's roles. (WP-6.1)
- **Version history for documents, sheets and whiteboards.** One History panel for all three: the
  versions kept as the file is edited, grouped by day with who edited, and what restoring one would
  change — the paragraphs for a document, the changed cells (and tabs) for a sheet, the shapes for a
  whiteboard. Editors can name a version (named ones are never cleared away), keep one forever,
  save a version now, and restore. A restore is exact — merges, formats and images included — and
  happens for everyone at once: what's there is kept as a version first, and anyone with the file
  open sees it reload onto the restored version (an editor that was offline reloads when it comes
  back, instead of merging the newer content back in). (WP-6.2)
- **Two people can change a sheet's layout at once.** Tabs, merged cells, frozen rows, column
  widths and row heights, hidden rows and columns, borders, pictures, conditional formatting, links
  and validation now update live for everyone, like cell values already did — one person merging
  cells while another adds a tab keeps both, where the last save used to win. (WP-6.3)
- **Page setup for Docs.** Paper size (A4, Letter, Legal, A5, A3), orientation, margins, a header,
  a footer and page numbers, from the download menu → "Page setup…". It's part of the document, so
  everyone editing sees it, versions keep it, and it shapes the PDF, the Word file and printing.
  A Word file opened in Docs keeps its paper, margins, header, footer and page numbers. (WP-6.4)
- **Print preview for Docs** — the document's PDF, shown before you print or download it; Print
  prints exactly those pages. (WP-6.4)
- **A real PDF viewer.** PDFs in Files now open in a full viewer: select and copy text, search
  (Ctrl+F), follow links, **fill in forms**, highlight, add text notes and draw, and work with
  pages — delete them, save some as a new PDF, or add pages from another PDF or a picture. **Save**
  keeps your changes as the file's new content and the previous copy in its version history (name
  it, keep it, see what changed, restore it); anyone who can only view a PDF can still save a
  filled-in copy to their own files. Saving over a newer copy someone else saved is refused and
  offers a copy instead. PDFs can now be shared with editors. (WP-6.5)
- **Links that let people comment or edit.** A share link can now say what people with it can do —
  view, comment or edit (comment and edit on Docs, Sheets and Whiteboards; edit on PDFs). Comment
  and edit links are always for signed-in people: opening one takes them straight into the file
  with that role, they show on the file's people list ("via link"), and revoking or letting the
  link expire ends it. A person you've shared with directly keeps their own role. (WP-6.6)
- **iPhone photos and phone videos.** HEIC/HEIF and AVIF photos and MP4, MOV, M4V and 3GP videos
  can be uploaded; HEIC photos get thumbnails and a preview (browsers can't show HEIC themselves),
  go to the AI as JPEGs, and become JPEGs when dropped into a document. Camera originals — TIFF,
  DNG, CR2, CR3, NEF, ARW — are kept as they are (checked by ExifTool, since they can't be sniffed
  otherwise) and downloadable. (WP-7.3)
- **A photo's own details** in the Files details pane: when it was taken (and how we know — from
  the photo, the video, the file's date on your device, or when it was uploaded), where, its
  dimensions, the camera, a video's length and codec, and whether it's a Live Photo (its photo and
  video are paired) or a motion photo. The owner can correct the date and the place, or remove the
  place, without changing the original. Read in the background as files arrive; earlier photos
  are filled in hourly. (WP-7.3)
- **Photo and video thumbnails, previews and web-playable videos**, made in the background by a
  new **media worker** container with its own CPU budget, so a phone backup of hundreds of photos
  never slows chat. Photos get a small WebP grid tile and a larger preview (upright, whatever the
  camera's orientation tag says — and from the embedded preview for camera raws); videos get a
  poster frame and, when the browser can't play them as they are (an iPhone's HEVC .MOV, say), an
  H.264 MP4 that starts playing before it's downloaded. Videos that already play are copied, not
  re-encoded. The grid shows a blurred placeholder (ThumbHash) until each tile arrives. Encoding
  on an NVIDIA, Intel or AMD GPU is opt-in (`docker-compose.media-nvidia.yml`,
  `-vaapi.yml`, `-qsv.yml`), falling back to the CPU. Admin → Storage shows how many are ready,
  being prepared or failed (with a retry), and the space renditions take — never counted against
  anyone's quota, and made again if lost. (WP-7.4)
- **Big uploads that survive a dropped connection or a refresh.** Files over 64 MB now go up in
  50 MB pieces through a new `tusd` service, so a 4 GB phone video uploads under Cloudflare's 100 MB
  request limit, picks up where it stopped if the connection drops, and — after a refresh or a
  closed tab — is listed in the uploads panel to carry on: choose the same file again and it
  continues from where it got to. Each upload is checked before a byte is sent (allowed type, the
  folder, disk space, your storage including your other uploads still under way) and filed through
  the normal upload path at the end. An admin sets the largest single upload (Admin → App settings;
  10 GB by default). (WP-8.2)
- **Drag a folder in and its folders come too** — the whole tree is recreated in Files (system
  clutter like `.DS_Store` left behind). (WP-8.2)
- **Files that are already there aren't uploaded again** — before a batch goes up, any file with the
  same name and size in that folder is compared byte for byte, and identical ones are skipped
  ("Already there"). Re-uploading a camera roll or last week's folder takes seconds. (WP-8.2)
- **Uploads show wherever you are.** Away from Files a small pill shows the progress (click it for
  the list), a failure tells you even if you've moved on, and a workspace's drive shows the uploads
  panel too. (WP-8.2)
- **Account → Devices: an app password for each device that syncs.** Phone and desktop sync apps
  (and scripts) sign in with a password made here, never your account password: it's shown once
  with the server address and username to copy, kept only as a hash, limited to what you tick (see
  and download files / add, change and delete files / upload big files), shows when and from where
  it was last used, and **Revoke** cuts that one device off at once without touching the others. A
  disabled account's devices stop too; wrong attempts are rate-limited per address like sign-ins and
  recorded in the audit log. Big uploads accept one (with "upload big files") as well as a
  signed-in session. (WP-8.3)
- **Sync your files with WebDAV at `/dav/`.** rclone, Finder, FolderSync, PhotoSync and other WebDAV
  clients see My files and sign in with a device's app password ("see and download" to read, "add,
  change and delete" to write). It follows the web app's rules: a deleted file goes to the trash
  (and a mass delete from one device can be undone in one go — the alert names the device),
  writing over a file keeps the old one as a version, uploads count against your storage and the
  same file types are allowed. Big files stream straight to disk (up to the admin's largest-upload
  limit), downloads resume, modified times are kept, and rclone checks every file by hash. Docs,
  Sheets and Whiteboards appear as read-only exports (.html, .xlsx, .excalidraw), and workspace
  folders are read-only there — change them in Promptly. (WP-8.4)
- **Camera Uploads.** A folder at the top of My files where phone backups and shared photos land,
  sorted into a folder for each year and month by when each photo or video was taken (or, without
  that, when the phone last changed it). The same photo arriving twice is kept once, and a phone
  app re-sending its whole camera roll over WebDAV stores nothing new. Photos and videos shared to
  the installed Promptly Files app go there too (videos can be shared now). It's in the Files rail,
  and a folder you'd already called "Camera Uploads" becomes it. (WP-8.5)
- **How to connect each device** — Account → Devices now explains, for iPhone (PhotoSync), Android
  (FolderSync / PhotoSync), Mac (Finder), Windows (rclone + WinFsp) and rclone, what to enter, with
  your server and username filled in, and what to expect (deletes go to Trash, read-only Docs,
  types that aren't accepted, the 100 MB limit through a Cloudflare tunnel). (WP-8.5)
- **The photo library behind Photos** — every photo and video you own, by when it was taken (in the
  time zone it was taken in, so a trip abroad reads in order), with counts per month and a fast
  way to page back years. Left out: the trash, Chat Uploads, workspace folders, the video half of a
  Live Photo, and any folder you mark "Hide from Photos". Photos can be archived out of the
  timeline, and favourites are your starred files. Correcting a photo's date moves it. The Photos
  pages themselves come next. (WP-9.1)
- **Photos** — Files → Photos (and a Photos tab on a phone): every photo and video you own, newest
  first, in a grid by day where each keeps its own shape, with a soft preview until the picture
  arrives. A date scrubber down the side jumps to any month in an instant, even in a 50,000-photo
  library. Select photos (hover and tick, Shift-click for a run, or press and hold on a phone) to
  favourite, archive, download or trash them together; Favourites and Archive have their own views.
  A folder's menu in Files can now hide it from Photos (scans, receipts, work). (WP-9.2)
- **The photo viewer.** Open a photo and move through the whole timeline with the arrows, the
  keyboard or a swipe (swipe down on a phone to close). Wheel, pinch or double-click to zoom — the
  full-size original takes over as you zoom in — and drag to look around. Videos play and seek
  straight away. A Live Photo, or an Android motion photo, plays its moment of video while you hold
  LIVE. The info panel (press i) shows when and where it was taken and the camera, lets you correct
  the date or place, says who can see it, and links to it in Files; favourite, download, archive
  and trash are on the top bar. (WP-9.3)
- **Albums.** Select photos and choose Add to album (or make a new one), or open Photos → Albums.
  An album holds the photos themselves, not copies — a photo can be in many albums and stays in
  its own folder. Share an album with people who can look, or who can add photos too: what they
  add stays in their own Files (uploads go to their Camera Uploads) and counts against their own
  storage, and if they leave, their photos go with them. Rename an album, pick its cover, show it
  oldest first, or delete it (the photos stay). Only your own photos can go into an album. (WP-9.4)
- **Share an album with a link — no account needed.** An album's Share window can make a link (with
  a QR code to show on your phone): anyone who opens it sees the album as a gallery, looks through
  the photos and plays the videos, and can download one or all of them. Nothing they get says where
  a photo was taken, unless you tick "include where photos were taken" for that link. Turn the link
  off and it stops at once; a photo you take out of the album can't be reached through it. Album
  links are listed with your other links. (WP-9.5)
- **Import from Google Takeout — reading it first.** Files → Import → Google Takeout: add every
  .zip or .tgz part Google gave you (big ones upload in pieces and carry on after a dropped
  connection; they don't count against your storage), then Check the archives. Promptly reads
  every part, matches each photo with the details Google kept beside it — the date taken (with
  any correction you made in Google Photos), the place, the description, favourites, archived,
  albums — whichever of Takeout's many naming quirks it uses, and shows what's in it before
  anything is imported: photos and videos, years, albums, Drive files, what's left out (Google's
  trash, other Google products). A part that didn't finish downloading is named plainly.
  Cancelling deletes what was uploaded. (WP-10.1)
- **…and importing it.** Import brings it all in: photos and videos into Camera Uploads by the
  month they were taken, with Google's date (and any correction you made there), place and
  description — shown in a photo's info — favourites starred, archived photos still archived,
  albums recreated (or added to, if you already have one by that name), and Drive files in a
  "Google Drive" folder with their folders kept. Anything you already have — a phone backup, an
  earlier import, the same photo twice in the Takeout — isn't copied again, so importing the same
  Takeout twice adds nothing. It runs in the background with a progress bar and a notification
  at the end, stops cleanly if your storage fills up (and carries on from there when started
  again), lists anything it couldn't take, and deletes the uploaded parts when it's done.
  (WP-10.2)
- **Import a folder of photos, or your Apple Photos.** Zip any folder — an old laptop's
  Pictures, a camera card — and import it: photos and videos go to Camera Uploads by the date
  inside them (or the file's own date when they have none), and every other file keeps its
  folders under "Imported – <name>". An Apple export brings the XMP sidecars Photos writes
  (date, place, description) and, from an iCloud Photos download, the dates and favourites in
  Apple's photo list — photos deleted there are left out. Mac and Windows clutter
  (`__MACOSX`, `.DS_Store`, `Thumbs.db`) is skipped. (WP-10.3)
- **Export my library.** Files → Import & export → Export my library downloads everything you own
  as an ordinary folder tree: your files in their folders with their original names and dates,
  documents as Word files, spreadsheets as Excel, whiteboards as Excalidraw, and beside each photo
  and video its date, place, description, favourite and albums — as a `.json` in Google Takeout's
  format (which other photo apps import) and an `.xmp` (for Lightroom, digiKam and the like). It
  comes in parts of 2, 10 or 50 GB, each put together as it downloads, so the server needs no
  spare room for a copy; a part that stops is just downloaded again. The links last a week.
  Importing an export into another Promptly (as "A folder of photos") brings back its dates,
  places, favourites, archived photos and albums. (WP-10.4)
- **Photos know where they were taken.** A photo with a location now shows the place by name —
  "Noosa Heads, Queensland, Australia" — worked out on your own server from GeoNames' list of
  places (about 10 MB, downloaded once, the first time a photo has a location; on a box with no
  internet the admin can drop the files in). Promptly also measures each photo's sharpness and
  exposure and spots near-identical shots, ready for search, best-shot picks and clean-up. It
  all runs in the background, newest photos first, and Photos shows how far it's got;
  Admin → Storage shows every library's progress. (PH-2, WP-PH2.1)
- **Search your photos by what's in them.** Photos → Search finds "dog on the beach", "birthday
  cake" or "snow" by looking at the pictures themselves, closest first — on your own server, with
  nothing sent anywhere. It runs on the new bundled `photos-ml` service (started by
  default; it downloads about 1.5 GB of models once and uses about 2 GB of RAM); new
  photos are searchable within a minute or two, and an existing library is worked through in
  the background (about 4 photos a second on 2 cores). (PH-2, WP-PH2.2)
- **Face recognition, if you want it.** Photos → settings → Recognise faces finds the faces in your
  photos — on your own server, only in your own photos — ready for naming the people in them. It's
  off until you turn it on, and turning it off deletes every face found at once. A photo's info
  says how many faces are in it. (PH-2, WP-PH2.3)
- **Photos know the animals in them.** Dogs, cats, birds, horses and other animals are found in
  your photos (with the `photos` service), named in a photo's info ("A dog"), and remembered
  well enough for naming your own pets later. (PH-2, WP-PH2.4)
- **Photos read the text in them.** Signs, menus, receipts and screenshots are read (on your own
  server), shown in a photo's info, and searched first — "nasi goreng" finds the menu you
  photographed, even while the rest of the photo models are down. (PH-2, WP-PH2.5)
- **Describe my photos (optional).** An admin can choose a "Photos vision" model (Admin → Models →
  Defaults); anyone can then turn on Photos → settings → Describe my photos to get a sentence and
  tags for each photo, searchable ("lighthouse", "birthday party"). Before turning it on you see
  which model it is and whether it runs on this server; a cloud model gets the photo at most
  1024 px and without its location, and describes no more than the admin's monthly limit.
  Turning it off deletes the descriptions. (PH-2, WP-PH2.6)
- **People & pets.** Photos → People shows who's in your photos. With face recognition on, faces
  that look alike gather into people; "Who is this?" asks you to name each once, and every photo of
  them follows. Rename, merge two that are one person, hide someone, and mark which person is you.
  A photo's info lists who's in it — tick to confirm, cross for "not them" (never suggested
  again), or name someone new; what you say is never undone by the machine. Pets work the same
  way: name your dog in a couple of photos and its other photos are matched — only against your
  pets of the same kind, and when it isn't sure (two black dogs) it asks rather than guesses.
  Turning face recognition off deletes the people found too. (PH-3)
- **Who they are to you, and fixing a mix-up.** On a person's page, say who they are to you — "my
  wife", "Mum", "my son" — in your own words; only you see it. And if two people got mixed
  together, the Faces view lets you pick the faces that are someone else and move them to another
  person or someone new; they aren't put back. (PH-3)
- **Ask your photos.** Search Photos — or ask in chat — the way you'd ask a friend who'd seen them
  all: "me and my wife at Noosa", "Max on the beach", "videos from Christmas 2022", "the menu
  that says nasi goreng". It works out who (you, names, "my wife"), which pet, where, when and what
  it shows, finds the photos with everyone in them, best first, and folds a burst of near-identical
  shots into one. It shows how it read the question; if nothing matches exactly it widens the
  search and says how ("any date"), and names it doesn't know are said, not guessed. In chat the
  photos appear as a gallery under the answer (tap to open), follow-ups narrow the same set ("just
  the beach ones", "without Sarah"), and with a Photos vision model it can look at the photos
  themselves for things search can't tell ("where we're both smiling"). Only your own photos are
  ever searched — and the photos in albums shared with you (PH-4).
- **Smart albums.** An album can be a question that keeps itself up to date — "always add Sarah",
  "Max at the beach", "videos from Japan, 2024". Build one under Albums → **New smart album**
  (who, which pets, where, when, what it shows, words in it, videos or favourites only) and see
  how many photos match before saving, or turn any photo search into one with **Save as smart
  album**. New photos that match join it by themselves; a photo you take out stays out, one you
  put in by hand stays in, and renaming someone doesn't break it. Edit what it holds, or stop it
  updating, from the album's ⋯ menu. (PH-5)
- **Memories.** The Photos home now opens with memories made from your own library: **On this
  day** ("3 years ago"), **trips** (spotted by themselves after you've been away from home for a
  couple of days — "Trip to Japan, 12–18 March 2024"), a pet's **first year**, and **You & Sarah**.
  Open one to see its photos, **Play** it as a slideshow (Space pauses), keep it as an album, or put
  it away for good; "Don't show memories of …" (also in that person's ⋯ menu in People) stops
  them for someone. Memories are only ever yours — nothing is shared or sent anywhere. (PH-5)
- **Photos map.** Places → **Map** shows where your photos were taken, clustered; click a cluster
  for its photos (or zoom in). It works offline: the country outlines are bundled, and an admin can
  add a detailed basemap for streets and towns by putting a Protomaps `.pmtiles` extract at
  `uploads/.maps/basemap.pmtiles` (or `MAP_PMTILES`). Nothing is fetched from map servers on the
  internet. (Photos)
- **Places in Photos.** A new **Places** view lists the countries your photos were taken in, most
  photos first, then each country's towns, then the photos taken there. (PH-5)
- **Clean up Photos.** Photos → **Clean up** finds what you may not want: duplicates (the same
  file twice, a re-saved copy, or a burst of near-identical shots — the best of each is kept and the
  rest picked for you), blurry shots, screenshots and videos over 100 MB, with how much space each
  frees. Move what you pick to the trash (with Undo, and recoverable until the trash is emptied), or
  **Keep** it so it isn't suggested again. Favourites are never called blurry. (PH-7)
- **Edit photos.** The viewer's **Edit** button crops (free, original, square, 4:3, 3:2, 16:9),
  rotates, flips and adjusts brightness, contrast and saturation. The edit is kept beside your
  original, which is never changed: the grid, viewer, albums and shared links show the edited
  photo, **Download edited** gives you a full-size JPEG of it, and **Revert to original** undoes it
  any time. (PH-7)
- **Set up Photos.** A guided start for new libraries — from a banner on the Photos home (or the
  empty Photos page): bring your photos in (upload, move in from Google/Apple Photos or a folder,
  or back up your phone), switch on face recognition and photo descriptions, say which person is
  you, name the people and pets found, then try a first question. Every step can be skipped and
  finished later. (PH-7)
- **Every file has a version history.** Uploading a file with a name that's already in the folder
  and choosing **Replace** now keeps the old one as a version — it's the same file, so its shares,
  star, comments and links stay (it used to go to the trash as a different file). An AI document
  re-made after you edit its source keeps what it replaces the same way (it was overwritten). From
  a file's details: **Version history** — see what changed (line by line for text), download any
  version, name it, keep it forever, or restore it. Versions are kept for 30 days, then each file
  keeps its newest 100; named and keep-forever ones always stay. (WP-8.1)
- **Folders of any size open straight away.** A folder now arrives 200 files at a time as you
  scroll, and only the rows on screen are drawn, so a 3,000-photo folder lists in about 65 ms and
  keeps 30 rows in the page instead of 3,000. Trash and Starred page the same way. Opening another
  folder keeps the last one on screen until the new one is ready rather than flashing a skeleton,
  and a folder you've just made (or a file you've just uploaded on its own) is scrolled into view.
  (WP-7.6)
- **Zip downloads that finish.** "Download" on a folder or a selection is now made in the
  background — with a progress note for big ones — and then downloaded by your browser with its own
  progress and resume. Folders keep their whole structure, empty ones included; photos and videos
  are stored as they are rather than squeezed again. Up to 10,000 files or 20 GB at a time; zips
  are cleared a few hours later. (WP-7.6)
- **A workspace's Drive is the Files browser** — the same rows, grid view and preview as your own
  files, and uploads go through the same upload queue (progress, retry, the panel). Each file still
  shows who added it, whether it's indexed, and whether the workspace's chats can use it, with
  Include / Leave out of context in its menu. (WP-7.6)
- **Videos play in the preview** — straight away, and you can skip to any point without
  downloading the whole file. An iPhone's HEVC video plays from its web copy once the media worker
  has made it (with its poster and a "Preparing…" note until then); an MP4 plays as uploaded
  meanwhile. Photos open on their light 1440 px preview, with **Full size** for the original.
  (WP-7.5)
- **Photos, videos and downloads come from short-lived signed links** that nginx serves itself:
  seeking works, the browser caches tiles across visits, scrolling a big photo folder no longer
  runs into the API's rate limit (links have their own budget), and nothing passes through the
  app server. A link names one file and one size, works for a few hours for the person it was
  given to, and stops at once if the file is unshared or they sign out everywhere. (WP-7.5)
- **Admin → Storage** — is every file still what was stored? Every night Promptly checks that
  each file is there and the right size and re-reads a share of them against their fingerprints
  (the whole library over a few nights). A file that's gone missing or changed alerts the admins,
  is listed with "Check again" for after you've restored it, and shows a "restore it from a backup"
  note to whoever opens it. Also on the page: disk space, the quarantine, and whether the database
  keeps page checksums. (WP-7.2)
- **Uploads pause before the disk fills** — below 5% or 10 GB free (`DISK_MIN_FREE_PERCENT`,
  `DISK_MIN_FREE_GB`), with an alert to admins at 85% and 95% full. A full disk can corrupt the
  database. (WP-7.2)
- **"Restore everything this device deleted."** If one device sends more than 500 files or 5 GB to
  the trash within ten minutes, the owner is told at once and can put it all back in one click from
  the link. (WP-7.2)
- **Database page checksums** for new installs; existing ones can switch them on offline (README →
  "Database checksums"). (WP-7.2)
- **Commenter**, a role between Viewer and Editor when sharing a Doc, Sheet or Whiteboard with
  someone: they can read and comment but not change it. In a document they select text and
  choose Comment; on a whiteboard they can comment on the board as a whole. (WP-6.6)

### Changed
- **Photo understanding and Office previews just work after an update.** The `photos-ml` and
  `convert` services are no longer optional compose profiles: a plain `docker compose up -d`
  (and `update.ps1` / `update.sh`) starts them, and the backend finds the converter without a
  `CONVERT_URL` line in `.env`. The first start downloads about 1.5 GB of photo models.
- **Photos is easier to use with a keyboard and a screen reader.** A photo in the grid is now an
  "open" button with a separate "select" button beside it, rather than one button inside another.
  The editor's crop box moves with the arrow keys and resizes with + and −. The app's content area
  is marked as the page's main region, so you can skip straight to it. Places now says when it
  couldn't load. An automated accessibility check (axe, WCAG 2.1 A/AA) covers the Photos screens.
  (PH-7)
- **Photos stays responsive on big libraries.** Clean up and memories now do their work off the
  server's main loop, so other people's requests don't wait while they run. On a 50,000-photo
  library the timeline loads in about 20 ms, search in about 90 ms, places in about 0.3 s, Clean up
  in about 1.7 s, and memories are made in about 1 s at most hourly. An opt-in scale test
  (`PROMPTLY_PERF=1`) checks these. (PH-7)

- **Pillow 10.4 → 12.3**, with pillow-heif 1.8 for HEIC (and AVIF built in), and rembg 2.0.65 →
  2.0.85. (WP-7.3)
- **Photo and video metadata is read by the media worker** rather than the general background
  worker, and earlier files are picked up by its sweep every 20 minutes rather than an hourly
  backfill. Adds rawpy 0.27.1. The update, rollback and restore scripts stop and health-check the
  media worker along with the others. (WP-7.4)
- **One row for every Drive list** — My files and Shared (list and grid), Recent, Starred, Trash,
  search results and a workspace's drive all draw the same row; there were four that had drifted
  apart. A page has one set of actions and one menu rather than one per row. (WP-7.6)
- **Uploads refresh only the folder they landed in** (and Recent and the storage pill), not every
  Drive list. The folder tree and the Move picker load just folders, not each folder's files.
  (WP-7.6)
- **Uploading into a workspace is Drive's upload** — checked, stored and audited the same way,
  then added to the workspace. The workspace upload had its own older copy that skipped the
  refusal audit. (WP-7.6)
- **Downloads are the browser's own** — with its progress bar, resume and no size or time limit —
  instead of being pulled into the page first, which failed on any download over 30 seconds.
  (Sheets and whiteboards, exported on the fly, still come through the page.) (WP-7.5)
- **nginx serves uploads directly** from a read-only mount of the uploads folder. If you run your
  own server block in `nginx/local/` (for TLS), add `include /etc/nginx/promptly/media.conf;` to
  it, or photos, videos and downloads won't load there; the update scripts warn if it's missing.
  (WP-7.5)
- **Files on disk that nothing refers to are set aside, never deleted on their own** — a weekly
  walk moves them to `.quarantine/` in the uploads folder for an admin to look at and empty. (They
  used to be deleted after 14 days.) (WP-7.2)
- **Uploads are written safely and fingerprinted.** A file is streamed into a staging area, checked,
  and only then moved into place — a failed, rejected or interrupted upload never leaves a
  half-written file behind. Every upload now records its SHA-256 and SHA-1, and files from before
  this are fingerprinted in the background, a few minutes an hour. (WP-7.1)
- **Uploads can live on another disk** — set `PROMPTLY_UPLOADS_DIR` (an array, a NAS share) and keep
  the database on fast storage; the backup and restore scripts follow it. Backups now skip
  thumbnails and other files that can be regenerated. (WP-7.1)
- **pdf.js 5 → 6.4** for every PDF in the app, with its CMaps, standard fonts and image decoders
  served from Promptly itself — PDFs with Chinese, Japanese or Korean text, unembedded fonts or
  JPEG 2000 / JBIG2 images now show properly. (WP-6.5)
- **Versions start counting toward your storage** 30 days after this update ("Versions (free until
  …)" in the storage meter until then). (WP-6.2)
- **Restoring a document version is exact.** It used to paste the old text into the live document
  (losing formatting it couldn't paste); now the server puts the old version back as it was.
  (WP-6.2)

- **Turning on "Require two-step verification" now reaches people already signed in:**
  everyone without it (except the admin making the change) is signed out and sets it up
  when they sign back in. (R-190)
- **CSV user import runs in the background** and keeps its results — including the
  temporary passwords — for an hour, so a large roster no longer times out and loses
  them. Rows are checked with the same rules as the add-user form. (R-137)
- **One password rule everywhere.** The screens disagreed with each other and with the
  server (8, 10 and 12 characters); they now show what the server actually requires, and
  the trusted-device period is read from the server too. (R-194)
- **Chat says what a connector did:** "Home Assistant · Unlock · front door" instead of
  "ran 1 tool call", and actions that change something outside Promptly are marked.
  Command runs show the command's name. (R-166)
- **Command History records more:** Home Assistant satellite runs, near misses ("no
  exact match — nearest was …"), two commands claiming the same phrase, and crashes. It
  also says where a run came from (voice, satellite, the / menu, the library). If a shared
  command uses the same phrase as one of yours, yours now runs. (R-163, R-196)
- **The Home Assistant device picker** tells apart same-named devices in different rooms
  (and sends the room), says Lock/Unlock and Open/Close for locks and doors, no longer
  picks an action for you, and turns on "Ask before running" for locks, doors and alarms.
  Arguments are sent as the type the tool expects, so a brightness of 50 isn't "50".
  (R-164)
- **Dictation and voice mode no longer wait behind a meeting being transcribed.** Short
  clips have their own lane on the transcriber, and a slow one now says it's busy rather
  than unreachable. (R-197)
- **Voice mode turns don't get connector tools,** which could make a spoken reply claim
  an action it never took. Voice acts through your commands. (R-198)
- **The desktop composer has the phone's shape:** + (attach files, talk, subchat), the
  search and tools menu, then the mic and send. Enhance appears once you've typed
  something, and Queue only while a reply is coming in. They used to sit greyed out the
  rest of the time. (V5)
- **The sidebar footer is one account menu.** Your name opens Account, Admin, Archived
  chats, workspace invites, Feedback, Theme and Log out. Only the inbox keeps its own
  button. The footer used to be seven rows, about a third of the sidebar. (V6)
- **Usage now includes the work behind the scenes.** Chat titles, memory updates,
  compaction, prompt enhance, image descriptions, workspace Ask, meeting notes and
  automations all use the model too, but only the main chat reply used to count. They now
  count towards each person's usage and budget, without being counted as messages sent.
  (WP-1.5)
- **The Effort control is shown only where it works.** On direct Anthropic and Ollama
  connections it did nothing, so it's hidden there (refresh the provider's models to update
  existing ones). It now works with Google Gemini. (WP-1.5)
- **Ollama:**
  - the bundled Ollama gets a larger context window (8,192 tokens, set with
    `OLLAMA_CONTEXT_LENGTH`), so long prompts are no longer silently cut short;
  - the context meter shows each local model's real window;
  - "Refresh" picks up pulled models for every Ollama provider, not just the built-in one.
  (WP-1.5)
- OpenRouter's "Test connection" is quick again. It no longer downloads the whole catalog
  and every model's details just to count them. (WP-1.5)
- **Users an admin creates now choose their own password on first sign-in.** The flag was
  recorded but never enforced. It's on by default in the Create user dialog and can be
  unticked. (WP-1.5)
- **Setup wizard:**
  - it picks up where you left off after a reload;
  - the "Local" options are offered only when this install actually has Ollama, and the
    embedding model is downloaded and tested before it's switched on;
  - with an OpenAI key, OpenAI embeddings are one click;
  - you choose the default chat model for everyone;
  - the test email names the address it really went to. (WP-1.5)
- `.env` settings now reach Promptly. Only a handful of variables were passed into the
  containers, so documented options such as `COOKIE_SECURE` and the rate-limit settings had
  no effect. A provider key in `.env` now also loads that provider's model list at start-up.
  (WP-1.5)
- **Promptly opens faster.** The first page load downloads about a third less (1 MB down
  to 690 KB compressed). The charts library and the document editor were being fetched on
  every page because of how shared code was bundled; they now load only on the pages that
  use them. (WP-1.3)
- **Edit or regenerate any message, not just the last one.** Earlier versions stay
  available through the version arrows. You can also resend a message unchanged
  ("Resend"), and a question left without an answer offers "No reply yet — send again".
  (WP-1.3)
- **Your new message moves to the top of the screen, with room for the answer below.**
  Before, the reply streamed in below the visible area. (WP-1.3)
- **Long conversations stay smooth while a reply streams.** Each new word used to redraw
  every message in the chat; now only the reply being written is updated, and messages
  off screen aren't drawn at all. (WP-1.3)
- **A finished reply is ready the moment it's written.** The answer used to sit with a
  Stop button and no actions for seconds, or indefinitely if the provider stalled, while
  the chat's title and memory were worked out using the chat model. Those now happen just
  after; the title still appears a moment later. Both have time limits, and a model that
  goes silent for 5 minutes is treated as failed instead of holding the reply for up to
  half an hour. (WP-1.2)
- **Replies keep going if you leave straight after sending.** The answer used to start only
  once your browser picked up the reply, so a phone switched to another app right after
  Send got nothing. It now starts the moment you send. (WP-1.2)
- **Files, pictures and @-mentions stay part of the conversation.** "Summarise this
  contract" followed by "what does clause 7 say?" used to be answered without the contract,
  and the same went for screenshots and @-mentioned chats and files. Documents are now kept
  available for the rest of the chat, image descriptions are saved and reused, and
  @-mentions keep applying for the next several messages. Only the last 3 pictures are
  re-sent to the model, so long picture-heavy chats stop getting steadily more expensive.
  (WP-1.2)
- **Deep Research runs in the background.** It survives a reload or leaving the chat (come
  back and the progress is still there), Cancel actually stops it, and its full cost now
  counts towards usage limits. (WP-1.2)
- **"Delete forever" is recoverable for 14 days.** Permanently deleted files (Trash,
  Empty trash, a deleted user's files) are removed from disk two weeks later, so a
  mistake can still be undone from a backup. Admin → Backups shows how much space is
  waiting to be freed.
- **Drive trash empties itself after 30 days**, like workspace trash. Items used to stay
  in the trash, counting against your storage, forever.
- While Promptly restarts for an update, you see "Reconnecting…" instead of being sent
  to the sign-in screen with a session that was still valid. (R-246)
- The background worker now uses the backend's own image: one build per update, so the
  two can never run different code. It waits for database updates to finish before it
  starts. (R-243, R-244)
- Logs rotate on every container (10 MB × 5). A disk filled by logs can take the
  database down with it.
- Third-party images (nginx, Redis, Ollama) are pinned to a version line, and the live
  editing server's dependencies are locked, so an update brings no surprise upgrades.
  (R-243)

- **Your uploads are stored exactly as you uploaded them.** Photos used to be re-encoded
  on upload to remove their metadata, which altered the original, threw away its
  orientation (so phone photos could turn sideways) and took seconds per photo. The
  original is now kept byte-for-byte, location included, for you and the people you share
  with inside Promptly. Metadata comes off only where a photo leaves: share links, AI
  models and document images, all without touching the image itself. Photos uploaded
  before this update were already stripped, so their location can't come back.
- **Workspace export downloads straight to disk.** The browser fetched the whole zip
  into memory and gave up after five minutes; it now downloads from a short-lived link.
  (R-188)
- The new-workspace template list comes from the server, so the app and the backend
  can't disagree, and a template that fails part-way leaves a clean blank workspace.
  (R-204)
- **Workspace permission messages say what's actually shared.** They claimed members
  could see (and edit) every chat; chats stay private to whoever started them until
  they're shared with the workspace. (R-187)
- The workspace overview says "everything here is context" once instead of three
  times. (V11)
- **Back stays in the workspace.** Opening an item adds a history entry, so Back (and a
  phone's back gesture) returns to the previous item instead of leaving the workspace.
  (R-182)
- **Board edits show straight away.** A dropped card stays where you dropped it, renames
  appear as you type, and if a save fails the change is undone with a message (it used to
  fail silently). Reordering cards no longer re-embeds the board, and a burst of edits
  re-embeds it once. (R-170)
- Posting in a discussion that's part of the workspace's AI context no longer waits for the
  whole discussion to be re-embedded. (R-176)
- Workspace owners and admins can remove anyone's comment, as they already could in
  discussions; a card's activity entries ("moved to Done") can't be deleted by anyone.
  (R-202)
- Workspace exports include each canvas as an `.excalidraw` drawing, not just its text.
  (R-175)
- **A failed automation keeps what it did.** The steps that ran (including any cards filed
  or messages posted before the failure), which step broke, and the tokens spent are saved
  on the run; skipped and pinned steps no longer look like failures; "needs a look" runs can
  be exported and followed up like successful ones. (R-146)
- **Fair turns on the automation worker.** One person can have two runs going at once (the
  rest wait their turn), long meeting transcriptions take at most two slots, and the worker
  runs eight jobs instead of four — one person's burst or two long recordings no longer
  hold up everyone's morning digests. (R-151)
- Automation results keep one rolling inbox entry per automation, and can't push mentions,
  invites or assignments out of the inbox. (R-152)
- **Automations on a phone:** a workspace automation (and its failure notification) opens
  its runs page, where you can read reports, pause it or run it now; Advanced flows open on
  their runs rather than the desktop-only canvas, and new Advanced flows are offered on a
  computer only. (R-154)
- **The Automations page opens on Scheduled automations**, not on Prompts (snippets you
  insert with /), and remembers the tab you used last. (V13)
- Switching between a flow and its runs, or clicking a past run, keeps unsaved canvas
  edits, the tab warns before closing with unsaved changes, and **Run now** asks when the
  flow has changes that aren't saved yet. (R-149)
- The automation copilot knows the event trigger, connector actions and the Workspace step.
  (R-155)
- Changing the embedding model (not only its size) re-embeds everything: files, items, chats,
  memories and chat-search vectors. Until a row is re-embedded, search keeps to the current
  model's vectors instead of mixing two models' results. (R-317)
- Saving the embedding setup always makes one test call and rejects a model whose vectors don't
  fit; **Test** fails on a size mismatch, and `dimensions` is only sent when the model needs
  shortening. (R-333)
- Chat import: one batched write per chat, a savepoint per chat (a bad chat is skipped and
  named, not the whole file), chats already imported are skipped on a retry, and the upload no
  longer times out after 30 s. (R-309)
- Promptly's JSON chat export (v2) keeps regenerations and edits with their place in the
  thread, plus the model and reasoning per message; Markdown and PDF exports show the visible
  thread only. (R-307)
- Markdown-zip import into a workspace accepts up to 2000 notes (was 400) with a 200 MB limit,
  and shows what was skipped and why. (R-315)
- The workspace export copy says it's a readable export, not a restorable backup — full backups
  are in Admin → Backups. (R-327)
- Trash lists what you deleted, not every file inside a deleted folder, with where it was;
  restoring puts things back in the nearest folder that still exists and says where. A trashed
  folder's name no longer blocks a new folder with it. (R-209)
- "Modified" and Recent follow content changes only — starring or moving a file no longer
  changes them. (R-209)
- Drive no longer lists workspace text mirrors (sheet, canvas, board, roster, discussion,
  automations, chat transcripts) — they doubled up in Search and opened as raw Markdown.
- Thumbnails are rendered once and cached, revalidate with 304, decode big JPEGs at reduced
  scale, and have their own rate limit; a 1024 px size is available for previews. (R-207)
- The share picker lists people you already work with until you type, searches with at least
  two characters, and shows an email only when you typed it exactly. (R-217)
- Big folders render a page of rows at a time, and finished uploads refresh the list in batches
  instead of once per file. (R-214)
- Spreadsheets and whiteboards count toward storage at their real size (they were free); the new
  usage shows now, and the cap applies to it 30 days after the upgrade.
- Renaming, trashing, restoring or deleting a sheet or whiteboard — or its whole workspace — does
  the same to its file in Files.
- The collab server reaches the backend on an internal-only route with its own token
  (`COLLAB_INTERNAL_TOKEN`, derived from `SECRET_KEY` when unset) instead of `SECRET_KEY` itself.
- A spreadsheet save based on an older version than the one stored no longer overwrites it: when
  the tabs are the same the editor re-saves its live copy on top, and when someone else changed
  the tabs the editor shows their version instead of replacing it. Workbook saves are capped in
  size.
- **Recent includes files shared with you and workspace files you worked on.** It used to
  list only your own files by their last change. It now also lists every file you opened or
  edited (live edits count), each at its latest time, and drops a file once you lose access.
- **"Make a copy" of a document, sheet or whiteboard stays editable.** It used to make a plain
  file with no editor. An owner's copy also lands next to the original.
- Renaming a personal sheet or whiteboard in Drive renames it in the editor too. Deleting one
  forever from the trash removes its contents with it.
- **Shared is split into "With me" and "By me"** (plus a Links shortcut). Items you've only shared
  by link count as shared by you.
- **A folder shared with you opens properly** from Shared. It used to land in My files and fail
  (R-023).
- "Drive" now reads "My files" in breadcrumbs, the folder tree and the move picker.
- **The document editor and live collaboration are on current versions.** TipTap 2.27 → 3.31,
  Hocuspocus 3 → 4.7 (server and browser), and Node 20 → 22 for the frontend build and the
  collaboration server (Node 20 reached end of life in April 2026). Existing documents open
  unchanged — nothing is rewritten on open. Two things changed under the hood: the editor's
  menus position with Floating UI instead of Tippy, and the live-cursor CSS classes are now
  `collaboration-carets__*`. (WP-4.2)
- The Files editor page retries a busy or restarting server a few times before saying a file
  isn't available.
- **The document toolbar fits on one row.** Headings moved into a "Normal text" style menu and
  the less-used inserts (audio, YouTube, callout, divider, page break, formula, emoji) into an
  Insert menu, as in Docs. (WP-4.5)
- **One rule for who can open a file.** Downloads, previews and the new AI search now decide with
  the same check — your file, shared with you, or inside a folder shared with you — so search can
  never surface something you can't open. (WP-5.1)
- **The AI search index remembers where each passage is** — a PDF's page, a sheet's tab and row —
  so every file is re-read once after updating. (WP-5.2)
- **The AI search dialog answers straight away** — switches and choices change as you click
  instead of after the server replies (and change back if saving fails). (WP-5.2)

### Fixed
- Two dialogs open at once (one opened from another) now each have their own name for screen
  readers — they shared one, so the second was announced with the first's title.

- **CI passes again.** Every run since v0.8.2 had failed: the frontend lint stopped on a
  control-character regex (deliberate, now marked so), and the backend tests couldn't start the app
  without a `SECRET_KEY` (the test setup now makes a throwaway one) and lacked the system tools the
  backend image has (ffmpeg, exiftool, Pango and fonts, restic, a matching `pg_dump`) — CI installs
  them now. The workflow's actions are on their Node 24 releases (v7) and the frontend builds on
  Node 22, as its image does.
- **The off-site backup no longer copies half-finished big uploads** (and now leaves out import
  archives too): they're temporary and could be many gigabytes. (WP-10.1)
- **Times shown in your own time zone.** Promptly now remembers your browser's time zone when you
  haven't set one, so the assistant knows your local time, and photos without a time zone of their
  own (screenshots, scans, dates you correct) land on the right day in Photos — they used to follow
  UTC. Changing your time zone moves them. (WP-9.3)
- **Photos from cameras that don't record a time zone showed at the wrong time.** Their clock
  was read as UTC and then shown in your time zone, so a photo taken at 10 pm could land on the
  next day. It's now read as your zone, so it shows the time on the camera's clock, and
  changing your zone keeps that time. Camera Uploads also sorts a photo with no date of its own
  into the month in your zone, not UTC's. (WP-10.3)
- **A new album could be missing from Albums** for up to half a minute when it was made while the
  album list was still loading in the Add to album dialog. (PH-3)
- **A photo's info showed a different time from the viewer** for photos without a time zone of
  their own (screenshots, uploads with no date): the info used UTC. It now shows the same time
  as Photos does. (PH-2)
- **Automations can't reach Promptly's own services by name, even where the name doesn't resolve.**
  The internal-service check ran after the DNS lookup; it now refuses the name first.
- **Uploading a text file that was really binary answered with an error** although the file was
  saved: its search text held bytes the database can't store, and the error handling then failed
  too. The text is cleaned and the upload succeeds. (WP-8.4)
- **Zipping a folder flattened every folder inside it into one**, skipped files that had only been
  shared with you, and anything over roughly 40 MB never finished. (WP-7.6)
- **Rows with a sharing badge pushed their Kind / Modified / Size columns out of line.** (WP-7.6)
- **A row's menu could close the moment it opened** when the list nudged its own scroll position;
  menus now close when you scroll. (WP-7.6)
- **Two uploads finishing at the same moment could take someone over their storage limit** — each
  checked the limit against the same usage. They now take turns at the final check. (WP-7.1)
- **The Share dialog in the Docs editor showed the document's name with ".html" on the end.**
  (WP-6.6)
- **A Doc's PDF ignored everything about the page** and was always A4 with fixed margins and no
  page numbers; it's now made by WeasyPrint from the document's page setup, in the background
  worker. Russian, Greek, Chinese, Japanese and Korean text no longer comes out as boxes (the image
  now carries Liberation, DejaVu and Noto CJK fonts). (WP-6.4, R-080 for Docs)
- **Printing a Doc lost text colours and highlights** — everything was forced to black on white.
  It now prints as it looks, in the light theme, on the chosen paper and margins. (WP-6.4)
- **A PDF or page downloaded a second after an edit could miss it** — exports now read the open
  document's live state. (WP-6.4)
- **The file name box in the Docs / Sheets / Whiteboard header was white in dark mode.** (WP-5.5)
- **A tab added while someone else saved the same sheet could vanish** — the editor showed "Someone
  else changed this sheet's tabs" and replaced its copy with theirs. Now both changes are kept.
  (WP-6.3)
- **A version-history test failed when the suite ran between 5 and 15 minutes past the hour** —
  its "same hour" versions straddled two hours. (WP-6.1)

- **Pressing Stop just as a reply finished could save it twice**, the second copy marked
  "Stopped" and shown instead. The reply now counts as saved from the moment it's
  written. (WP-1.2 follow-up)
- **Users with an internal email address (like bob@corp.local) got an error on every
  sign-in**, and the add-user form refused addresses the CSV import accepted. Both now
  accept the same addresses, and nothing re-checks them on the way out. (R-136)
- **A failed token refresh signed you out** even when it was only a hiccup — a rate
  limit, a server error. Only a definite "no" from the server ends a session now, and
  turning off two-step verification says why you're back at the sign-in page. (R-142)
- **Connector setup mistakes gave "Internal Server Error".** A missing http://, a
  .local name the server can't look up, or a metadata address now says what's wrong and
  how to fix it, and retrying a slow create no longer makes a duplicate. (R-157)
- **The connector form:** changing the transport when editing was ignored, Test ignored
  the saved token, refresh and delete errors weren't shown, and slow creates timed out in
  the browser. A changed address or token re-reads the tool list. (R-158)
- **Connector tools from servers that page their tool list** were cut off after the first
  page, and an oddly shaped tool definition could break every Tools-on chat for some
  models. (R-160)
- **Command values were mangled:** "21.5" reached the tool as "21 5", "O'Brien's" as
  "o brien s" and "Café" as "cafe". They're now what you said; spoken numbers still
  become digits. (R-162)
- **Voice mode:** saying "no" to "did you mean …?" sent the word "No" to the AI; it now
  answers your original request. Replies no longer pause between sentences, and when the
  browser blocks audio you're told to tap, instead of voice mode quietly stopping. (R-165)
- **Admin alerts never pushed to phones,** and the test push counted registered devices
  rather than deliveries. It now reports what was sent, what failed and what was removed.
  Push notifications identify the server by an admin's email instead of
  admin@localhost. (R-167)
- **A failed "new chat" in a workspace's sidebar** said nothing. (R-199)
- **Selecting several files and pressing Trash, or restoring several from Trash, always
  failed** with a cryptic error. Only the per-row menu worked. A new test checks that no
  route can hide another one like this again. (R-024)
- **"Delete forever" in Trash deleted nothing**, though it said it had, and for folders
  it left broken files behind that could be restored but never opened. It now deletes
  for real and reports what was actually removed. (R-025)
- **Custom-model knowledge files and board-card attachments were being moved to the
  trash within hours.** The Chat Uploads cleaner only looked at chat messages and binned
  everything else uploaded the same way. It now leaves alone anything a model, a card or
  a workspace still uses, and anything uploaded in the last day (an attachment you
  haven't sent yet). Files it wrongly trashed are restored by this update. (R-026)
- **Card attachments**: teammates can now open them, and Download no longer opens an
  error page. (R-034)
- **Images pasted into a document went missing when the document moved.** They stayed
  in the old folder, invisible, and were trashed and deleted along with it. They now
  live with their document and go wherever it goes. Images already in that state are
  repaired, and folder share links no longer list them as stray files. (R-027)
- **A roster could wipe itself.** If it failed to load, it opened as an empty roster, and
  the next drag saved that over the real schedule. It now shows an error with *Try
  again*. Saves are refused if someone else changed the roster since you opened it, and
  a pending edit is saved when you switch away instead of being dropped. (R-035)
- **Compacting a chat after a regenerate or an edit could cut it down to its last
  message** and delete the rest. Compaction now works only on the conversation you can
  see, and other versions of the latest answer are kept. It also works in chats with
  custom assistants (it always failed there), and a failed auto-compact is reported
  instead of hidden. (R-018, R-020)
- **The document editor's offline mode could lose your work or duplicate the whole
  document.** When live editing was unreachable it loaded the saved copy *into* the
  shared document, which merged into a second copy on reconnect, and Save wrote a copy
  the next live edit overwrote. Now an unreachable document opens read-only on its last
  saved version. If the connection drops mid-session you can keep typing: your changes
  stay in the tab and sync when it comes back, and Save writes them into the document
  itself. Re-saving can't create duplicates. (R-022)
- **Meeting recordings interrupted by a restart stayed "processing" forever** and
  blocked new recordings in that workspace. They're now marked failed after the
  time limit, and can be cancelled. (R-240)
- **Automations interrupted by a restart re-ran from the first step**, repeating emails,
  webhooks and notes. An interrupted run is now marked as such and the next scheduled
  run starts fresh. The worker also gets two minutes to finish its jobs before it's
  stopped. (R-241)
- **Document previews and search could miss the last edits** if the backend was
  restarting when they were saved. Those saves are now retried, and a daily check
  catches anything missed. (R-249)
- Database updates now give up after 30 seconds if they can't get a lock, rather than
  hanging. Errors during startup after a database update are no longer hidden from the
  log. (R-250)
- Removed leftovers from the deleted Study feature: an unused nginx route that allowed
  inline scripts and framing, and its script file. (R-251)
- The backend's container healthcheck no longer fails when web search (SearXNG) is down.
  It now checks only that the app is up and can reach its database. (R-245)

- **Event-triggered automations couldn't be saved** ("Couldn't save the flow"). Saving
  also now picks up AI steps on every branch of a flow, not just the first path, so
  their connectors are attached. (R-009)
- **The schedule columns, not the flow, decided when an Advanced automation ran.** The
  Edit form rewrote a flow's prompt, model and schedule, Pause/Resume set webhook-only
  flows running daily, new flows ran a placeholder prompt at 09:00 before you'd built
  anything, and the list showed "Daily · 09:00" for webhook and event flows. Edit on a
  flow now opens the flow editor. Only flows with a schedule trigger run on the clock.
  New flows start switched off and switch on when first saved. The list shows how each
  flow actually starts ("On webhook", "When a file is added"). The Edit form also no
  longer resets an automation's notification and history settings. (R-010)
- **AI text with quotes or line breaks broke HTTP and MCP steps**, including the editor's
  own `{"key": "{{upstream_output}}"}` example. Values are now escaped for JSON, and a
  field that is a single `{{...}}` token holding a JSON list or object inserts that
  value. (R-012)
- **"Run to here" could time out, waited out Delay steps, and crashed on Memory
  steps.** Test runs stop after about two minutes with a clear message, skip delays,
  and Memory steps work in tests. (R-013)
- **One user's upload or chat could freeze everyone else's for seconds.** Stripping
  photo metadata, reading PDFs, re-preparing every image in a chat's history on every
  message, password checks, workspace exports, copying files, chat imports and some
  connector address lookups all ran on the backend's single event loop. They now run
  alongside it. Prepared chat images are also cached, so a conversation with photos
  isn't re-processed on every turn. (R-016)
- **Tables in note templates and automation notes showed up as `| a | b |` text.** They now
  arrive as real tables, and `~~strikethrough~~` works too. (V3)
- Phone photos sent to the AI arrive the right way up.
- **Opening a shared note, PDF or text file from a public link never got past "Loading…".**
  The page tried to re-read the file through a link type the app's security policy blocks,
  and a failure looked the same as still loading. Visitors now see the file, or a clear
  "couldn't be shown — use Download" message. Found by the new end-to-end suite.
- The close button on a board card's detail panel now has a name screen readers can
  announce ("Close card").
- **Stop threw away the reply you were watching.** Pressing Stop on an ordinary reply saved
  nothing, and pressing it just as a reply finished saved it twice, the copy marked
  "Stopped". What was written now stays, marked as stopped. (WP-1.2)
- **A reply that failed partway vanished.** When the provider returned an error, the
  connection dropped, or something broke on the server, the text already shown
  disappeared, sometimes with no error at all. It's now kept and marked as unfinished, with
  the error shown under it, and any files the reply had produced are kept too. (WP-1.2)
- **A failed or stopped Regenerate hid the previous answer.** If the new attempt produced
  nothing, the answer you had is put back. (WP-1.2)
- **Stop didn't stop multi-agent research.** The sub-agents kept searching and running up
  costs; Stop now ends them all. (WP-1.2)
- **A Deep Research report in an ongoing chat disappeared when it finished.** (WP-1.2)
- **Images that an AI had generated could make later messages fail.** Generated images and
  charts were sent back to the model as if they were part of its own replies, which OpenAI
  and Anthropic models reject. The model is now just told which files it produced. (R-046)
- **Older chats disappeared from the sidebar.** Only the 50 most recent loaded, and chats
  inside workspaces counted towards those 50, so busy workspace users saw hardly any.
  Folders looked empty when their chats weren't among them. The sidebar now loads older
  chats as you scroll, each folder loads its own chats when opened, and folder counts are
  the real totals. The Archive no longer stops at 200, and its search covers every
  archived chat. (WP-1.3)
- **One broken page took down the whole app.** Any display error replaced everything,
  sidebar included, and in the installed app there was no way out. Now only that page
  shows the problem, with "Try again" and "Go to chats", and going anywhere else recovers.
  A single message that can't be displayed shows its text instead of breaking the chat.
  (WP-1.3)
- **Links were lost when you had to sign in first.** Opening a link to a chat, file or
  workspace while signed out always ended on the chat page. You now land where the link
  pointed, including after two-step verification and single sign-on. (WP-1.3)
- **Many actions failed silently.** Pinning a chat, deleting a folder, and admin actions
  such as "Disable user" and "Log out everywhere" showed nothing when they failed. A failed
  action now always says so. (WP-1.3)
- Notifications are announced reliably by screen readers, stay up while you hover, focus
  or touch them, and any notification with a button (such as Undo) now stays for at
  least 10 seconds. (WP-1.3)
- **Enter sent the message while typing Chinese, Japanese or Korean.** Picking a word in
  the input method no longer sends or picks a suggestion. (WP-1.3)
- **Errors read "Request failed with status code 429" (or 403, 502…).** They now say
  what happened in plain words. A rejected first message in a new chat used to vanish with
  no error at all; it now stays on screen with the reason, ready to send again. Sends with
  large attachments get more time before giving up. (WP-1.3)
- **Voice mode never heard "yes".** When a spoken command asked "shall I…?", every answer
  counted as no, because the check for "yes" contained a stray invisible character. It
  now works. (Found by the code checker, which now runs clean.)
- **Light theme: orange and green text was too faint to read comfortably.** Accent-coloured
  and success text, and grey secondary text, now meet the WCAG AA contrast standard. Filled
  buttons keep the brand colour. (WP-1.3)
- **Keyboard and screen-reader fixes in dialogs.** A field set to be selected when a dialog
  opens now actually is. Closing a dialog returns you to the button that opened it. Escape
  closes only the top dialog, not every one that's open. Confirms for destructive actions
  start on Cancel, so a stray Enter can't delete anything. Secondary and plain buttons show
  a focus outline. On phones, the menu closes with Escape and can't be reached by keyboard
  or screen reader while it's closed. In the command editor, the "Insert text / Run an
  automation / Call a tool" buttons are announced by their own names. (WP-1.3)
- **The Windows installer failed straight away on the PowerShell that ships with
  Windows** (5.1); it needed PowerShell 7. It now works on both, checks Docker properly, and
  requires Docker Compose 2.24 or newer. (WP-1.5)
- **Opening Promptly by its network address (http://192.168.x.x) signed you out on every
  reload.** The session cookie was marked HTTPS-only, so browsers dropped it. It's now
  HTTPS-only everywhere except plain-HTTP addresses on your own network (`COOKIE_SECURE`
  can force it either way). The installers also print the network address. (WP-1.5)
- **A local Ollama wasn't detected on fresh installs, and the "Local (Ollama)" choice
  pointed at the wrong place.** The installers now wire up an Ollama running on the
  machine, and the wizard uses the address Promptly is actually set up with. (WP-1.5)
- **Create user ignored "Image generation", "Code execution" and private-network access.**
  A user meant to be restricted got everything. (WP-1.5)
- On phones, a non-admin with no model available is no longer sent to an admin page that
  bounced them straight back. (WP-1.5)
- **OpenAI's reasoning models (o3, o4-mini, GPT-5…) failed on every message.** They
  reject two settings Promptly always sent. (WP-1.5)
- **Only 20 Anthropic models were listed,** and several Claude models were shown with a
  1M-token context window when they have 200K. All models now load, and the window comes
  from Anthropic's own model list. (WP-1.5)
- **One "slow down" from a search provider switched web search off for a week.** A brief
  rate limit now just moves that provider to the back of the queue for the time it asks
  for. Only a used-up quota pauses it longer. A second key of the same kind (two Brave
  keys, say) is now tried when the first fails. (WP-1.5)
- **Errors now explain an empty account, a retired model, or a chat that's grown too long
  for the model,** instead of a rate-limit countdown or raw provider text. (WP-1.5)
- Deep Research, sub-agents and multi-agent research work in Custom Model chats. They
  failed every time. (WP-1.5)
- **An embedding model that was down slowed every chat turn by seconds to minutes.**
  After a few failures in a row it's now skipped for a minute, and lookups made while you
  wait for a reply give up after 5 seconds. Chat carries on without that context, as it
  did before, just without the wait. (WP-1.5)
- **Files, notes and memories saved without an embedding model were never caught up.**
  Workspaces showed "indexing" spinners that never stopped, and memories saved then were
  never found again. They're now indexed as soon as an embedding model is set up (or
  changed), and every night for anything an outage left behind. Until a model is set up,
  workspaces say "Search is off — no embedding model yet" instead of spinning. (WP-1.5)
- **Memory could forget something without telling you.** When a message made Promptly
  drop a saved fact, it did so silently. You now get a "Forgot: …" notice with Undo.
  Facts you pinned are never removed this way, and facts you added yourself only change
  when you correct them. (WP-1.5)
- **Memory Export saved an error instead of your memories.** The download carried no
  sign-in, so the "backup" was a 401 error page. It now downloads the real file.
  (R-264)
- **Turning memory off hid everything it had stored**, so you couldn't see, export or
  delete it. Stored facts now stay listed (and deletable) with memory off; only adding
  new ones and the AI tools need it on. (R-291)
- **Asking Promptly to "remember that…" could later lose the fact** to make room for
  new ones. Things you explicitly ask it to remember are now kept like facts you typed
  yourself. The memory list shows how full it is and warns when it's nearly full.
  (R-269)
- **Tidy up and plain-English memory edits said "nothing to change" when the AI's
  answer was simply cut off.** They now have more room, and say so when an answer is
  cut short — nothing is changed in that case. A failed model call in a plain-English
  edit now shows a clear message instead of a server error. (R-265, R-289)
- **Unrelated memories rode along on every chat.** With only a few facts saved, the
  closest ones were added to every conversation however off-topic. Facts that don't
  relate to the message are now left out. (R-296)
- **A failed Ollama download showed no error.** The progress bar vanished and Ollama's
  reason (usually a mistyped model tag) was lost. The Local Models panel now shows why
  the download failed. (R-278)
- **Local Models always said "No NVIDIA GPU detected", even on GPU installs**, and gave
  CPU-only advice. Only Ollama's own container can see the GPU, so the panel now shows
  the GPU as in use once Ollama has a model loaded on it, and says it can't tell rather
  than claiming there's none. (R-279)
- **New chats said "No model provider is connected yet" while models were still
  loading**, and kept saying it when the server couldn't be reached. They now say
  "Loading models…", explain a connection problem as one, and tell people without model
  access to ask an administrator. (R-284)

- **The context meter overstated how full a chat was.** It added up every request a turn
  made, so a reply that searched the web once showed about double its real size. It now
  shows the size of the request the reply was written from, broken down into
  conversation, instructions, tool definitions, and the date, memories and files looked
  up for that message. Large windows read "1M", not "1000k". (WP-1.4, V2, V15)
- **Every message carried more instructions than it needed.** Tool descriptions were sent
  three times over (in the tool definitions, then again twice in the instructions), and
  models that can't call tools were still told about them. The instructions now name the
  tools once and keep only what the definitions don't say. (WP-1.4)
- **Provider prompt caching never applied.** The current date and time, memories and
  retrieved files sat at the top of the instructions, so no two requests started the same
  way. They now come after the instructions that stay the same for the whole chat, so
  providers that cache prompts (OpenAI, DeepSeek, Gemini and others) can reuse that part
  — cheaper and faster replies. (WP-1.4)

- **A web search that found nothing showed a green tick** ("Searched the web"), over an
  answer the model wrote from memory. The activity card now says "Web search found
  nothing — answered without it", and each empty search reads "no results". (V1)
- **Chats could be titled "user: …"**. When re-titling a longer chat failed, the fallback
  title was the first line of the transcript, role label and all. A failed re-title now
  keeps the title the chat already has. (V4)
- **Links in replies and documents were hard to read on the light theme.** They now use
  the darker accent, as the rest of the accent-coloured text already did, and the send
  button reads as grey rather than a faded orange until there's something to send. (V14)
- **The Account page's address was `/account/security` whatever it showed.** It's now
  `/account`, and `/account/<section>` (for example `/account/memory`) opens at that
  section. Old `/account/security` links open at Security. (V25)
- **An open workspace kept reloading its heaviest data every 2.5 seconds** whenever it
  had a pinned image or no embedding model — those never finish indexing. And files or
  notes caught mid-index by a restart stayed "indexing" for good; they're now picked up
  again at start-up. (R-178)
- **Workspace settings could undo another admin's changes.** Every autosave re-sent
  every field, so fixing the title put back the old instructions, and an admin without
  access to the default model couldn't save anything. Only changed fields are saved now,
  and if someone else changed the instructions while you were typing you're asked which
  version to keep. Providers added in the admin panel can also be picked as a workspace
  default by everyone. (R-179)
- **Items couldn't be dragged into a notebook** (only next to one), and a notebook could
  be moved inside another. (R-181)
- **A workspace that failed to load spun for ever**, the workspace list said "Create
  your first workspace" when it couldn't load, and a failed delete did nothing. Each now
  says what happened, with a way back. (R-182)
- **My Work kept cards finished in a custom "done" column**, and cards from boards in
  the trash, whose links went nowhere. (R-184)
- **Workspace chats could miss the big reference files** in a note-heavy workspace:
  retrieval spent its slots on notes and boards already included in full. Content the
  chat can't use (switched off, private, in the trash) also no longer pushes a workspace
  into retrieval mode. (R-185)
- **Search (⌘K) embedded the same query once per workspace**, one after another, on
  every pause in typing. It's embedded once (and remembered briefly), and a newer search
  cancels the one in flight. (R-186)
- **"New advanced automation" created a live daily 9 am job** with a placeholder prompt
  that ran and notified even if you walked away. It now starts switched off until the
  flow is first saved, uses the workspace's model, and says if creating it failed.
  (R-189)
- **Workspace counts were wrong:** pinned files always counted 0 (so a workspace of PDFs
  showed "get started"), rosters and discussions weren't counted, and trashed items and
  other people's private chats were. (R-203)
- Creating a second workspace with the same name as one you already have (including a
  duplicate or a re-import) failed.
- **A meeting recording interrupted by a restart blocked new recordings** in that workspace
  and was never marked failed. Uploads without a model to write the notes with are now
  refused up front instead of after an hour of transcription. (R-133)
- **Renaming a board column, label, checklist item or field lost characters** while you
  typed, and each keystroke re-embedded the board. They save when you finish. (R-169)
- **Due dates were a day off** for the AI, `query_board` and the card activity log in
  Australia and other zones ahead of UTC, and AI-created cards could land on the wrong day
  in the Americas. Dates now use your own timezone. (R-173)
- **Deleted sheet cells could come back for everyone** after the sheet was emptied and
  reopened, and every open copy of a sheet re-saved the whole workbook after each edit
  someone else made. (R-171)
- **Canvases kept every image ever added**, including deleted ones and the originals that
  "Remove background" replaced, so image-heavy canvases kept growing. Unused images are now
  removed (after a day, so undo still works). (R-175)
- **Board paper cuts:** marking a column "Done" now updates the cards already in it;
  deleting a column moves its cards to the first column (and asks first); duplicating a
  board keeps cards' custom-field values; deleting a duplicated card no longer removes the
  original's attachments from search; AI-added cards land in the board's first column even
  without a "To do". (R-201)
- **Boards, notebooks and discussions were created without a creator**, so they had no
  attribution and a board could never be made private. Existing ones are attributed to the
  workspace's owner.
- The card dialog closes with Escape. (R-202)
- **A server restart could run an automation's steps twice** — a retried job re-ran the
  whole flow, repeating cards, notes, messages and outbound requests. A run is claimed
  exactly once and an interrupted run isn't retried. (R-147)
- **`{{date}}` and `{{time}}` were UTC**, labelled with the schedule's timezone, so an 8 am
  Sydney automation was dated the previous day at 21:00. They're now in the schedule's
  timezone. (R-148)
- **Large webhook bodies broke field access:** past 400 values in the whole context, later
  `{{json.*}}` references silently stayed as literal text. Each payload now has its own,
  larger allowance, and a step that used a variable with no value shows it. (R-150)
- "File into folder" on note and sheet outputs offered nothing — it listed folders, which
  were replaced by notebooks. It lists notebooks now. (R-155)
- Restoring an earlier version of a flow left the editor's cached copy stale. (R-155)
- **The backend test suite could hang indefinitely**: a background write cut off at the end of
  one test kept a lock that blocked the next. (test infrastructure)
- The ChatGPT importer brought in the drafts you'd regenerated away and dropped the rest of the
  chat; it follows the branch you kept. Reasoning, custom-instruction and tool-call rows no
  longer import as blank or stray bubbles, and citation glyphs are removed. (R-306, R-313)
- Claude imports keep pasted and uploaded document text, artifacts and the branch you kept.
  (R-330)
- A Markdown chat transcript containing `## User` inside a code block split into the wrong
  messages on import; `---` rules were deleted and Sources folded into the text. (R-325)
- A small zip that expanded to gigabytes could take the server down on import. (R-308)
- Imported chats kept their original title only until the next message. (R-328)
- Workspace editors couldn't import chats into a workspace they can add chats to. (R-326)
- The "Import complete" notification never fired, and chat export/import never reached the
  audit log. (R-316)
- An indexed chat attachment vanished from the answer when the embedder was down or had been
  switched: retrieval now has a keyword arm and falls back to the file's text. Indexing an
  attachment on send no longer holds the request past the client's timeout. (R-319, R-320)
- Ask and workspace search say when meaning-based search is unavailable instead of answering
  "couldn't find anything"; Ask answers from the workspace content instead. (R-322)
- Interrupted or failed indexing of boards, sheets, rosters, canvases, discussions and chats
  was never retried. (R-321)
- One message the embedder rejected stalled chat-search indexing for good, and the indexer
  re-scanned every message each minute; it now marks bad rows, looks only at what changed, and
  yields to chat queries. (R-323, R-332)
- Embedding calls could wait ten minutes on a dead provider, each call opened a new HTTP client,
  and a disabled provider kept being called. (R-318, R-324, R-336)
- Re-indexing a file briefly left it with no chunks, and two overlapping re-indexes could mark
  an indexed file "failed". (R-334)
- Small search scopes on a busy instance could return too few vector matches. (R-335)
- Markdown → note conversion (vault imports, workspace templates, automation output notes)
  drops YAML front matter and renders GFM tables, ~~strikethrough~~ and `- [ ]` task lists as
  real blocks instead of literal text. (R-314)
- Markdown-zip import: top-level folders become notebooks, Notion's page ids are stripped from
  titles, a Promptly workspace export's chats and canvases are skipped (not turned into notes),
  and conversion no longer blocks the server. (R-315, R-327)
- The workspace export's chat transcripts held every regenerated version; they hold the visible
  thread. Other members' private chats are never included. (R-307, R-312)
- Memory import restores each fact's source, usage count and dates, and a richer imported fact
  replaces a shorter existing one instead of being dropped. (R-329)
- An image over 80 megapixels attached to a document gave a server error and left its bytes on
  disk outside any quota; it's refused with a clear message, and a nightly sweep collects blobs
  no file points at. (R-206)
- Photo folders showed random tiles as generic icons when thumbnails hit the rate limit; tiles
  load a few at a time and retry. (R-207)
- Trashing a workspace's folder from Files silently broke its notes and files, and emptying the
  trash destroyed them; Files leaves workspace folders to the workspace and says so. (R-215)
- Restoring a file whose folder was still in the trash made it vanish into that folder. (R-209)
- The Files app's install scope was ignored, so the two installed apps fought over links; it
  opens inside /files/ now and no longer locks portrait. (R-211)
- On phones, a single selected file showed no actions and grid menus needed a hover. (R-210)
- The workspace upload pickers offered .docx, .rtf and .html, which were always rejected after
  uploading. (R-212)
- After sharing, copying to My files or saving to Drive, lists and the storage meter stayed
  stale. (R-216)
- Removing someone's access (a share, a workspace membership, or edit rights) now cuts their
  open editing session at once; it used to last until their next token refresh.
- The backend test suite could hang waiting on a re-index left over from an earlier test.
- **A blip in the connection no longer takes a document away.** A failed sign-in refresh for
  live editing — a backend restart during an update, a laptop waking up — replaced the document
  with "Collaboration unavailable" until it was closed and reopened, and disabled Save and
  Download. Now it retries in the background with a "Reconnecting…" note while you keep the
  document and your edits. Only a document you really can't open shows an error. (R-221)
- **"Saved" now means saved.** The save chip used a timer, so typing offline showed a green
  "All changes saved". It now follows what the server has confirmed: "Saving…" until it has
  every change, "Saved" once it does, and "Offline · 3 unsynced changes" while disconnected. A
  manual Save counts until your next edit. On a phone it shows as an icon. (R-224)
- **AI Enhance could overwrite the wrong text.** If anything was typed before the selection
  while the rewrite was being written (by you or a collaborator), Replace deleted the wrong
  span. The selection is now tracked through every edit. If the text itself changed, Replace
  steps aside and offers **Insert below** instead. Selections that are too long get a clear
  message, and Enhance works without first picking a model in a chat. (R-222)
- **Renaming a workspace note from its title failed** with "Rename failed" for everyone. The
  title now renames the workspace item (and its file). Viewers can't edit it, the editing
  toolbar is hidden from people who can only read, and saving no longer makes an editor's
  screen act as if they owned the document. (R-218)
- **Esc closes the menu, not the document.** Esc used to close the whole document when it was
  meant for the slash menu, emoji picker or spellcheck suggestions. Leaving with edits that
  haven't reached the server now asks first, and so does closing or reloading the tab. (R-225)
- Upload, rename, save and download errors in documents now say why (too large, over your
  storage limit, not allowed) instead of "Request failed with status code 413". (R-235)
- **Live edits are now credited to whoever made them while they're still editing.** The
  collaboration server only noted a document's editor when they closed it. So a long session
  showed up in Recent as "edited" late or not at all, and snapshots could go unattributed. (WP-4.2)
- The editor no longer runs its own undo history alongside the collaborative one for a moment
  when a document opens. Two undo stacks over one shared document can corrupt it. (WP-4.2)
- **Exports are up to date and complete.** HTML, Markdown and PDF downloads were built from the
  last saved copy, so they could miss the last few seconds of typing. They now come from the
  document as it is. PDFs and web pages carry their images (PDFs dropped every one). The web
  page is a real standalone page with a title and readable styling, and Markdown keeps
  checklists as `- [x]` / `- [ ]`. The PDF renderer refuses any remote fetch outright. (R-219)
- **Sheets keep their look on the way in and out.** Importing an .xlsx into a sheet, and
  downloading a sheet as .xlsx (Download, Export, the sheet's .xlsx button), only carried values
  and formulas. Formatting, merged cells, column widths, borders, frozen rows and dates now come
  across both ways, numbers are right-aligned as they are in Excel, and the in-sheet Import also
  takes .ods files and says what it couldn't bring over. A downloaded sheet asks Excel and
  LibreOffice to recalculate its formulas when it opens. CSV import no longer turns codes like
  `00123` into numbers. (WP-4.4, R-132)
- **Exported sheets and whiteboards get the right file name.** Export on a sheet's or
  whiteboard's page saved the file as `name.sheet` / `name.whiteboard`, which nothing could
  open. It now uses the name the server gives it (`name.xlsx`, `name.excalidraw`).
- **Text colours, highlights, alignment and fonts stay put.** The saved copy behind previews,
  downloads, version history and restores blanked every inline style, so colours "randomly
  disappeared" and a restore removed them for good. Styles the editor makes are now kept, and
  anything else is still refused. Merged table cells also kept their spans only in the live
  editor — previews, exports and the Word download now keep them too. (R-223)
- **Pictures in documents keep working.** Each embedded picture or recording carried a permanent
  key in its link: changing the server's secret broke every image on the instance, a copied
  note's pictures depended on the original (and vanished for anyone who couldn't open it), and
  a former collaborator's link worked forever. Documents now store just the picture's address
  and readers get links that expire after a few hours; a copy gets its own pictures. Existing
  documents keep working. Pictures deleted from a document are cleaned up after a week instead
  of using storage forever. (WP-4.6, R-228)
- **Typing stays smooth in long or busy documents.** The editor redrew its whole window on every
  keystroke and on every collaborator's cursor move, and the spell checker re-read the entire
  document each time. Now only the toolbar parts that change redraw, and spelling re-checks just
  the paragraph being edited (remembering words it has already checked). (R-234)
- **Phone editing.** The document toolbar is one row that scrolls sideways (it wrapped to about
  three) and sits just above the keyboard while you type; version history stacks the list above
  the preview on a small screen. (R-231)
- **Search and previews keep up with documents.** Saving a document's searchable copy is now
  strictly in order (a slow save could land after a newer one), written in one step, and a
  note re-indexes for workspace answers once you pause typing rather than every few seconds.
  (R-233)

### Removed

- An unused built-in list of suggested Ollama models (and its API route); the Local
  Models panel links to ollama.com/library instead. (R-305)
## [0.8.9] - 2026-09-16

### Fixed

- Models: vision support no longer depends on someone remembering to re-fetch
  the model catalog. The flag is cached on the provider row, so it was only ever
  as current as the build that wrote it — a model that gained vision kept
  reading as text-only until an admin re-fetched, which nobody thinks to do
  because the UI states it as fact. It now falls back to live id-based detection
  the same way the context window and reasoning flags already did, so a deploy
  is enough. This is why the DeepSeek fix appeared not to work twice.

## [0.8.8] - 2026-09-16

### Fixed

- Files: PDF previews render again. nginx's stock `mime.types` has no entry for
  `.mjs`, so pdf.js's worker — the one asset shipped with that extension — was
  served as `application/octet-stream`, and browsers refuse to execute an ES
  module that isn't a JavaScript type. It surfaced as "Failed to fetch
  dynamically imported module", which is misleading: the fetch returned 200.
  **After deploying, affected browsers need a hard refresh** — the bad response
  was cached under `immutable` for a year and the filename hash doesn't change.

## [0.8.7] - 2026-09-10

### Fixed

- Models: DeepSeek's `deepseek-flash` (V4.1-Flash, released 2026-09-10) is now
  detected as vision-capable. It has native multimodal understanding but dropped
  "vision" from its name, which defeated the rule added six days earlier — so
  the whole hosted `*flash*` family is matched now, including the
  `deepseek-v4-flash*` ids that DeepSeek keeps as aliases routed to V4.1.
  Refresh the provider's model list to pick it up.

### Added

- Admin → Analytics: **Response quality**. The thumbs on assistant replies have
  been collected since Phase 2.5 and read by nothing — they now show up as
  up/down per model, worst down-rate first, so "which model is letting people
  down" is a glance rather than a hunch. The rate is against *rated* replies,
  not everything sent, and replies are attributed to the model that actually
  produced them rather than whichever the conversation currently has selected.
- Admin → Analytics: **What people said** — the notes left on a thumbs-down.
  Counts tell you which model is failing; only the notes tell you how. Shows
  the note and the model, never the message content.

## [0.8.6] - 2026-09-08

### Added

- Commands: a **History** tab in Automations showing what has run recently — the
  command, what was actually said or typed, whether it came by voice or typing,
  and whether it worked. Entries survive the command being renamed or deleted.
- Commands: **share a command with everyone on this instance** (read-only for
  everyone else). Sharing shares the phrasing, not the access — whatever the
  command points at is still checked against whoever runs it.
- Voice: **"Did you mean…?"** — when nothing matches but a command is close, it
  asks instead of going silent. Only ever a question; it never runs on a guess.

### Fixed

- Models: DeepSeek's `deepseek-v4-flash-vision-exp` is now detected as
  vision-capable, so attaching an image no longer shows the "this model can't
  see images" warning. Refresh the provider's model list to pick it up.
- Voice: an unanswered spoken confirmation now expires after 20 seconds instead
  of waiting forever and consuming the next unrelated thing you say.
- Commands: a phrase slot no longer swallows a whole clause — "turn off the
  kitchen and the bathroom lights" no longer matches "turn off the {room}
  lights" with a room name that can't exist.

## [0.8.5] - 2026-08-31

### Changed
- **Picking a device now hides the arguments you no longer need.** Once
  you've chosen a device, the fields that only exist to say *which
  thing* — area, floor, domain, device class — fold away behind "target
  it another way", leaving a single line: "Targeting Kitchen Lamp".
  Arguments that are real parameters of the action, like brightness or
  volume, stay on screen, because no device picker can know what you
  meant by those.

### Fixed
- **Picking a device no longer leaves a contradictory target behind.**
  Choosing a device filled in its name but left any area or floor you'd
  already typed, so Home Assistant received two different ways to find
  the same thing and could only do as it was told. Picking a device now
  replaces the targeting rather than adding to it.

## [0.8.4] - 2026-08-31

### Fixed
- **The device list reads Home Assistant's real response.** HA returns
  its device list as a JSON object whose `result` field is a *string*
  containing the whole list — so every parser walked the JSON correctly
  and found nothing, because the devices aren't structure, they're text
  inside it. Embedded documents are now unwrapped and parsed. Found
  because the picker showed the raw response instead of claiming there
  were no devices, which is the only reason it took one look rather than
  a debugging session.

## [0.8.3] - 2026-08-31

### Added
- **Pick a device, then what to do to it.** Building a Home Assistant
  command no longer means knowing HA's intent vocabulary and typing an
  entity name by hand. Choose the connector and your devices are listed —
  "Kitchen Lamp — Lounge Room (light)" — and picking one offers the
  actions that make sense for it in plain English: Turn on, Turn off, Set
  brightness. Choosing an action fills in the tool and the device for
  you. Home Assistant already publishes this through its own
  `GetLiveContext`, so nothing extra needs enabling.
  - The actions offered are filtered against the intents your Home
    Assistant actually publishes, so the list can never offer something
    that would fail — and it stays a shortcut over the tool picker, not a
    replacement. An unusual device, a connector with no device list, or
    an action we haven't mapped all fall back to choosing the tool by
    hand.
  - If the device list can't be read, it says so and shows what came
    back, because "no devices exposed" and "unreadable response" look
    identical from the outside and need opposite fixes.

## [0.8.2] - 2026-08-31

### Fixed
- **You can now say *which* device a command acts on.** Home Assistant
  exposes intents — `HassTurnOff` — rather than one tool per device, so
  the lamp is an *argument* to the tool, not something you pick from the
  tool list. The editor didn't ask for those arguments, which left you
  able to build a command that says "turn something off" without ever
  saying what. Choosing a tool now shows a field for each argument it
  declares, marks the required ones, and offers a dropdown where the tool
  gives a fixed set of choices. A phrase slot of the same name overrides
  the fixed value when spoken, so one command can cover every room.

## [0.8.1] - 2026-08-31

### Fixed
- **Paste the token, not "Bearer <token>".** Connectors that authenticate
  with an `Authorization` header now add the `Bearer` scheme for you —
  what you copy out of Home Assistant or GitHub is the token, and having
  to know you must type a word in front of it produced a 401 that reads
  exactly like a bad token. The field used to say `Bearer …`, which made
  the app the source of the confusion. A value you supply with its own
  scheme (`Basic …`, `Token …`) is still used as-is, and headers like
  `X-API-KEY` are never touched. It's applied when the request is sent
  rather than when you save, so a connector already saved with a bare
  token starts working without being re-entered.
- **Connector errors say what actually went wrong.** "Couldn't list
  tools: unhandled errors in a task group" was the app reporting the
  wrapper around the real error rather than the error. It now names the
  cause — `404 Not Found`, `401 Unauthorized`, `All connection attempts
  failed` — which is the difference between knowing it's the URL, the
  token, or the server, at the one moment that matters.

## [0.8.0] - 2026-08-31

### Added
- **Command library.** One place for the things you've taught
  Promptly to do, whether you type them or (later) say them out loud. A
  saved prompt and a voice command turn out to be the same object with
  different action types — a prompt inserts text, an automation runs a
  flow, a tool command calls a connector — so they now live in one table
  behind one matcher, rather than two features that would have drifted
  apart. Your existing saved prompts are copied in automatically and keep
  working exactly as they do today; the old table is left untouched so
  nothing is at risk. Find it under **Automations**, which now has
  three tabs: Prompts, Commands, and the Scheduled flows that were
  already there.
  - **The matcher refuses to guess.** Matching is exact after
    normalisation: case, punctuation, accents, and filler like "Promptly,
    please…" are all levelled, so one phrase covers how people actually
    talk — but there's no fuzzy matching, no edit distance, and no "did
    you mean". Two commands claiming the same phrase match *nothing*
    rather than the app picking one. This sits in front of things that
    turn off lights and eventually unlock doors, where being right 95% of
    the time means doing something nobody asked for one time in twenty.
  - **A command never grants new capability.** It's a shortcut to
    something you could already do, so it's checked against the *target*
    every time it runs — you own that automation, that connector is
    switched on — rather than being trusted from when it was created. A
    command whose automation was deleted says so instead of looking like
    it worked, and switching off a connector switches off every command
    that used it without anyone hunting them down.
- **`/` in chat now runs commands, not just inserts prompts.** The same
  menu holds both: a prompt inserts text you then edit, exactly as
  before, while a command *does something* — runs an automation, calls a
  connected tool. Action rows are marked, say what they'll do before you
  pick them, and confirm before anything happens, because the difference
  between the two is a paragraph appearing versus a garage door opening.
  A voice-only library would be invisible — you'd have to remember what
  you set up and phrase it exactly right — so the typed menu is what
  makes it discoverable, and it ships first.
- **Commands you run from a chat land in the transcript.** Running one
  from `/` now records it as an activity card in the thread — the same
  card the assistant's own tool calls use — so the chat shows what
  happened instead of a toast that vanishes. Failures are recorded too,
  with the reason: a command that silently did nothing is the worst
  outcome, because you can't tell whether it fired. Runs from the library
  still just report back, since there's no thread to write to.
- **Home Assistant is now a connector you can add.** Pick it from the
  preset list in Settings → Connectors, paste a Long-Lived Access Token,
  and its devices become tools Promptly can call — which is what makes
  "turn the garage lights off" possible as a command. No bespoke
  integration was needed: Home Assistant already ships an official MCP
  server. What was missing was the **SSE transport** — Promptly only
  spoke streamable-HTTP, and HA (like plenty of other real MCP servers)
  speaks SSE. Both are supported now, picked per connector, with
  streamable-HTTP staying the default so existing connectors are
  untouched. Home Assistant on a LAN address works as-is.
- **Voice runs commands now.** The hands-free voice mode checks your
  command library before it asks a model anything. Say a phrase you've
  saved and it just happens — and because Whisper, the matcher and the
  speech reply all run on your own machine, and the action is a call on
  your own network, a matched command never touches a cloud API at all.
  Only speech that matches nothing falls through to the model, which is
  where any real waiting happens. Failures are spoken, not swallowed:
  across the room you can't see a toast, and a voice turn that goes
  quiet is indistinguishable from one that didn't hear you.
- **Commands that change something ask first, automatically.** Connectors
  tell us which of their tools alter the world rather than just reading
  it, and Promptly now uses that: pick one for a command and "ask before
  running" switches itself on, with the tool marked in the list. You
  shouldn't have to know which of a hundred Home Assistant services is
  the one that opens a door. Turning it back off stays your call, and
  picking a harmless tool afterwards never quietly un-guards a command
  you deliberately guarded. The model still can't call those tools at
  all — a shortcut you wrote and said out loud is a different thing from
  a model deciding on its own.
- **Home Assistant voice satellites can run your commands.** Promptly
  now speaks the Wyoming protocol as an intent handler, so the wall-
  mounted boxes and ESP32 satellites people already own can reach your
  command library — no Promptly hardware, no satellite to install. Home
  Assistant keeps doing the part it's good at (wake word, microphones,
  audio); Promptly does the part only it can (your commands, your
  documents). **Off by default, and it must stay that way unless you've
  read why**: the Wyoming protocol carries no authentication, so anything
  that can reach the port can run the acting user's commands. Keep it on
  a trusted network. It only ever runs commands and never a chat turn,
  so an exposed port can't be used to read documents or spend tokens,
  and speech it doesn't recognise is handed back to Home Assistant
  rather than answered.
- **Commands with numbers in them work when spoken.** Speech-to-text
  writes numbers as digits — "channel four" comes back as "channel 4" —
  so a phrase you'd written in words matched when typed and silently
  never fired when said out loud, which looks like voice being broken
  rather than the phrase being wrong. Number words and digits are now
  levelled to one form on both sides, the same way case and punctuation
  already were.
- **Spoken replies own up to not knowing.** Voice already answered in a
  sentence or two with no markdown; four rules were missing, and each
  only started to matter once answers began coming from your own
  documents. It now says so plainly when something isn't in what it was
  given, rather than filling three seconds with a confident guess — in
  voice there's no screen to check an answer against, so a plausible
  invention costs far more than it does in text. It also stops reading
  citation markers, filenames, paths and ids aloud, and speaks numbers
  and times the way a person does rather than as digits and ISO dates.
- **"Ask before running this one" is now per command, off by default.**
  Every side-effecting command used to confirm, which is the wrong shape
  — a dialog on every light toggle just teaches people to dismiss
  dialogs, so the one that mattered gets dismissed too. Tick the box for
  the garage door and leave it off for the lights. The flag governs both
  the typed and spoken paths, so a command can't be the kind that asks
  in one place and not the other. Spoken confirmations are asked out
  loud (a dialog is no use across the room), and anything that isn't a
  clear "yes" cancels.
- **Pick a tool from a list, not a UUID from an API.** Building a
  tool-calling command used to mean typing `<connector-id>:<tool-name>`
  by hand, which meant digging a UUID out of an admin endpoint first.
  It's now two dropdowns — connector, then tool — with the tool's own
  description underneath and a manual Refresh, since catalogs change
  when an admin adds a connector, not while you're filling in a form.
  The list shows only what you could already call by asking in a chat,
  so building a shortcut never reaches further than you can.
- **The library warns you when two commands share a phrase.** Promptly
  refuses to act on an ambiguous phrase rather than guessing which you
  meant, so a duplicate is a command that silently never fires. Both are
  now flagged in the list, because from the outside a command that does
  nothing looks identical to a broken app.
- **Automations works on a phone.** The page was desktop-only because of
  its flow canvas, but Prompts and Commands are things you reach for on a
  phone. The gate moved down to the canvas itself — everything else,
  including runs and pause/resume, now works on mobile.
- **The assistant can write to your memory itself.** Two new tools —
  `remember` and `forget` — let the model save a durable fact the moment
  you state it, and correct or drop one that's no longer true. Until now
  memory could only be written by a post-turn extraction pass sitting
  behind a phrase-matching gate, and the model itself never touched the
  store. Memory work runs silently — no tool card, no "ran 1 tool call" —
  because it is plumbing, not work worth narrating. Everything saved is
  still listed and editable in Settings → Memory. Advertised only when you
  have both memory and the Tools switch on, and never when memory is off.
  **Self-managed mode keeps its promise**: the tools are available there
  so an explicit "remember that…" works, but the assistant is instructed
  not to save anything you merely mention — automatic capture stays
  exclusive to Auto.

- **Edit your memory by describing the change.** Settings → Memory takes a
  plain-English instruction — "forget everything about my old job at Acme",
  "change my name to Tris" — and shows exactly what it would add, rewrite
  and remove before anything happens. Editing one row at a time is fine
  for a typo and tedious across a store of two hundred. Nothing is written
  until you press Apply, and every id in the plan is re-checked against
  your own memories server-side rather than trusted from the browser.

### Removed
- **The separate saved-prompts store is gone.** Its rows moved into the
  command library in this same release and nothing has read the old table
  since, so the table and its endpoints have been removed. Rolling the
  migration back re-creates them and copies your prompts back, including
  any written after the switch.

### Changed
- **Deep research reads its sources in parallel.** Each research angle
  fetched its two full-page sources one after the other — up to ~25
  seconds of serial waiting per angle on slow or anti-bot-walled pages,
  gating the gap-check phase on the slowest chain. The reads within an
  angle now run concurrently.
- **The assistant can look up what it doesn't have in front of it.** Only
  a handful of your saved facts are injected into any given chat — the
  ones judged relevant to what you just said — but nothing told the model
  that, so "what do you know about me?" was answered confidently from a
  sample of ten out of a possible two hundred. The injected block now says
  how many facts it is a selection of, and a new `recall` tool searches
  the rest. Read-only, and silent like the other memory tools.
- **Saved facts say how they were learned, not just when.** Memory has
  always recorded whether you stated something outright or it was picked
  up from conversation, and the prompt threw that away — so a month-old
  inference arrived with exactly the same authority as something you
  typed, with nothing to break the tie when they disagreed. Each line now
  reads `(stated, Aug 2026)` or `(inferred, Aug 2026)`.
- **Pinned memories no longer crowd out relevant ones.** Pinned facts are
  injected into every chat unconditionally, and they were drawing from the
  same ten slots as relevance — so pinning ten facts silently switched
  semantic retrieval off entirely, and pinning twenty doubled the injected
  block on top of that. Nothing in the UI hinted that "always keep this in
  mind" had a cost. Half the slots are now reserved for relevance, and
  pinning is capped at 12 with an explanation when you hit it.
- **Memory eviction now discards the stalest fact, not the least-injected
  one.** At the 200-fact cap the victim was chosen by an injection
  counter — which is incremented *by* injection and rewarded *by* the
  retrieval ranking, so a fact that kept being injected kept being
  protected whether or not it ever helped, while a genuinely useful fact
  that only fires for a rare topic looked like the cheapest thing to throw
  away. Eviction now goes by least-recently-useful.

### Fixed
- **The assistant no longer gives up on a search because its query was
  "too long".** The search tools declared hard character caps
  (`web_search` 400, `deep_research` / `run_agents` 600) in their
  schemas, and the server rejected any call that exceeded them before
  the tool could run — so a model that pasted your whole question as
  the query got back "exceeds maxLength", told you it went over the
  limit, and often just stopped. Over-long queries and agent tasks are
  now trimmed at a word boundary and searched anyway. Brave's own
  400-character / 50-word API limit is also clamped at the adapter, so
  a long query can't error there either.
- **A broken search provider no longer slows down every search.** A
  provider that timed out or returned zero results (the signature of a
  rate-limited SearXNG) was still tried *first* on every search, so
  every search paid its full 10-second timeout before failover kicked
  in — deep research multiplied that by every angle. After two
  consecutive transient failures a provider is now demoted to the back
  of the failover chain for a few minutes: still available as a last
  resort, no longer a toll booth in front of the providers that work.
- **Searching or fetching a page no longer stalls other people's
  replies.** The SSRF guard resolved DNS synchronously on the event
  loop — on this deliberately single-worker backend, one slow lookup
  froze every open chat stream. Resolution now runs off-loop.
- **"Search: always" works with reasoning models.** The query
  distiller didn't strip `<think>` blocks, so a reasoning model's
  chain-of-thought could get sent to the search engine as the query.
- **The failover chain budgets OpenRouter search at its real cost.**
  OpenRouter's search is a chat completion with a 30s ceiling, but the
  chain budgeted it like a 10s API call and could start a request it
  couldn't afford to finish, turning a recoverable failover into a
  bare "timed out". Its completion is also capped at fewer tokens now
  — the citations arrive early, the essay after them was pure latency.
- **Opening a PDF preview no longer downloads the file and shows a blank
  page.** The preview handed the PDF to the browser's built-in plugin via
  an ``<iframe>``, and a browser that declines to render one inline —
  Chrome's "Download PDFs instead of automatically opening them" setting
  is the common case — *downloads it and leaves the frame empty*. So
  clicking a file to look at it silently dropped a copy in Downloads and
  showed a white rectangle, for a button the user never pressed;
  downloading is what the Download button is for. PDFs are now rendered
  by pdf.js onto a canvas, with page count, zoom and scroll: same result
  in every browser, no plugin involved. The same fix covers the chat
  attachment panel and shared-link pages (a guest had the least context
  for a file appearing in their Downloads). pdf.js is lazy-loaded and
  excluded from the offline precache, so it only downloads for people who
  open a PDF.
- **The assistant can't delete a fact you pinned.** Pinning is the one
  signal that a fact matters more than the rest, so removing it is a
  decision for the person who pinned it — `forget` now refuses and says
  so, rather than quietly dropping it.
- **The per-chat memory pause now applies to the assistant too.** Pausing
  capture stopped the post-turn extraction pass but not the `remember`
  tool, so the assistant could still write to memory in a chat whose
  toggle said capture was off. Self-managed mode and the per-chat pause
  now resolve to the same rule in one place, rather than each path
  deciding for itself. Pausing is a hard off: it refuses even an explicit
  "remember this", which Self-managed mode still honours.
- **Credentials are screened out of memory.** Anything shaped like an API
  key, token, private key, card number or SSN is refused on both write
  paths. Memory is replayed into every relevant future chat, so a secret
  saved once is a secret re-injected indefinitely — and with the assistant
  now able to write memory and read fetched pages in the same turn, "don't
  save secrets" being a prompt instruction alone was the weakest link.
- **Memory can be corrected now, not just added to.** The machinery to
  rewrite and delete stale facts already existed, but the gate deciding
  whether to run it recognised assertions and almost nothing else: "I use
  Vim" was captured while "I don't use Vim any more", "I've switched from
  Python to Go", "stop calling me Tris" and "actually, I no longer work
  there" all passed straight through. So memory accumulated confidently
  wrong facts and had no realistic way to retract them — worse than not
  remembering, since a stale fact is injected into every relevant turn as
  established background. `remember(replaces=…)` is now the direct route,
  and the gate itself recognises corrections, negations and changes of
  state in every language it already covered.

## [0.7.2] - 2026-08-10

### Fixed
- **"Keep" no longer discards the subchat it was asked to save.** The
  window closed and the transcript was purged *before* the promotion was
  sent, so a failed request looked exactly like success — while the chat
  stayed ephemeral and the sweeper deleted it within 24h. Everything else
  about a subchat is meant to be thrown away, which made this the one
  place a silent failure cost anything. It now promotes first and only
  closes on success, and reports the failure instead of logging it to a
  console nobody has open (as do Open and Reset).
- **Subchats can use tools again.** The panel sent no `tools_enabled`, and
  the backend defaults it off — so code execution, page fetching and image
  generation silently didn't work in a subchat while the composer one
  panel over had them. The hook's own documentation claimed the opposite.
- **Escape meant for something else no longer closes a subchat.** The
  handler listened on `document` and nothing in the composer stops
  propagation, so the Escape that dismisses the @-mention popover, the
  slash-command popover or a message action menu also discarded the
  subchat. It now only closes when the keystroke was aimed at the window.
- **A subchat reply is no longer lost when you switch chats mid-answer.**
  The panel is torn down on navigation and dropping the reader tells the
  backend nothing, so the reply finished and was saved while the panel
  never heard — you'd come back to your question with no answer, forever,
  with the answer sitting in the database. It now reattaches to a live
  stream on return, or picks up the finished reply if it landed while you
  were away.
- **A dead connection no longer wedges the subchat on "Thinking…".** The
  panel's SSE reader was copied from the main chat's without its stall
  watchdog, so a half-closed proxy left the composer unusable until the
  subchat was discarded. Same 75s budget as the main chat now.

## [0.7.1] - 2026-08-10

### Fixed
- **Stop actually stops the reply now.** The button only aborted the
  browser's `fetch`, and generation doesn't live on that connection — it
  runs as a background task filling an in-process buffer, which is what
  lets you navigate away mid-reply and reattach. So the model ran to
  completion, the tokens were billed, the *whole* answer was saved, and
  reloading the page produced the finished reply you thought you'd
  stopped (revisiting the chat could even resume it on screen). Stop now
  cancels the generation server-side and saves the text written up to
  that moment as a real message marked `[Stopped.]`, so the reply ends
  where you stopped it. The same fix covers the subchat panel — which
  additionally threw the partial text away — and voice-mode barge-in.
- **The composer no longer freezes after Stop.** Cancelling nulled the
  turn's abort handle, so the turn's own cleanup couldn't recognise
  itself and skipped tearing down the streaming state: `isStreaming`
  stayed true forever, leaving the Stop button showing and the send
  button unreachable until a reload.

## [0.7.0] - 2026-08-10

### Added
- **React artifacts render live.** A `jsx` / `tsx` code block now gets a
  Preview tab in the artifact panel: the component is transformed with
  Sucrase and mounted in the same sandboxed iframe posture as the HTML
  preview (`allow-scripts`, no `allow-same-origin`). React's runtime is
  inlined into the document rather than fetched, so it works under the
  strict CSP and on an install with no internet. Plain `javascript` /
  `typescript` blocks deliberately don't get the tab — most aren't
  components. Imports other than React can't be resolved without a
  bundler, so they're caught up front and named in a readable message
  instead of failing as `require is not defined` at runtime; a component
  that mounts itself with `createRoot` is left to do so. The preview is
  lazy-loaded and excluded from the service-worker precache (~350 kB,
  nearly all of it React), so nobody pays for it until they open one.
  The tool-aware system prompt now steers models to emit one
  self-contained component for React requests.

## [0.6.4] - 2026-08-09

### Changed
- **`echo` is no longer advertised to the model.** A Phase A1 smoke test
  was being sent to every user in the tools payload *and* the tool-aware
  system prompt on every Tools-on turn — the same hazard that got
  `attach_demo` retired, since a model with a no-op tool in scope will
  eventually "demonstrate" it instead of answering. It keeps a `debug`
  category so it stays dispatchable for tests and diagnostics but is
  never offered. Twelve real tools are advertised now.
- **The tools switch says what it does.** It was a bare "AI tools"
  checkbox in the composer's overflow menu with no tooltip and no
  description, so the only way to discover that Promptly can search the
  web, read pages, run Python, generate PDFs and images or fan out to
  research agents was to have it happen by accident. It now names them,
  and the Settings description does too instead of citing one example.

### Removed
- `ToolsToggle.tsx`, which nothing imported. It carried the original
  "Enable AI tools (echo, file generation, more coming)" copy, so the
  most misleading description of the tool system in the codebase was one
  no user could ever see — only the next developer.

## [0.6.3] - 2026-08-09

### Fixed
- **Web search and page fetching are no longer killed mid-recovery.** Both
  tools allowed 30 seconds for work that can legitimately take longer:
  search tries each provider in turn at 10s apiece, so the documented
  four-provider setup needs 40s, and `fetch_url` may spend 12s on the
  direct fetch before its Tavily and Ollama fallbacks (10s each) — the
  steps that exist specifically to rescue a page that blocks crawlers. In
  both cases the dispatcher cancelled the tool right as it was recovering
  and the model got a bare "timed out", losing the reason and the fact
  that the next provider might well have answered. Both budgets now cover
  the real worst case, and the search chain is given an internal deadline
  so it stops *before* starting a provider it can't finish and reports
  what it tried — including the last provider's actual error — instead of
  being cancelled with nothing to show.
- **"Your file doesn't exist" — when it did.** `code_interpreter` dropped
  input files it couldn't read without telling anyone, and the sandbox
  stopped at its 64 MB total-input ceiling by discarding that file *and
  every remaining one*. The script's `read_csv('sales.csv')` then raised
  FileNotFoundError, and the model reported the file was missing while
  the user's attachment chip sat visible in the thread — a missing file
  and a typo'd filename produce the identical traceback, so it had no way
  to tell them apart. The result now opens with what actually loaded and
  what didn't, each with a reason, and the size ceiling no longer
  disqualifies the small files queued behind a large one.
- **Truncated output is no longer presented as complete.** The sandbox
  already computed `stdout_truncated`/`stderr_truncated` and the tool
  discarded them, so a clipped `df.to_string()` reached the model looking
  like a finished table and it answered from a partial one. The
  truncation is now stated explicitly.
- **The AI can read a whole long page again.** `fetch_url` cut every page
  at 6,000 characters and there was no way to see past it: the tool took
  only a `url`, its description told the model the rest was unavailable,
  and calling again replayed the identical prefix from the turn's dedup
  cache. So "summarise this article" quietly answered from the first 15%
  of a long one, with nothing to suggest the answer was partial. Pages
  are now paginated rather than clipped — the truncation notice reports
  the character range shown and the exact `offset` to pass to continue,
  and the model has six fetches per turn to work through it. The
  discovered-links block is only attached to the first chunk (it's
  page-level, and repeating it burned the budget it exists to save), and
  the citation snippet still comes from the top of the page so a
  continuation doesn't retitle the source with mid-article text.

## [0.6.2] - 2026-08-09

### Fixed
- **Code in replies is no longer silently corrupted.** Inline citation
  markers were stripped with a regex run over the whole message, code
  blocks included — and array indexing is indistinguishable from a
  citation. `print(items[0])` rendered as `print(items)` and
  `matrix[1][2];` as `matrix;`. Because Copy strips too, users were
  pasting broken code with no sign anything had changed. Stripping now
  skips fenced blocks and inline code, and leaves Markdown link
  definitions (`[1]: https://…`) intact.
- **Research sub-agents no longer produce citations that point at the
  wrong pages.** Each agent numbered its own sources — and `web_search`
  restarts at `[1]` on every call — so those markers couldn't be mapped
  onto anything, yet the parent model was told to cite "from the merged
  list" and copied them verbatim. Clicking a citation landed on an
  unrelated source. The unresolvable markers are now removed from agent
  briefs and the merged sources are presented numbered once, correctly,
  for the parent to cite against.
- **Boards with custom columns work with the AI again.** The chat tools
  matched a column *id* against the column *name* the model reads from
  the board text, so on any board with custom columns "how many are in
  review?" answered **0 cards** as fact, and "mark the in-progress ones
  done" wrote a status no column owned — the card wasn't actually
  completed and the board put it in the *first* column, so work the user
  asked to finish moved to the backlog under a proposal marked
  "Applied". Both tools now resolve against the board's real column
  registry (by name, id, or alias) and say which columns exist when a
  name doesn't match.
- **A failed Deep Research run says so.** The card previously just
  vanished after 1–3 minutes of visible progress — no message, no
  reason, and any partially-written report discarded — even though the
  failure reason was recorded and simply never rendered. It now shows
  what went wrong and offers the partial report.
- **Tool failures explain themselves.** The backend writes useful
  messages ("this workspace has several boards — pass the board
  argument", "no label named X"), and the UI discarded them one layer
  before rendering, showing only "failed". The reason is now shown on
  the step.

## [0.6.1] - 2026-08-09

### Added
- Tests for the **multi-hop tool path** in chat — a tool is called, its
  result feeds the next model hop, and the final reply persists with the
  per-turn tool log the Tool Activity Card renders. The streaming tests
  added in 0.6.0 all ran with tools disabled, so this half was still
  uncovered. Also pins the property that no database connection is held
  across a tool call, so a future refactor can't quietly reintroduce one.

## [0.6.0] - 2026-08-09

### Added
- **The chat streaming path has tests.** It's the most critical code in
  the app and had none, because it genuinely needs a database and Redis to
  do anything and the suite had no harness for either. There is one now —
  a scratch database built by running the real Alembic chain (so a
  migration that doesn't apply cleanly fails the suite), plus row
  factories and a stubbed model provider. CI gained Postgres and Redis
  service containers to run it, and fails rather than skips if they're
  missing, so a broken service can't produce a green run that proved
  nothing.
- Four end-to-end tests over a real generation, two of which lock in fixes
  previously verified only by hand: the reply is streamed **and persisted**
  with token usage recorded, deleting a chat mid-reply still closes the
  stream cleanly and writes nothing, and — the important one — **no
  database connection is held during the model call**, which is what
  stopped concurrent replies from exhausting the pool and restarting the
  container. That last one is asserted by sampling pool occupancy at the
  moment the provider is called; it confirmed the generation holds zero
  connections while the model is working.

## [0.5.3] - 2026-08-09

### Fixed
- **A crashed worker no longer disables an automation forever.** A run
  moves `pending` → `running` → done, and only the worker moved it out of
  the first two states — so if the worker was killed mid-run (OOM,
  redeploy, `docker compose down`) the row stayed non-terminal
  permanently. That mattered because two things treat a non-terminal run
  as "still in flight": a task set to skip overlapping runs was then
  skipped on **every future tick** (logged once at INFO, so the
  automation just quietly stopped), and webhook triggers counted the
  orphan toward their queue cap and eventually returned a permanent 429.
  A sweeper now fails runs that have outlived any legitimate execution —
  90 minutes for `running`, comfortably past the worker's own 55-minute
  job timeout, and 30 for `pending` — with a message distinguishing "the
  worker died mid-run" from "the worker never picked it up", and a
  warning in the log because a reaped run means work was lost.

## [0.5.2] - 2026-08-09

### Changed
- **Opening a chat no longer downloads the whiteboard and spreadsheet
  editors.** The browser was preloading ~10.6 MB of JavaScript on every
  page load; it now preloads **3.2 MB**. Excalidraw (4.6 MB),
  Fortune-Sheet (2.7 MB) and React Flow (163 kB) are genuinely fetched on
  demand, verified on a cold load with the service worker cleared.
  Cause: DOMPurify and Vite's dynamic-import helper matched no chunking
  rule, so Rollup was free to place those shared modules inside the
  excalidraw chunk — which meant the entry had to statically import 4.6 MB
  of whiteboard editor just to sanitize a message, dragging the other
  editors along behind it. Both are now pinned to their own small chunks.

## [0.5.1] - 2026-08-09

### Changed
- **Pages now load on demand instead of all at once.** Every route was
  imported eagerly, so opening a chat first downloaded the admin console,
  the automations flow editor and the whole Drive surface — a 2.4 MB
  entry chunk to render a text box. Routes are code-split now and the
  entry is **1.2 MB, roughly half**. The heaviest pages became their own
  chunks (admin 222 KB, workspace detail 343 KB) fetched on first visit.
  Login, MFA and the chat page stay eager on purpose: they're the first
  screens you see, and splitting them would only add a spinner to the
  most common path. The pending state lives in the app layout, so
  navigation shows a spinner in the content area rather than blanking the
  sidebar. Uses the existing `lazyWithRetry`, so a redeploy under an open
  tab still recovers instead of failing on a stale chunk name.

## [0.5.0] - 2026-08-08

### Added
- **A Health tab in Admin → Console** showing what the app is actually
  doing right now: database-pool usage against its ceiling, replies in
  flight, background tasks, memory, request counts by status class, and
  p50/p95/p99 response times. Promptly had no metrics of any kind, which
  meant the recent resource-starvation fixes (a pooled connection held
  for a whole generation, large uploads blocking the event loop,
  background tasks being collected mid-flight) were all made blind —
  with no way to confirm a fix held or to spot the next one before users
  did. The pool bar is the one to watch: exhausting it also blocked the
  health check, which got the container restarted mid-reply.
- `GET /api/admin/metrics` (admin-only) backs the panel. Deliberately a
  plain JSON snapshot rather than a Prometheus endpoint — the operator
  here is an admin on a settings page, not an SRE with a scraper. Numbers
  are collected in-process, cost nothing (counters plus a fixed-size
  latency ring), and are fed from the timing the access log already
  computes, so there's no second middleware and no extra clock reads.

## [0.4.2] - 2026-08-08

### Fixed
- **Background work can no longer vanish before it runs.** Nine places
  fired off a task and discarded the handle, but the event loop keeps
  only a *weak* reference to tasks — so Python was free to collect them
  mid-flight. The affected work is all the kind whose disappearance is
  silent: push notifications and inbox rows, workspace-memory refresh,
  chat re-indexing, automation event fan-out, the Redis-unavailable
  fallback for task runs, stream-session eviction, and the write that
  persists captured errors (so the admin error log could drop exactly
  the errors that happen under load). All now go through a shared helper
  that holds a reference until completion **and logs failures** —
  previously a crash in one of these surfaced only as asyncio's "Task
  exception was never retrieved" during garbage collection, attributed
  to nothing in particular.

## [0.4.1] - 2026-08-08

### Fixed
- **Large file operations no longer freeze the whole backend.** Promptly
  runs a single uvicorn worker by design, so a synchronous write in an
  async handler stalls every user at once — no chat tokens, no SSE, not
  even the health check. Uploading a meeting recording (allowed up to
  100 MB) did exactly that, as did downloading a folder as a zip, which
  deflate-compresses up to 1 GB inline. Both now run off the event loop.
  Covered by tests that race a heartbeat against the write, so the
  regression is caught rather than remembered.

## [0.4.0] - 2026-08-08

### Added
- **First-run setup now connects a model provider.** The wizard gained a
  provider step (OpenRouter / Anthropic / OpenAI / local Ollama) right
  after account creation, so a fresh install can actually answer a
  message when setup finishes — previously it configured SMTP, CORS and
  MFA but never the model, and landed on a chat screen that couldn't
  reply. Skipping is still allowed but says plainly that chat won't work.
- A provider set via `OPENROUTER_API_KEY` / `ANTHROPIC_API_KEY` /
  `OPENAI_API_KEY` in the environment is now **seeded automatically on
  first boot**, and the wizard detects it and skips the provider step.
- **An in-flight reply now survives a server restart.** Generation state
  lives only in process memory, so every restart — including a routine
  `docker compose up -d` — silently destroyed replies that were still
  being written: no message row, no billing entry, and the chat left
  showing a question with no answer and no error. Shutdown now persists
  whatever text has accumulated, marked inline as interrupted. Bounded by
  an 8s timeout so a slow save can't hang the shutdown, and covered by
  the first automated tests this path has ever had.
- **Continuous integration** (`.github/workflows/ci.yml`) — the repo's
  first automated gate. Runs the backend test suite, frontend lint, and
  the full production build (which is where PWA precache failures
  surface) on every push and pull request.
- **ESLint is now real.** A `lint` script had existed for a long time
  with no config and no eslint installed, so it could never run; there
  is now a flat config (typescript-eslint + react-hooks + jsx-a11y) that
  passes clean on errors. `npm run lint:strict` also fails on the ~233
  known warnings for burning that debt down.

### Fixed
- **A chat reply no longer holds a database connection for its whole
  generation.** The streaming path kept one pooled connection checked out
  as `idle in transaction` from the first prep query until the reply was
  persisted — across every tool hop and model round-trip. With
  `pool_size=10, max_overflow=20` that capped the instance at roughly 30
  concurrent replies, and once the pool drained even `/api/health`'s
  `SELECT 1` blocked, so the container was marked unhealthy and restarted,
  killing every in-flight stream. The connection is now returned to the
  pool around each model call and re-acquired on demand.
- Tool side-effects (a generated image or PDF, a workspace write) are now
  committed as they happen instead of sitting uncommitted in the reply's
  transaction, where they were rolled back and lost if the generation
  later failed.
- **The setup wizard ended after its first step.** Creating the admin
  account flipped auth status to "authenticated", which swapped the
  router to the signed-in branch — where `/setup` redirects to `/chat`.
  Every step after account creation was therefore unreachable, so no
  install ever got the chance to configure a public URL, an embedder, or
  SMTP. Status now flips when the wizard actually finishes.
- **Two conditional-React-hook bugs**, both caught by the new lint gate:
  `ResearchProgressCard` called `useMemo` after an early `return null`,
  and `WorkspaceDetailPage` called `useState`/`useCallback` after its
  `!id` guard. Either one throws "rendered fewer hooks than expected"
  and blanks the page if the component re-renders across that boundary
  instead of unmounting.
- The zero-provider chat screen is actionable instead of misleading: it
  no longer points at a "Models tab" that no longer exists, gives admins
  a button straight to the right settings tab, and tells non-admins to
  ask an administrator — previously they clicked "Configure a model" and
  were silently bounced back to the same broken screen.
- The backend test suite runs again. It had been broken since the Study
  feature was deleted — two test files still imported the removed
  `app.study` module, so `pytest` failed at collection and every test
  silently stopped running. Also repaired a stale test that patched
  `run_search` after the search-failover work moved callers onto
  `run_search_with_failover`.

### Changed
- The setup wizard's embedding step now says what it's actually asking
  for. It never used the words "embedding model" anywhere prominent, and
  its two tiles looked almost identical to the model-provider tiles a
  couple of steps earlier (both offered "Local (Ollama)"), so it read as
  picking the same thing twice. It now names the thing, explains that it
  powers search, states plainly that it is *not* the chat model, and
  confirms what was configured. The "API provider" tile — which sets up
  nothing and defers to the admin panel — says so.
- `scripts/release.ps1` works on Windows again. Its `[Unreleased]` regex
  didn't tolerate carriage returns, so with `core.autocrlf=true` (the
  Windows default, and this is the Windows-primary script) it refused to
  cut any release at all.
- Ollama Web Search admin hint rewritten to be honest about the free
  tier: it's small (unpublished; ~a dozen searches per cycle in
  practice), so the guidance is now "last in the chain / blocked-page
  rescue", not "great primary".

## [0.3.0] - 2026-07-23

### Added
- **Ollama Web Search** as a web-search provider: Ollama's hosted search
  API (free tier with a free ollama.com account, API key auth). Joins the
  admin-ordered failover chain like any other provider — a zero-cost,
  off-instance alternative to self-hosted SearXNG.
- `fetch_url` gained a second blocked-page rescue: when the direct crawl
  is 403'd/empty and Tavily Extract can't recover it (or isn't
  configured), Ollama's hosted `web_fetch` now takes a turn. The tool
  chip shows "via Ollama" / "via Tavily" for whichever fetcher saved the
  page.

## [0.2.1] - 2026-07-23

### Fixed
- Leaked tool-call markup (e.g. DeepSeek's `<|DSML|…>` blocks) no longer
  lingers on screen: the stream's `done` event now carries the persisted
  (sanitized) reply text and the client prefers it over its raw delta
  accumulation — so backend-side cleanup and synthesis-retry answers
  actually reach the bubble. The live streaming bubble also elides the
  markup client-side while tokens are still arriving.

## [0.2.0] - 2026-07-23

### Added
- Workspace **Discussions**: a new `discussion` item kind giving members a
  threaded place to talk inside a workspace — thread rail, chronological
  messages, composer (Enter to send, Shift+Enter for a newline), and delete
  on your own threads/messages. Available from the navigator's **New** menu.
- Discussions show each author's **profile picture** next to their messages,
  in the thread rail, and on the thread header (initials chip when no
  picture is set).
- Discussions are **realtime**: new threads, messages, and deletions push to
  every open pane over SSE (Redis pub/sub fan-out) instead of the old 6s
  poll. A dropped stream reconnects with backoff and a slow safety-net
  refetch keeps the pane honest.
- Discussions are **opt-in for AI context**: they're created excluded from the
  workspace RAG pool, and the pane says so until a member turns the ⚡ on.
- Discussion RAG indexing: turning a discussion's context toggle ON flattens
  its threads into a backing Markdown file in the workspace's `Discussions/`
  Drive folder and embeds it into the workspace pool (re-indexed on every
  post); turning it OFF purges the chunks and trashes the file.
- Mobile: start a **New chat** or **New discussion** directly from the
  workspace item list on a phone.

### Changed
- Mobile workspaces: **Discussions are now usable on a phone** — the pane
  collapses to a single column (thread list → tap → messages screen with a
  back button and a keyboard-safe composer pinned to the bottom).
- Mobile workspaces no longer lock the interactive kinds: **chats and
  discussions are now fully editable** on a phone (post messages, start
  threads); notes stay read-only and the heavier editors still defer to
  desktop. Stale "read-only" copy updated to match.

### Fixed
- Chat streaming is now fully scoped to its conversation: switching chats
  mid-reply shows the chat you clicked, **browsing back to the streaming
  chat restores its thread with the live reply still ticking**, and a reply
  finishing while you're elsewhere lands in its own chat (visible instantly
  on return, no refetch wait). Sending from the New-chat screen tags its
  turn correctly so another chat's stream can never bleed into it.
- A cancelled/superseded turn can no longer wipe the next turn's live
  streaming state (thinking bubble vanishing, replies popping in all at
  once, sent messages not appearing until the reply finished).
- Dead SSE connections can't freeze chat any more: the backend now sends a
  keepalive ping every 20s while the model is quiet, and the frontend
  aborts a stream after 75s of total silence (the reply keeps generating
  server-side and appears on revisit) instead of leaving the send button
  and chat switching stuck forever.

### Removed
- The **"New from template"** entry in the workspace navigator's New menu
  (and the now-unreachable note-template picker behind it).

## [0.1.0] - 2026-07-12

### Added
- Initial versioned baseline. Establishes the `0.1.0` starting point, the
  `VERSION` file, this changelog, the `scripts/release.*` bump helper, and the
  in-app version indicator in the sidebar footer.
