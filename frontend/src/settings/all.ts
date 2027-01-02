import { AppWindow, Bell, LayoutGrid, Palette, Server, ShieldCheck, SquareTerminal, UserRound, type LucideIcon } from "lucide-react";

/*
 * Every setting there is, in the order it is shown: what the list, the search
 * in it and the box know. Plain data. What stands on a page is in the files
 * beside this one; ``settings.test.ts`` checks that the two say the same.
 */

/** One setting: ``at`` is its anchor on the page, ``words`` what people also call it. */
export type Setting = [at: string, name: string, words?: string];

export interface Page {
  /** The last part of its address; "" for the section's own page. */
  id: string;
  name: string;
  /** One line under its name in the list, on a phone. */
  second?: string;
  words?: string;
  /** A small heading over it in the list. */
  group?: string;
  settings: Setting[];
  /** Tables and logs take the whole width. */
  wide?: boolean;
}

export interface SectionDef {
  id: string;
  name: string;
  icon: LucideIcon;
  words?: string;
  admin?: boolean;
  pages: Page[];
}

/** An app's own settings, inside the app. */
export const APP_SETTINGS: Record<string, string> = {
  mail: "/mail?open=settings",
  tasks: "/apps/tasks?tab=settings",
  notes: "/notes?open=settings",
  photos: "/photos?open=settings",
  contacts: "/apps/contacts?open=settings",
  budget: "/apps/budget?open=settings",
  habits: "/apps/habits?open=settings",
  journal: "/apps/journal?open=settings",
  health: "/apps/health?tab=settings",
  workout: "/apps/workout?tab=settings",
  macros: "/apps/meals?open=settings",
  flashcards: "/apps/flashcards?open=settings",
  home: "/home?open=settings",
  porch: "/porch/settings",
  study: "/study?open=settings",
};
const APP_NAMES: Record<string, string> = {
  mail: "Mail", tasks: "Tasks", notes: "Notes", photos: "Photos", contacts: "Contacts", budget: "Budget", habits: "Habits", journal: "Journal", health: "Health", workout: "Workout", macros: "Macros", flashcards: "Flashcards", home: "Home", porch: "Porch", study: "Study",
};
const APP_WORDS: Record<string, string> = {
  mail: "mailbox signature reading replies layout undo send sorting newsletters notify me people", tasks: "lists reminders", notes: "find by meaning", photos: "faces places backup", contacts: "birthday reminders name order", budget: "accounts bank payday month", habits: "week start", journal: "prompt reminder", health: "medicine reminders blood pressure goals units watch",
  workout: "kit rest timer", macros: "meals calories food reminders", flashcards: "cards a day", home: "house assistant pin people", porch: "profile feed",
  study: "level reminder teacher lessons who sees",
};

export const SECTIONS: SectionDef[] = [
  {
    id: "you",
    name: "You",
    icon: UserRound,
    words: "account profile",
    pages: [
      { id: "", name: "You", settings: [["picture", "Picture", "photo avatar face profile"], ["colour", "Your colour", "color initials cursor"]] },
      { id: "about", name: "About you", second: "Where you live, your money, and what you book with", settings: [["location", "Where you live", "location address town city personal context"], ["currency", "Money", "currency dollars euro"], ["booking", "What you book with", "booking appointment name email phone number"]] },
      { id: "memory", name: "What Promptly remembers", second: "And what it forgets", words: "memory facts", settings: [
        ["memory-mode", "Remember things about you", "memory off forget"], ["memory-ask", "Ask before health and money", "sensitive private"], ["memory-add", "Tell it something", "add fact pin"], ["memory-facts", "What it knows", "facts list edit delete pin select filter"],
        ["memory-tidy", "Tidy up", "duplicates clean"], ["memory-instruct", "Change it in your own words", "instruct"], ["memory-import", "Bring in from another assistant", "import paste chatgpt claude"], ["memory-export", "Take along", "export download"], ["memory-clear", "Forget everything", "clear delete all"],
        ["memory-profile", "You, in short", "profile card summary rewrite"], ["memory-sources", "Learn from Mail, Calendar and Health", "suggest facts sources"], ["memory-old-chats", "Read older chats", "backfill"], ["memory-old", "No longer true", "expired past"],
      ] },
      { id: "units", name: "Units and time", second: "Metric or imperial, clock, time zone", words: "language region format", settings: [["units", "Units", "metric imperial kilos pounds miles celsius fahrenheit"], ["clock", "Clock", "12 24 hour time format am pm"], ["timezone", "Time zone", "timezone"]] },
      { id: "body", name: "Body", second: "For Health, Macros and Workout", words: "health", settings: [["body-sex", "Sex", "gender"], ["body-birth", "Date of birth", "age birthday"], ["body-height", "Height", "tall"], ["body-weight-unit", "Weight in", "kilos pounds"], ["body-length-unit", "Lengths in", "centimetres inches"]] },
      { id: "data", name: "Your data", second: "Bring it in, or take it along", words: "takeout backup move", settings: [["import-chats", "Bring chats in", "import chatgpt claude conversations"], ["export-chats", "Take your chats along", "export download conversations"], ["import-files", "Files and photos", "import export google takeout apple"]] },
      { id: "usage", name: "What the AI used", second: "And what it cost", words: "tokens cost limit money spent usage", settings: [], wide: true },
      { id: "blocked", name: "Blocked people", words: "block unblock", settings: [] },
    ],
  },
  {
    id: "look",
    name: "Look",
    icon: Palette,
    words: "appearance theme",
    pages: [{ id: "", name: "Look", settings: [
      ["light-dark", "Light or dark", "dark mode night"], ["theme", "Colours", "theme color background"], ["own-colours", "Your own colours", "accent custom panels"], ["dock-apps", "Apps in the dock", "pinned order arrange"], ["dock-names", "Names under the icons", "labels"], ["dock-icons", "Icons", "plain colour"], ["app-colours", "The apps' colours", "icon color own change"],
    ] }],
  },
  {
    id: "notifications",
    name: "Notifications",
    icon: Bell,
    words: "push alerts bell sound",
    pages: [{ id: "", name: "Notifications", settings: [
      ["this-device", "Notifications on this device", "allow subscribe turn on push"], ["test", "Try a notification", "test send"], ["devices", "Your other devices", "phone computer rename remove"],
      ["tell-me", "Who may tell you", "mail rooms calendar porch projects reminders sound silent off mute categories pages phone invitations"], ["quiet", "Quiet hours", "do not disturb night sleep"], ["quiet-weekend", "Other quiet hours at the weekend", "friday saturday"], ["quiet-calls", "Calls wait in quiet hours", "ring do not disturb"],
      ["all", "Nothing on any device", "master switch all off pause"], ["summary", "Morning summary", "daily digest once a day"],
    ] }],
  },
  {
    id: "apps",
    name: "Apps",
    icon: LayoutGrid,
    pages: [
      { id: "", name: "Apps", settings: [
        ...Object.keys(APP_SETTINGS).map((id): Setting => [`app-${id}`, `${APP_NAMES[id]} settings`, APP_WORDS[id]]),
        ["show-workspaces", "Show Workspaces", "hide page"], ["show-places", "Show Places", "hide page"], ["show-tasks", "Show AI tasks", "hide automations page"], ["get-apps", "Get more apps", "store"], ["install", "On your phone and computer", "install android iphone windows app"],
      ] },
      { id: "chats", name: "Ask", second: "Its model, the web, and how it answers", words: "chats ai defaults", settings: [["default-model", "Model", "default ai"], ["tools", "It may do things", "tools actions"], ["web-search", "Search the web", "internet"], ["instructions", "How it should answer", "custom instructions system prompt"], ["saved-prompts", "Saved prompts", "templates snippets commands"]] },
      { id: "talk", name: "Talking with Promptly", second: "Its voice, and your day read to you", words: "voice speak read aloud", settings: [
        ["tts-voice", "Voice", "read aloud speak sound"], ["tts-speed", "Speed", "faster slower"], ["talk-turns", "When it answers", "hands free tap turn"], ["talk-interrupt", "To stop it", "interrupt"], ["talk-captions", "Show the words", "captions subtitles"], ["briefing", "Read me my day", "morning briefing weather sleep events bills birthdays"],
        ["talk-save", "Keep what you talked about", "save temporary"], ["talk-locked", "From a locked phone, by Bluetooth", "car headset button"],
      ] },
      { id: "calls", name: "Calls", second: "Microphone, speaker and camera", words: "voice video rooms", settings: [
        ["test-call", "Try a call", "test"], ["test-call-echo", "Hear yourself in it"], ["microphone", "Microphone", "mic input"], ["speaker", "Speaker", "headphones output sound"], ["check-microphone", "Check your microphone", "level meter"], ["camera", "Camera", "video webcam"], ["input-mode", "When you are heard", "push to talk voice activity"],
        ["talk-key", "The key to hold", "push to talk keybind"], ["call-sounds", "Sounds in a call", "chime join leave"], ["data-saver", "Use less data", "data saver mobile"], ["input-volume", "How loud you are", "input volume"], ["output-volume", "How loud others are", "output volume"], ["noise", "Take out noise", "noise suppression background"],
        ["echo", "Take out echo", "cancellation"], ["even-volume", "Keep your voice even", "automatic gain control"], ["sensitivity", "Find out by itself when you talk", "sensitivity threshold"], ["release-delay", "Keep listening after the key", "release delay"], ["stream-quality", "Quality of your shared screen", "go live stream"], ["stream-hint", "What your shared screen is best for", "motion text"], ["call-keys", "Keys in a call", "shortcuts mute deafen"],
      ] },
    ],
  },
  {
    id: "browser",
    name: "Browser",
    icon: AppWindow,
    words: "web tabs windows",
    pages: [{ id: "", name: "Browser", settings: [["browser-own", "The browser's settings", "ad blocker shield history bookmarks tabs sites"], ["browser-default", "Get Promptly for your computer", "download install windows mac"]] }],
  },
  {
    id: "projects",
    name: "Projects",
    icon: SquareTerminal,
    words: "code computer agents",
    pages: [{ id: "", name: "Projects", settings: [["computers", "Your computers", "connect agents claude code link"], ["projects-own", "The settings of Projects", "agents permissions plugins keyboard team"], ["projects-news", "What your computer tells this server", "privacy title state"]] }],
  },
  {
    id: "safe",
    name: "Passwords and devices",
    icon: ShieldCheck,
    words: "security",
    pages: [
      { id: "", name: "Passwords and devices", settings: [["password", "Your password", "change"], ["email", "Your email address", "recovery forgot password address mail"], ["two-step", "Two-step verification", "mfa 2fa two factor authenticator code"], ["backup-codes", "Backup codes", "recovery"], ["sign-out-everywhere", "Sign out on every device", "log out lost phone sessions"], ["trusted-devices", "Devices that skip the code", "remembered trusted"], ["vault", "Saved passwords", "vault logins"]] },
      { id: "devices", name: "Phones and apps", second: "What is connected, and how to connect", words: "devices pair sync", settings: [["app-passwords", "Connected phones and apps", "app password photosync foldersync webdav rclone finder widgets watch health"], ["vault-devices", "Connected to your vault", "passwords browser"]] },
      { id: "activity", name: "Recent activity", second: "Sign-ins and changes", words: "history log privacy", settings: [] },
    ],
  },
  {
    id: "server",
    name: "This Promptly",
    icon: Server,
    words: "admin server",
    admin: true,
    pages: [
      { id: "", name: "This Promptly", words: "setup checklist finish set up", settings: [] },
      { id: "people", name: "People", words: "users invite role disable reset", group: "Who uses it", settings: [], wide: true },
      { id: "groups", name: "Groups", words: "groups models access", settings: [], wide: true },
      { id: "signing-in", name: "Signing in", second: "Two-step verification and single sign-on", words: "security sso oidc", settings: [
        ["require-two-step", "Everybody needs a second step", "mfa 2fa two step require"],
        ["sso", "Single sign-on", "oidc sso google azure"],
        ["sso-issuer", "Provider's address", "issuer"],
        ["sso-client", "Client ID", "oidc"],
        ["sso-secret", "Client secret", "oidc"],
        ["sso-back", "Address to give the provider", "redirect uri callback"],
        ["sso-label", "Words on the button", "login button label"],
        ["sso-scopes", "Scopes", "oidc"],
        ["sso-trust", "Believe emails the provider didn't check", "unverified azure"],
        ["sso-mfa", "It takes the place of the second step", "mfa sso"],
      ] },
      { id: "limits", name: "Limits", second: "Storage and AI, for each person", words: "quota tokens uploads", settings: [
        ["limit-storage", "Storage for each person", "quota space gb"],
        ["limit-upload", "Largest file", "upload size"],
        ["limit-day", "AI in a day", "tokens daily"],
        ["limit-month", "AI in a month", "tokens monthly"],
        ["limit-searches", "Web searches in one answer", "per turn"],
      ] },
      { id: "models", name: "Models", words: "ai providers keys local custom embeddings image voice", group: "Promptly's AI", settings: [
        ["model-default-chat", "Model for chats", "default"],
        ["model-voice", "Model for talking", "voice"],
        ["model-image-gen", "Model for making pictures", "image generation"],
        ["model-vision-relay", "Model for looking at pictures", "vision relay"],
        ["model-research", "Model for Deep Research"],
        ["model-study", "Model for teaching in Study"],
        ["model-study-mark", "Model for marking in Study", "homework answers"], ["model-booking", "Booking appointments", "model book appointment"],
        ["model-memory", "Model for remembering", "memory"],
        ["model-photos-vision", "Model for describing photos", "vision captions"],
        ["model-embedding", "Model for finding by meaning", "embedding search files"],
        ["meaning-mail", "Find Mail by meaning", "semantic embedding"],
        ["meaning-notes", "Find Notes by meaning", "semantic embedding"],
        ["notes-words", "Write out recordings in Notes", "transcribe transcription whisper"],
      ], wide: true },
      { id: "search", name: "Web search", words: "search providers searxng brave tavily", settings: [], wide: true },
      { id: "connectors", name: "Connectors", words: "mcp tools", settings: [], wide: true },
      { id: "costs", name: "Use and costs", words: "analytics usage tokens prices money", settings: [], wide: true },
      { id: "calls", name: "Calls", words: "livekit voice video", group: "Apps", settings: [
        ["calls-on", "Voice is on", "calls enable"],
        ["calls-who", "Who can call"],
        ["calls-quality", "Best quality of a shared screen", "stream resolution"],
        ["calls-people", "Most people in one voice room", "limit participants"],
      ] },
      { id: "talk", name: "Talk", words: "speech voice whisper", settings: [
        ["talk-on", "Talk is on", "enable voice"],
        ["talk-who", "Who can talk with it"],
        ["talk-weather", "Weather in Read me my day", "briefing open-meteo"],
        ["talk-slots", "People talking at once", "limit"],
      ] },
      { id: "rooms", name: "Rooms", words: "messages groups topics", settings: [
        ["rooms-link-previews", "Show a picture and name for links", "preview"],
        ["rooms-emoji-max-per-space", "Most emoji a group can have"],
        ["rooms-emoji-max-kb", "Largest emoji file"],
        ["rooms-read-receipts", "Sent, delivered and seen"],
        ["rooms-default-notify", "Notifications in a new group"],
        ["rooms-voice-messages", "Voice messages"],
        ["rooms-voice-max-seconds", "Longest voice message"],
        ["rooms-voice-transcripts", "Write out voice messages"],
        ["rooms-polls", "Polls"],
        ["rooms-other-apps", "Chats from Messenger in Rooms", "whatsapp facebook other chat apps bridge"],
        ["rooms-gif-search", "Search a GIF library", "gifs"],
        ["rooms-gif-library", "GIF library", "giphy klipy tenor"],
        ["rooms-gif-rating", "For whom the GIFs are", "rating"],
        ["rooms-gif-key", "Key of the GIF library", "api"],
      ] },
      { id: "porch", name: "Porch", words: "social family", settings: [
        ["porch-on", "Porch is on", "enable"],
        ["porch-who", "Who can use Porch"],
        ["porch-everyone", "Name of the group everyone is in"],
        ["porch-emoji", "Picture of the group everyone is in", "emoji"],
        ["porch-video-length", "Longest video"],
        ["porch-video-size", "Largest video"],
      ] },
      { id: "forms", name: "Forms", settings: [
        ["forms-link", "People without an account can answer", "public link"],
        ["forms-files", "Files sent with answers", "upload"],
        ["forms-link-files", "Files sent through a link", "upload public"],
      ] },
      { id: "passwords", name: "Passwords", words: "vault breach", settings: [
        ["vault-on", "Passwords is on", "vault enable"],
        ["vault-leaks", "Check for leaked passwords"],
        ["vault-preview", "Say that it is a preview"],
        ["vault-attachment", "Largest attachment"],
        ["vault-memory", "Memory to unlock a new vault"],
        ["vault-breach-key", "Key for leaked email addresses", "have i been pwned hibp breach"],
        ["vault-breach-rate", "Checks a minute", "breach"],
      ] },
      { id: "home", name: "Home", words: "home assistant", settings: [
        ["home-on", "Home is on", "enable"],
      ] },
      { id: "maps", name: "Maps", words: "regions offline traffic", settings: [
        ["maps-traffic", "Traffic", "tomtom key"],
        ["maps-offline", "Maps for phones without signal", "offline"],
      ] },
      { id: "address", name: "Address and email", words: "public url smtp mail server domain", group: "The server", settings: [
        ["public-address", "Address of this Promptly", "public url domain"],
        ["email-find", "Your email address", "smtp autoconfig"],
        ["email-host", "Mail server", "smtp host"],
        ["email-port", "Port", "smtp"],
        ["email-username", "User name", "smtp"],
        ["email-password", "Password", "smtp"],
        ["email-from", "From address", "smtp sender"],
        ["email-name", "From name", "smtp sender"],
        ["email-tls", "Encrypted connection", "smtp tls"],
      ] },
      { id: "storage", name: "Storage", words: "disk space", settings: [] },
      { id: "backups", name: "Backups", words: "restore offsite", settings: [
        ["backup-now", "Back up now", "last backup"],
        ["offsite", "Make a copy every night", "offsite"],
        ["offsite-where", "Where the copy goes", "offsite s3 b2 sftp webdav"],
        ["offsite-hour", "When the copy is made", "offsite hour"],
        ["offsite-trial", "Try to restore it every month", "restore test"],
      ] },
      { id: "log", name: "What happened", words: "console log errors health", settings: [], wide: true },
      { id: "changes", name: "Who changed what", words: "audit log", settings: [], wide: true },
      { id: "feedback", name: "Feedback", words: "messages from people", settings: [] },
    ],
  },
];

export const addressOf = (section: string, page = "", at?: string) => `/settings/${section}${page ? `/${page}` : ""}${at ? `#${at}` : ""}`;

/* ---- the addresses from before ---- */

const ACCOUNT: Record<string, string> = {
  profile: "you", appearance: "look", about: "you/about", chat: "apps/chats", memory: "you/memory", data: "you/data", interface: "look#dock-names", voice: "apps/talk", usage: "you/usage", prompts: "apps/chats#saved-prompts", notifications: "notifications",
  blocked: "you/blocked", devices: "safe/devices", security: "safe", privacy: "safe/activity",
};
const ADMIN: Record<string, string> = {
  setup: "", users: "people", groups: "groups", models: "models", connectors: "connectors", analytics: "costs", console: "log", audit: "changes", feedback: "feedback", backups: "backups", passwords: "passwords", forms: "forms", porch: "porch", storage: "storage",
  rooms: "rooms", calls: "calls", home: "home", talk: "talk", settings: "address",
};

/** Where ``/account``, ``/account/<section>`` and ``/admin?tab=…`` are now. What else the address said goes along. */
export function movedTo(pathname: string, search: string, hash: string): string {
  const params = new URLSearchParams(search);
  let to: string;
  if (pathname.startsWith("/admin")) {
    const tab = params.get("tab") ?? "users";
    params.delete("tab");
    const page = ADMIN[tab] ?? "";
    to = `/settings/server${page ? `/${page}` : ""}`;
  } else {
    const was = pathname.split("/")[2] ?? "";
    // A computer asking to be let in (the Windows app opens this one).
    if (was === "devices" && params.has("computer")) to = "/settings/projects";
    else if (hash === "#privacy-statement") to = "/settings/safe";
    else to = was in ACCOUNT ? `/settings/${ACCOUNT[was]}` : "/settings";
  }
  const [path, own] = to.split("#");
  const rest = params.toString();
  return `${path}${rest ? `?${rest}` : ""}${hash || (own ? `#${own}` : "")}`;
}

/* ---- finding one ---- */

export interface Found {
  to: string;
  name: string;
  /** Where it is: "You, About you". */
  where: string;
  icon: LucideIcon;
  /** What people also call it. */
  also: string;
}

const wordsOf = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Settings whose name, or whatever else they are called, has a word that starts with each word typed. Best first. */
export function findSettings(query: string, may: { admin: boolean }, most = 30): Found[] {
  const want = wordsOf(query);
  if (!want.length) return [];
  const q = want.join(" ");
  const found: (Found & { rank: number; n: number })[] = [];
  let n = 0;
  const add = (f: Omit<Found, "also">, name: string, also: string) => {
    const mine = wordsOf(name);
    const has = [...mine, ...wordsOf(also)];
    if (!want.every((w) => has.some((h) => h.startsWith(w)))) return;
    const plain = mine.join(" ");
    const rank = plain === q ? 0 : plain.startsWith(q) ? 1 : want.every((w) => mine.some((h) => h.startsWith(w))) ? 2 : 3;
    found.push({ ...f, also, rank, n: n++ });
  };
  for (const s of SECTIONS) {
    if (s.admin && !may.admin) continue;
    for (const p of s.pages) {
      const top = !p.id && p.name === s.name;
      const where = p.id || !top ? s.name : "Settings";
      add({ to: addressOf(s.id, p.id), name: p.name, where, icon: s.icon }, p.name, `${p.words ?? ""} ${p.id ? "" : (s.words ?? "")}`);
      for (const [at, name, words] of p.settings) add({ to: addressOf(s.id, p.id, at), name, where: top ? s.name : `${s.name}, ${p.name}`, icon: s.icon }, name, words ?? "");
    }
  }
  return found
    .sort((a, b) => a.rank - b.rank || a.n - b.n)
    .slice(0, most)
    .map(({ rank: _r, n: _n, ...f }) => f);
}
