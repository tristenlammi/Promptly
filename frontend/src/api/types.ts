// Shared API types mirroring the backend Pydantic schemas.

import type { TodayHome } from "@/api/home";
import type { Colours } from "@/theme/palette";

export type UserRole = "admin" | "user";

/** Per-user preferences stored in the JSONB `users.settings` column.
 *
 * Server-side this is open-ended (a JSONB grab-bag), but the API only
 * accepts a whitelisted set of keys via PATCH /auth/me/preferences.
 * Mirror that whitelist here so the frontend gets autocomplete + type
 * safety, while still leaving the door open for forward-compatible
 * fields the server might add ahead of the client.
 */
/** Per-conversation web-search behaviour (Phase D1).
 *
 *  * ``"off"``    — never search the web on this conversation.
 *  * ``"auto"``   — model decides per turn via the ``web_search`` tool
 *                   (the default for new accounts; "smart" mode).
 *  * ``"always"`` — synthesise a forced search before every assistant
 *                   reply (today's loud "search every turn" behaviour).
 *  Mirror of the backend ``WebSearchMode`` literal in
 *  ``app/chat/schemas.py`` — keep the sets in lockstep. */
export type WebSearchMode = "off" | "auto" | "always";

/** DeepSeek-only reasoning knob. Mirrors the backend `ReasoningEffort`
 *  literal in `app/chat/schemas.py`. `null` on the wire (and `undefined`
 *  in TS-land) means "use the provider's API default" — and is the right
 *  value for every non-DeepSeek conversation. */
export type ReasoningEffort = "off" | "low" | "medium" | "high";

/** What "Read me my day" can read (Talk phase 2). */
export type BriefingSection = "weather" | "sleep" | "events" | "tasks" | "bills" | "birthdays" | "mail";

export interface UserSettings {
  /** Initial state of the per-chat Tools toggle. Defaults to ON. */
  default_tools_enabled?: boolean;
  /** Initial state of the per-chat Web Search picker (Phase D1).
   *  Defaults to ``"auto"`` for new accounts. */
  default_web_search_mode?: WebSearchMode;
  /** Free-form locality the user wants the AI to silently know about
   *  (e.g. ``"Sunshine Coast, QLD, Australia"``). Surfaces in the
   *  chat system prompt as ambient context. Capped at 120 chars
   *  server-side. */
  location?: string;
  /** IANA timezone name (e.g. ``"Australia/Brisbane"``). Drives the
   *  "current local time" line of the same ambient context block.
   *  Validated against the server's ``zoneinfo`` DB on PATCH. */
  timezone?: string;
  /** User-level "every new chat starts here" preference. Stored as
   *  the ``model_id`` string from ``AvailableModel`` (NOT a UUID).
   *  Always paired with ``default_provider_id`` so the resolver can
   *  disambiguate models that share an id across providers. */
  default_model_id?: string;
  /** Provider UUID matching ``default_model_id``. */
  default_provider_id?: string;
  /** Optional top-level nav surfaces the user has hidden from their
   *  sidebar (purely cosmetic — routes still work). One of
   *  ``"workspaces" | "tasks"``. Absent / ``[]`` = show all. */
  hidden_nav?: string[];
  /** Opt-in nav surfaces the user has explicitly enabled. These ship hidden
   *  by default and appear once listed here.
   *  Absent / ``[]`` = none opted in → they stay hidden. */
  enabled_nav?: string[];
  /** The apps in the dock, in order, after ``"today"`` (``dockIds``). */
  nav_apps?: string[];
  /** The dock's icons: in the apps' colours, or plain. */
  nav_app_icons?: "line" | "color";
  /** Apps whose colour the person chose, by id: "#RRGGBB" (``appColours.ts``). */
  app_colours?: Record<string, string>;
  /** The theme, the same on every device (`theme/choose.ts`). */
  theme_mode?: "light" | "dark" | "system";
  theme_colours?: Colours;
  /** Names under the dock's icons. Not set: names, and one day it asks. */
  dock_names?: boolean;
  /** Notes as a grid of cards or one column. */
  notes_view?: "grid" | "list";
  /** Today cards the user hid, and the order the rest show in. */
  today_hidden?: string[];
  today_order?: string[];
  /** The Today cards that are two columns wide. */
  today_wide?: string[];
  /** The board as it was laid out, for each kind of screen: column, row, width and height in cells. */
  today_grid?: Partial<Record<"wide" | "narrow" | "phone", Record<string, [number, number, number, number]>>>;
  /** A home's cards on Today, each a tile of its own (``home-…`` in the layout). */
  today_home?: TodayHome[];
  /** One-shot marker: the org admin has finished (or skipped) the
   *  post-signup onboarding wizard. Absent/false = still to onboard. */
  onboarding_completed?: boolean;
  /** One-shot: this member has answered the first-sign-in "pick your
   *  apps" prompt. */
  features_chosen?: boolean;
  /** Joined with an invite: "first" until they've been through the setup pages,
   *  "later" while some of it is left. Only the server sets it. */
  joining?: "first" | "later";
  /** An admin closed the "Finish setting up" card on Today. */
  setup_card_dismissed?: boolean;
  /** Legacy master switch for cross-chat memory (Phase 6). Superseded by
   *  ``memory_mode``; kept for back-compat reads. */
  memory_enabled?: boolean;
  /** Memory behaviour: ``"off"`` (none), ``"auto"`` (capture + inject),
   *  or ``"manual"`` (inject saved facts, user adds them — no auto
   *  capture). Absent = derive from ``memory_enabled`` (on → auto). */
  memory_mode?: "off" | "auto" | "manual";
  /** Health, money and other sensitive facts: saved like any other
   *  (``"save"``, the default) or held for you to approve (``"ask"``). */
  memory_sensitive?: "save" | "ask";
  /** Conversation ids the user has hidden from their own sidebar. */
  hidden_conversations?: string[];
  /** Account-wide custom system prompt injected into every new chat's
   *  system prompt. Overridden by per-workspace and per-chat instructions.
   *  Capped at 8000 chars server-side. */
  custom_system_prompt?: string;
  /** Preferred Kokoro TTS voice id (e.g. ``"af_heart"``) for read-aloud
   *  and voice mode. Absent = the server default. */
  tts_voice?: string;
  /** Talk (WP-T4), Settings, Apps, Talking with Promptly: speaking speed 0.9–1.3, how you take
   *  turns, whether talking over it interrupts, captions, and whether a
   *  Talk started outside a chat is kept or temporary. */
  tts_speed?: number;
  talk_turn_mode?: "hands_free" | "tap";
  talk_interrupt?: "talk" | "tap";
  talk_captions?: boolean;
  talk_save?: "chat" | "temporary";
  /** Talk phase 2: what "Read me my day" reads (unset = everything), and
   *  whether a Bluetooth button may start Talk on a locked phone. */
  briefing_sections?: BriefingSection[];
  talk_bluetooth_locked?: boolean;
  /** Preferred display currency (ISO 4217 code, e.g. ``"AUD"``). Surfaces in
   *  the ambient personal-context block and overrides locale inference.
   *  Absent / ``""`` = infer from location. */
  currency?: string;
  /** Units and time format every app follows (Settings, You). */
  units?: "metric" | "imperial";
  clock?: "auto" | "12h" | "24h";
  /** Note-editor spell-check: draw live misspelling underlines. Absent = on. */
  spellcheck_enabled?: boolean;
  /** Note-editor spell-check: auto-replace a misspelled word with the top
   *  suggestion on a word boundary (space/punctuation). Absent = off. */
  spellcheck_autocorrect?: boolean;
  /** Dictionary language code (``en`` | ``en-gb`` | ``en-au`` | ``es`` |
   *  ``fr`` | ``pt``). Absent = derive from the browser locale. */
  spellcheck_lang?: string;
  /** Personal dictionary — lower-cased words the user added. */
  spellcheck_words?: string[];
  // Anything else the server might surface — kept loose on purpose so
  // a backend rollout doesn't break the type-check on the client.
  [key: string]: unknown;
}

export interface UserPreferencesUpdate {
  default_tools_enabled?: boolean;
  default_web_search_mode?: WebSearchMode;
  /** Pass an empty string to clear the stored value. */
  location?: string;
  /** Pass an empty string to clear the stored value. */
  timezone?: string;
  /** Pass an empty string to clear the stored default. Always paired
   *  with ``default_provider_id`` — the frontend treats them as one
   *  atomic field. */
  default_model_id?: string;
  /** Pass an empty string to clear. See ``default_model_id``. */
  default_provider_id?: string;
  /** Replace the full set of hidden nav surfaces. ``[]`` shows all. */
  hidden_nav?: string[];
  /** Replace the full set of opt-in (default-hidden) surfaces the user has
   *  enabled. ``[]`` = none → they stay hidden. */
  enabled_nav?: string[];
  /** Replace the apps in the dock. */
  nav_apps?: string[];
  /** The dock's icons: in the apps' colours, or plain. */
  nav_app_icons?: "line" | "color";
  /** One app at a time is enough; null is the usual colour again. */
  app_colours?: Record<string, string | null>;
  /** The theme, the same on every device (`theme/choose.ts`). */
  theme_mode?: "light" | "dark" | "system";
  theme_colours?: Colours;
  /** Names under the dock's icons. Not set: names, and one day it asks. */
  dock_names?: boolean;
  /** Notes as a grid of cards or one column. */
  notes_view?: "grid" | "list";
  /** Replace the hidden Today cards / their order. */
  today_hidden?: string[];
  today_order?: string[];
  /** The Today cards that are two columns wide. */
  today_wide?: string[];
  /** Null forgets that one, and the board arranges itself again. */
  today_grid?: Partial<Record<"wide" | "narrow" | "phone", Record<string, [number, number, number, number]> | null>>;
  /** A home's cards on Today, each a tile of its own (``home-…`` in the layout). */
  today_home?: TodayHome[];
  /** Mark the post-signup onboarding wizard as finished/skipped. */
  onboarding_completed?: boolean;
  /** Mark the first-sign-in "pick your apps" prompt as answered. */
  features_chosen?: boolean;
  /** An admin closed the "Finish setting up" card on Today. */
  setup_card_dismissed?: boolean;
  /** Toggle cross-chat memory capture + injection (legacy). */
  memory_enabled?: boolean;
  /** Memory behaviour: off / auto / manual. */
  memory_mode?: "off" | "auto" | "manual";
  /** Sensitive facts: save like any other, or ask first. */
  memory_sensitive?: "save" | "ask";
  /** Replace the full set of conversation ids hidden from the sidebar. */
  hidden_conversations?: string[];
  /** Account-wide custom system prompt. Pass an empty string to clear. */
  custom_system_prompt?: string;
  /** Preferred TTS voice id. Pass an empty string to clear (use default). */
  tts_voice?: string;
  tts_speed?: number;
  talk_turn_mode?: "hands_free" | "tap";
  talk_interrupt?: "talk" | "tap";
  talk_captions?: boolean;
  talk_save?: "chat" | "temporary";
  briefing_sections?: BriefingSection[];
  talk_bluetooth_locked?: boolean;
  /** Preferred display currency (ISO 4217). Pass an empty string to clear
   *  (fall back to locale inference). */
  currency?: string;
  /** Units and time format every app follows (Settings, You). */
  units?: "metric" | "imperial";
  clock?: "auto" | "12h" | "24h";
  /** Note-editor spell-check: draw live misspelling underlines. */
  spellcheck_enabled?: boolean;
  /** Note-editor spell-check: auto-replace misspelled words on a boundary. */
  spellcheck_autocorrect?: boolean;
  /** Dictionary language code. Pass an empty string to clear. */
  spellcheck_lang?: string;
  /** Replace the full personal-dictionary word list. */
  spellcheck_words?: string[];
  /** Calls: Voice & video settings, merged key by key (``rtc/voice/prefs``). */
  voice?: Record<string, string | number | boolean>;
  /** Calls: per-person volume {user id: 0..200}; replaces the whole map. */
  voice_volumes?: Record<string, number>;
  /** Calls: people muted for you; replaces the whole list. */
  voice_local_mutes?: string[];
}

/** What an admin changed on someone's account (AP5). */
export type AdminNoticeKind = "password_reset" | "email_changed" | "role_changed" | "mfa_reset" | "sso_linked";

export interface User {
  id: string;
  email: string;
  username: string;
  role: UserRole;
  /**
   * Per-user whitelist of model IDs surfaced in the chat picker.
   * `null` means "full access to the admin-curated pool". Admins
   * always have full access regardless of this field.
   */
  allowed_models: string[] | null;
  settings: UserSettings;
  /** Signed profile-picture URL (null = initials chip). */
  avatar_url?: string | null;
  /** User-chosen chip colour ("#RRGGBB"); null = deterministic palette. */
  avatar_color?: string | null;
  created_at: string;
  /** Forces the user through a password-change screen on next login. */
  must_change_password?: boolean;
  /** Last successful login. Surfaced in profile + admin user table. */
  last_login_at?: string | null;
  /** An admin changed this account and the person hasn't closed the banner
   *  yet (admin privacy AP5): when, and what (latest wins). */
  admin_notice_at?: string | null;
  admin_notice_kind?: AdminNoticeKind | null;
  /** Enrolled MFA method or null. Mirrored from the user_mfa_secrets row. */
  mfa_enrolled_method?: "totp" | "email" | null;
  mfa_enrolled_at?: string | null;
  /** May this user's automation HTTP steps reach the local network?
   *  Admins always may. */
  can_reach_private_network?: boolean;
  /** May this user use Automations? Admins always may; off by default. */
  can_use_automations?: boolean;
  /** Part of the household: what everybody at home shares is for them.
   *  False for guests; only an admin changes it. The server checks too. */
  lives_here?: boolean;
  /** Locked to one model: the chat picker shows its name, no dropdown. */
  model_locked?: boolean;
}

/** Expanded row used by the admin users table. */
export interface AdminUser {
  id: string;
  email: string;
  username: string;
  role: UserRole;
  allowed_models: string[] | null;
  /** Whether the `generate_image` chat tool is available to this user.
   *  Admins are never gated (effectively always true for them). */
  can_generate_images: boolean;
  /** Study: who lessons are pitched at, fixed by an admin. Null = they choose. */
  study_level_lock?: "child" | "teen" | "adult" | null;
  /** Whether the user's automation HTTP steps may reach the local network
   *  (LAN, Tailscale, the Docker host). Admins are never gated. */
  can_reach_private_network: boolean;
  /** Whether the user may use Automations. Admins are never gated. */
  can_use_automations: boolean;
  /** Part of the household: sees and changes what everybody at home shares. */
  lives_here: boolean;
  /** Locked to their allowed model — groups can't add more, no picker. */
  model_locked: boolean;
  /** Groups this user belongs to (role bundles — grant connectors + models). */
  group_ids: string[];
  created_at: string;

  // ----- Security state (Phase 1) -----
  /** Number of consecutive failed login attempts. Resets on success. */
  failed_login_attempts: number;
  /** Non-null = account is currently locked. Cleared by admin unlock. */
  locked_at: string | null;
  /** Hard-disabled by an admin — refused at login + every authed request. */
  disabled: boolean;
  /** Forces a password-change screen on the user's next login. */
  must_change_password: boolean;
  last_login_at: string | null;
  last_login_ip: string | null;

  // ----- MFA enrollment (admin visibility) -----
  /** Enrolled second-factor method (e.g. "totp", "email"), or null if the
   *  user has NOT set up MFA. */
  mfa_enrolled_method: string | null;
  /** Last active (session refresh), not just last password sign-in. */
  last_seen_at?: string | null;
  mfa_enrolled_at: string | null;

  // ----- Quota overrides (Phase 3) -----
  // `null` on any of these means "use the org-wide default from
  // `app_settings`". A number — including 0 — is a hard per-user cap.
  storage_cap_bytes: number | null;
  daily_token_budget: number | null;
  monthly_token_budget: number | null;
  /** Monthly dollar limit in USD micros (null = the server default). */
  monthly_cost_budget_micros?: number | null;
  /** How much of their storage they've used, and the limit that applies
   *  (theirs, else the app's; null = no limit). */
  storage_used_bytes: number;
  storage_limit_bytes: number | null;
}

/** One row of `usage_daily` returned by the admin usage endpoint. */
export interface AdminUserUsageDay {
  day: string;
  prompt_tokens: number;
  completion_tokens: number;
  messages_sent: number;
}

/** Snapshot returned by `GET /admin/users/{id}/usage`. */
export interface AdminUserUsage {
  daily_used: number;
  daily_cap: number | null;
  monthly_used: number;
  monthly_cap: number | null;
  storage_used_bytes: number;
  storage_cap_bytes: number | null;
  history: AdminUserUsageDay[];
}

/** One row from the security audit log. */
export interface AuthEvent {
  id: string;
  user_id: string | null;
  /** The identifier the caller typed. Kept even when no matching user exists. */
  identifier: string;
  ip: string;
  user_agent: string;
  event_type: string;
  detail: string | null;
  created_at: string;
}

/**
 * Global, admin-managed runtime configuration. Mirrors the singleton
 * row in the ``app_settings`` table. The SMTP password is never
 * returned — the API exposes a ``smtp_password_set`` boolean so the
 * UI can render "Configured" / "Not configured" without ever holding
 * the cleartext.
 */
export interface AppSettings {
  mfa_required: boolean;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_username: string | null;
  smtp_use_tls: boolean;
  smtp_from_address: string | null;
  smtp_from_name: string | null;
  smtp_password_set: boolean;
  smtp_configured: boolean;
  maps_traffic_key_set?: boolean;
  /**
   * SSO (OIDC). Off by default; when enabled, an invited user can sign in
   * via the configured identity provider (matched by verified email — no
   * auto-provisioning). ``oidc_client_secret_set`` mirrors the SMTP-password
   * idiom (the secret itself is never returned); ``oidc_configured`` = enabled
   * AND issuer/client-id/secret all present.
   */
  oidc_enabled: boolean;
  oidc_issuer: string | null;
  oidc_client_id: string | null;
  oidc_button_label: string | null;
  oidc_scopes: string | null;
  oidc_trust_unverified_email: boolean;
  oidc_satisfies_mfa: boolean;
  oidc_client_secret_set: boolean;
  oidc_configured: boolean;
  /**
   * Org-wide quota defaults. `null` on any field means "no default —
   * users without their own override are uncapped".
   */
  default_storage_cap_bytes: number | null;
  /** Largest single (resumable) upload, bytes; null = the 10 GB default (WP-8.2). */
  max_upload_bytes_large: number | null;
  default_daily_token_budget: number | null;
  default_monthly_token_budget: number | null;
  default_monthly_cost_budget_micros?: number | null;
  display_currency?: string | null;
  display_currency_rate?: number | null;
  usage_ledger_since?: string | null;
  /**
   * CORS allow-list of fully-qualified origins (scheme://host[:port])
   * the API will accept cross-origin requests from. Set from the
   * first-run wizard's "Public URL" step. Localhost is always allowed
   * regardless of what's listed here.
   */
  public_origins: string[];
  /**
   * Per-turn cap on ``web_search`` tool invocations during a single
   * assistant reply. Defaults to 5 (matches ``MAX_TOOL_HOPS`` on the
   * backend). Admins can tune this under Settings, This Promptly, Limits
   * tool limits when a chatty model keeps overshooting.
   */
  chat_max_web_searches_per_turn: number;
  /**
   * Vision relay — when a user attaches an image to a chat whose
   * active model can't read images natively, the chat router routes
   * each image through this vision-capable model to produce a text
   * caption, then splices the caption into the prompt. Both fields
   * NULL = feature disabled. ``vision_relay_configured`` is a
   * server-computed convenience flag (both halves set) so the UI
   * doesn't have to repeat the and-check everywhere.
   */
  vision_relay_provider_id: string | null;
  vision_relay_model_id: string | null;
  vision_relay_configured: boolean;
  /**
   * Workspace-wide fallback chat model used when a user creates a
   * new chat and has no personal default set on their Account page.
   * Both fields NULL = "no admin default — fall through to the
   * catalog's first available model" (historical behaviour).
   * ``default_chat_configured`` is a server-computed convenience
   * boolean (both halves set) so the UI doesn't repeat the
   * and-check everywhere.
   */
  default_chat_provider_id: string | null;
  default_chat_model_id: string | null;
  default_chat_configured: boolean;
  /**
   * Phase 11 — Admin-designated model for Deep Research runs.
   * When configured, every research job uses this model instead of the
   * user's chat model. Both fields NULL = use the user's current model.
   */
  research_provider_id: string | null;
  research_model_id: string | null;
  research_configured: boolean;
  /**
   * Optional dedicated model for memory capture + consolidation.
   * Small strict-JSON extraction jobs — favor the fast/cheap tier.
   * Both fields NULL = capture rides the conversation's model.
   */
  memory_provider_id: string | null;
  memory_model_id: string | null;
  memory_configured: boolean;
  /**
   * The model that teaches in the Study app (plans the course, writes the
   * steps, marks written answers). Both NULL = the default chat model.
   */
  study_provider_id: string | null;
  study_model_id: string | null;
  study_configured: boolean;
  /** Reads and marks written answers. Both NULL = the Study model does it all. */
  study_mark_provider_id: string | null;
  study_mark_model_id: string | null;
  study_mark_configured: boolean;
  /** Books appointments. Both NULL = the newest Sonnet, or the default chat model. */
  booking_provider_id: string | null;
  booking_model_id: string | null;
  booking_configured: boolean;
  /**
   * Admin-selected model the `generate_image` chat tool renders with.
   * Image-output models are never user-selectable — the tool fires when
   * a user asks for a picture and uses this one model. Both fields NULL
   * = fall back to the first image-capable model in the catalog.
   */
  image_gen_provider_id: string | null;
  image_gen_model_id: string | null;
  image_gen_configured: boolean;
  /**
   * Low-latency model used for real-time voice-mode turns. Overrides the
   * user's chat model on spoken turns only. Both fields NULL = voice turns
   * use the user's current chat model.
   */
  voice_provider_id: string | null;
  voice_model_id: string | null;
  voice_configured: boolean;
  /** The model that describes photos (PH-2), and how many a cloud one may
   *  describe a month. */
  photos_vision_provider_id: string | null;
  photos_vision_model_id: string | null;
  photos_vision_configured: boolean;
  photos_vision_monthly_limit: number;
  updated_at: string;
}

/** Subset of ``app_settings`` exposed at ``GET /api/workspace-defaults``
 *  for non-admin users. Read by:
 *
 *  * ``modelStore`` — to fall back to the admin's default chat model
 *    when the user has no personal default.
 *  * ``InputBar`` — to soften the "this model can't read images"
 *    warning into an informational chip when a vision relay is
 *    configured (and suppress it altogether if the relay model name
 *    is the same as the chat model — pathological case but possible).
 *
 *  The vision-relay model id is non-sensitive: it already appears on
 *  the relay chips that render during a streamed turn, so exposing
 *  it here doesn't leak anything new.
 */
export interface WorkspaceDefaults {
  default_chat_provider_id: string | null;
  default_chat_model_id: string | null;
  vision_relay_provider_id: string | null;
  vision_relay_model_id: string | null;
  /** An embedding model is set up, so file and note search can work. */
  embedding_configured?: boolean;
}

// ---- Admin analytics ----
/** Headline numbers powering the dashboard cards. */
export interface AnalyticsSummary {
  window_days: number;
  total_users: number;
  active_users_window: number;
  messages_today: number;
  messages_window: number;
  prompt_tokens_window: number;
  completion_tokens_window: number;
  total_tokens_window: number;
  cost_usd_today: number;
  cost_usd_window: number;
  /** The part of the cost that is an estimate from the price table. */
  estimated_cost_usd_window?: number;
  /** Calls with no known cost: not in the cost figure. */
  unknown_cost_calls_window?: number;
  embedding_tokens_window?: number;
  /** Calls made for no one (background work with no owner). */
  unattributed_calls_window?: number;
  unattributed_cost_usd_window?: number;
  ledger_since?: string | null;
  display_currency?: string | null;
  display_currency_rate?: number | null;
}

export interface AnalyticsTimeseriesPoint {
  day: string;
  messages: number;
  prompt_tokens: number;
  completion_tokens: number;
  cost_usd: number;
  estimated_cost_usd?: number;
  unknown_cost_calls?: number;
  embedding_tokens?: number;
}

export interface AnalyticsUserRow {
  user_id: string;
  username: string;
  email: string;
  messages_window: number;
  prompt_tokens_window: number;
  completion_tokens_window: number;
  cost_usd_window: number;
  last_active_at: string | null;
  estimated_cost_usd_window?: number;
  unknown_cost_calls_window?: number;
}

/** What kind of figure a cost is. "unknown" is not zero: there was no
 *  reported cost and no price to estimate from. */
export type CostKind = "reported" | "estimated" | "free" | "unknown";

export interface AnalyticsModelRow {
  model_id: string;
  messages_window: number;
  prompt_tokens_window: number;
  completion_tokens_window: number;
  cost_usd_window: number;
  /** Every call to the model (not only chat replies), from the usage ledger. */
  calls_window?: number;
  cost_kind?: CostKind;
  estimated_cost_usd_window?: number;
  unknown_cost_calls_window?: number;
}

/** Per-feature totals (chat, helper agents, memory, embeddings…). */
export interface AnalyticsSourceRow {
  source: string;
  calls_window: number;
  prompt_tokens_window: number;
  completion_tokens_window: number;
  cost_usd_window: number;
  cost_kind?: CostKind;
  estimated_cost_usd_window?: number;
  unknown_cost_calls_window?: number;
}

/** One model's price, USD per million tokens. */
export interface ModelPriceFigure {
  input_usd_per_mtok: number;
  output_usd_per_mtok: number;
  cached_input_usd_per_mtok: number | null;
  as_of: string | null;
}

export interface ModelPriceRow {
  provider_id: string;
  provider_name: string;
  provider_type: string;
  /** "*" = a manual price for every model of the provider. */
  model_id: string;
  display_name: string | null;
  catalog: ModelPriceFigure | null;
  manual: ModelPriceFigure | null;
  effective: "manual" | "catalog" | "free" | "reported" | "unknown";
  recent_calls: number;
  recent_unknown_calls: number;
}

export interface ModelPrices {
  rows: ModelPriceRow[];
  catalog_oldest: string | null;
}

// ---- End-user usage dashboard (Phase 8) ----
/** Self-scoped headline numbers + the caller's own quota posture.
 * Reuses {@link AnalyticsTimeseriesPoint} / {@link AnalyticsModelRow}
 * for the trend + by-model views. ``*_cap`` is null when unlimited. */
export interface MyUsageSummary {
  window_days: number;
  messages_window: number;
  prompt_tokens_window: number;
  completion_tokens_window: number;
  total_tokens_window: number;
  cost_usd_window: number;
  messages_today: number;
  cost_usd_today: number;
  daily_used: number;
  daily_cap: number | null;
  monthly_used: number;
  monthly_cap: number | null;
  verdict: "ok" | "warn" | "blocked";
  blocking_window: "daily" | "monthly" | null;
  /** Whether the token allowance or the dollar limit is (nearly) used up. */
  blocking_unit?: "tokens" | "dollars" | null;
  monthly_cost_usd?: number;
  monthly_cost_cap_usd?: number | null;
  estimated_cost_usd_window?: number;
  unknown_cost_calls_window?: number;
  embedding_tokens_window?: number;
  ledger_since?: string | null;
  display_currency?: string | null;
  display_currency_rate?: number | null;
}

// ---- Admin observability (live console + grouped errors) ----
export interface ErrorEventRow {
  id: string;
  created_at: string;
  fingerprint: string;
  level: string;
  logger: string;
  exception_class: string | null;
  message: string;
  route: string | null;
  method: string | null;
  status_code: number | null;
  request_id: string | null;
  user_id: string | null;
  resolved_at: string | null;
}

export interface ErrorEventDetail extends ErrorEventRow {
  stack: string | null;
  extra: Record<string, unknown> | null;
}

/** Live process metrics for the admin health panel (`GET /admin/metrics`).
 *  Process-local and reset on restart — with a single uvicorn worker there is
 *  exactly one process to describe. */
export interface RuntimeMetrics {
  uptime_seconds: number;
  /** Home Assistant voice bridge (R-200). */
  wyoming?: {
    state: "off" | "not_started" | "listening";
    reason: string | null;
    host?: string;
    port?: number;
    last_client_at?: string;
    last_utterance_at?: string;
  };
  requests: {
    total: number;
    by_class: Record<string, number>;
    error_rate_pct: number;
  };
  latency_ms: {
    samples: number;
    p50: number;
    p95: number;
    p99: number;
    max: number;
    slowest_route: string | null;
    slowest_ms: number;
  };
  db_pool:
    | { available: false }
    | {
        available: true;
        checked_out: number;
        size: number;
        overflow: number;
        capacity: number;
        utilisation_pct: number;
      };
  streams: { active: number; retained: number };
  background_tasks: number;
  /** How late the event loop woke, in ms (blocking work shows up here). */
  loop_lag?: { last_ms: number; max_1m_ms: number };
  memory_rss_bytes: number | null;
}

export interface ErrorGroupRow {
  fingerprint: string;
  level: string;
  logger: string;
  exception_class: string | null;
  sample_message: string;
  occurrences: number;
  last_seen_at: string;
  first_seen_at: string;
  resolved: boolean;
}

/** A row in the admin's "assign models" picker. */
export interface AdminModelOption {
  provider_id: string;
  provider_name: string;
  model_id: string;
  display_name: string;
  context_window?: number | null;
  /** Custom Models surface here as model_id "custom:<uuid>". */
  is_custom?: boolean;
  base_display_name?: string | null;
  /** The built-in Promptly model: first in the list, ticked by default for a new person. */
  is_builtin?: boolean;
}

// ---- Auth response — discriminated by ``status`` ----
//
// The backend returns one of three shapes from /auth/login. Modelling
// it as a discriminated union lets the frontend type-narrow on
// ``status`` and only access the populated fields.

export type MfaMethod = "totp" | "email";

/** Real session — login completed, no MFA in the way. */
export interface AuthResponseOk {
  status: "ok";
  user: User;
  access_token: string;
  token_type: "bearer";
  expires_in: number;
}

/** User has MFA enrolled — present a verify screen for the named method. */
export interface AuthResponseMfaRequired {
  status: "mfa_required";
  challenge_token: string;
  expires_in: number;
  method: MfaMethod;
  /** Masked destination ("a***@example.com") shown on email-method verify. */
  email_hint?: string | null;
}

/** ``app_settings.mfa_required`` is on but the user has no method yet. */
export interface AuthResponseMfaEnrollmentRequired {
  status: "mfa_enrollment_required";
  enrollment_token: string;
  expires_in: number;
}

export type AuthResponse =
  | AuthResponseOk
  | AuthResponseMfaRequired
  | AuthResponseMfaEnrollmentRequired;

export interface TokenResponse {
  access_token: string;
  token_type: "bearer";
  expires_in: number;
}

// ---- Models ----
export type ProviderType =
  | "openrouter"
  | "openai"
  | "anthropic"
  | "gemini"
  | "ollama"
  | "openai_compatible"
  // First-class DeepSeek. Wire-compatible with `openai_compatible` —
  // the dedicated tile in AddProviderModal pre-fills the base URL,
  // and the chat client attaches DeepSeek's `thinking` +
  // `reasoning_effort` request fields when reasoning is enabled.
  | "deepseek"
  // First-class Atlas Cloud. OpenAI-compatible aggregator — the tile in
  // AddProviderModal pre-fills its `api.atlascloud.ai/v1` base URL.
  | "atlascloud"
  // The agents on the person's own computer, lent by the desktop app
  // app there. Only ever that person's, and for their own chat messages.
  | "computer";

/**
 * Compact summary of the model's upstream endpoint data policies.
 * Currently only populated for OpenRouter providers (via the
 * `/models/{id}/endpoints` API). `null`/undefined means we don't
 * have privacy info for this model — the UI shows nothing, rather
 * than guessing.
 */
export interface ModelPrivacy {
  endpoints_count: number;
  training_endpoints: number;
  retains_prompts_endpoints: number;
  zdr_endpoints: number;
  max_retention_days: number | null;
}

export interface ModelInfo {
  id: string;
  display_name: string;
  context_window?: number | null;
  pricing?: Record<string, unknown> | null;
  description?: string | null;
  /**
   * True if the upstream catalog reports the model accepts image input
   * (per OpenRouter's `architecture.input_modalities`). Drives the
   * "Vision" badge in the model selector and gates image attachments
   * in chat (Phase 4).
   */
  supports_vision?: boolean;
  privacy?: ModelPrivacy | null;
}

export interface Provider {
  id: string;
  name: string;
  type: ProviderType;
  base_url: string | null;
  api_key_masked: string | null;
  enabled: boolean;
  models: ModelInfo[];
  /**
   * Curated whitelist of model IDs surfaced in the chat picker.
   * `null` means "expose every model in `models`".
   */
  enabled_models: string[] | null;
  created_at: string;
}

export interface AvailableModel {
  provider_id: string;
  provider_name: string;
  provider_type: ProviderType;
  model_id: string;
  display_name: string;
  context_window?: number | null;
  supports_vision?: boolean;
  /** True when the model can *emit* images (used by the Defaults →
   *  Image generation picker, and hidden from the chat model picker
   *  since image-output models aren't conversational). */
  supports_image_output?: boolean;
  /** True when the model has a native reasoning/effort knob; false → the
   *  Effort control falls back to a guided chain-of-thought prompt. */
  supports_native_reasoning?: boolean;
  /** True when this entry represents a Custom Model (admin-curated
   *  assistant with a personality + knowledge library). Custom-model
   *  rows carry a synthetic ``model_id`` of the form ``custom:<uuid>``;
   *  the backend resolves it back to the underlying base model at
   *  chat time. */
  is_custom?: boolean;
  /** A custom model with no model behind it yet (the built-in Promptly
   *  model before an admin picks one). It's listed so the picker can say
   *  so; a message sent to it gets a plain "an admin needs to choose a
   *  model" answer. Its ``provider_id`` is only a placeholder. */
  needs_setup?: boolean;
  /** The built-in Promptly model: first in an admin's "which models" list
   *  for a person, and ticked by default for a new one. */
  is_builtin?: boolean;
  /** Only set when ``is_custom`` is true. Raw ``CustomModel.id`` uuid. */
  custom_model_id?: string | null;
  /** Where a model on the person's own computer runs ("Claude Code on
   *  STUDY-PC"): its subtitle in the picker. */
  note?: string | null;
  /** Only set when ``is_custom`` is true. Used as the subtitle in the
   *  model picker so users can see "GPT-4o" under the custom name. */
  base_display_name?: string | null;
}

export interface TestConnectionResult {
  ok: boolean;
  error?: string | null;
  model_count?: number | null;
}

// ---- Chat ----
export type MessageRole = "user" | "assistant" | "system";

export interface Source {
  title: string;
  url: string;
  snippet: string;
  /** ``file`` — a passage from the user's own files (WP-5.2); ``url`` is
   *  then an in-app link (``/files/f/{id}?page=…``) that opens the file
   *  where the passage is. Web citations leave it unset. */
  kind?: "file";
  file_id?: string;
  /** Where in the file — "page 3", "Budget · row 12". */
  location?: string;
  page?: number;
  tab?: string;
  row?: number;
}

/** A citation that opens a file inside the app (not an external page). */
export function isFileSource(s: Source): boolean {
  return s.kind === "file" && typeof s.url === "string" && s.url.startsWith("/files/f/");
}

export interface MessageAttachmentSnapshot {
  id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  /** Provenance hint (Phase B3): set on AI-generated artefacts so the
   *  side-panel viewer can route a PDF chip into the editable
   *  Markdown editor (``"rendered_pdf"``) vs the read-only preview
   *  (``null`` — ordinary user upload). Mirror of the backend
   *  ``GeneratedKind`` enum, kept loose-typed so the UI doesn't break
   *  if a new generated kind ships before this file is updated. */
  source_kind?: string | null;
  /** When this row is a *rendered* artefact, the id of the editable
   *  source it was rendered from (e.g. the markdown the PDF came
   *  from). ``null`` for user uploads and for source rows themselves. */
  source_file_id?: string | null;
}

/** What filled the model's context on a turn (WP-1.4). ``parts`` are
 *  estimated from text size and scaled to the provider's real total. */
export interface ContextUsage {
  total: number;
  measured: boolean;
  parts: {
    /** Standing instructions: guidelines, tool guidance, workspace/chat prompts. */
    instructions: number;
    /** Looked up for this message: date/time, memories, files, @-mentions. */
    turn: number;
    /** Tool definitions. */
    tools: number;
    /** The conversation itself, including tool results. */
    history: number;
  };
}

export interface ChatMessage {
  id: string;
  conversation_id: string;
  role: MessageRole;
  content: string;
  sources?: Source[] | null;
  /** Tool Activity Card — the persisted per-turn tool log on assistant
   *  rows ({id, name, ok, error?, error_kind?, elapsed_ms?, meta?}).
   *  Lets scrollback render the same collapsed activity summary the
   *  live stream showed. ``null``/absent when no tools ran. */
  tool_calls?: PersistedToolCall[] | null;
  /** Talk (0300): ``{spoken, interrupted, heard_chars, …}`` on a turn
   *  that was spoken. Drives the "Spoken" mark and "Interrupted" note. */
  voice?: { spoken?: boolean; interrupted?: boolean; [k: string]: unknown } | null;
  /** Files attached to the message:
   *  - on ``user`` rows: files the user picked via the paperclip modal.
   *  - on ``assistant`` rows: artefacts produced by tool calls during
   *    that turn (Phase A1). Either way the chip UI renders identically. */
  attachments?: MessageAttachmentSnapshot[] | null;
  created_at: string;
  // Assistant-only performance metrics. Undefined / null for user and
  // system messages and for historical rows produced before metrics
  // tracking was added.
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  /** Size of the last request in this turn and what filled it — what the
   *  context meter shows. ``prompt_tokens`` is the sum over tool calls. */
  context_usage?: ContextUsage | null;
  ttft_ms?: number | null;
  total_ms?: number | null;
  /** Which model produced this assistant reply (raw id; resolved to a
   *  friendly name in the UI). Stamped per turn, so each regenerated
   *  sibling version carries its own — drives "made with X" in the stats. */
  model_id?: string | null;
  /** Total dollar cost reported by the provider (model + paid tools).
   *  Floats; ``null`` when the provider didn't surface a cost. */
  cost_usd?: number | null;
  /** Client-only: set on the just-streamed assistant message when the
   *  upstream stopped because it hit the output-token ceiling
   *  (finish_reason "length") rather than finishing naturally. Drives
   *  the "response was cut off" hint + regenerate nudge. Not persisted,
   *  so it's only present until the next reload. */
  truncated?: boolean;
  /** Stamped by the in-place edit endpoint when the conversation
   *  owner hand-corrects an assistant reply. Null on every original-
   *  state row. The UI uses this to render an "edited" badge. */
  edited_at?: string | null;
  /** Phase 4b — UUID of the user that actually sent this message.
   *  Populated for ``role === "user"`` rows; ``null`` for assistant
   *  / system rows. The UI looks this up against the conversation's
   *  participants to render "from Jane" chips on shared chats. */
  author_user_id?: string | null;
  /** Asked in the Ask panel, not sent yet: what was open. */
  looking_at?: { app: string; kind?: string; id?: string } | null;
  /** Phase 2.6 — in-thread regeneration versioning. ``parent_id`` is the
   *  lineage link. The pager fields are only present when a message has
   *  more than one sibling version: ``version_index`` is 1-based,
   *  ``version_count`` the total, and ``sibling_ids`` the ordered ids
   *  used for prev/next navigation. Absent when there's a single
   *  version (no pager). */
  parent_id?: string | null;
  version_index?: number | null;
  version_count?: number | null;
  sibling_ids?: string[] | null;
}

export interface ConversationSummary {
  id: string;
  title: string | null;
  model_id: string | null;
  provider_id: string | null;
  pinned: boolean;
  starred: boolean;
  /** Three-mode web-search preference (Phase D1). Replaces the
   *  legacy ``web_search`` boolean. */
  web_search_mode: WebSearchMode;
  /** DeepSeek-only knob. `null`/`undefined` means "no override —
   *  let the provider's API default kick in"; only set for DeepSeek
   *  conversations where the user has explicitly picked an effort. */
  reasoning_effort?: ReasoningEffort | null;
  created_at: string;
  updated_at: string;
  /** Phase 4b — caller's relationship to the chat. ``"owner"`` is
   *  the default for back-compat with code paths that don't yet
   *  read shared chats. */
  role?: "owner" | "collaborator";
  /** Phase 4c — branching metadata. All ``null`` on regular chats;
   *  populated when this chat was forked from another via the
   *  ``/branch`` endpoint. The frontend uses ``parent_conversation_id``
   *  to render a "branched from" chip linking back to the source. */
  parent_conversation_id?: string | null;
  parent_message_id?: string | null;
  branched_at?: string | null;
  /** Phase Z1 — temporary chat lifecycle.
   *  ``null`` for normal permanent chats. ``"ephemeral"`` chats are
   *  deleted as soon as the user navigates away. ``"one_hour"`` chats
   *  auto-delete 1 hour after the last message; ``expires_at`` carries
   *  the live deadline so the UI can render a countdown. */
  temporary_mode?: TemporaryMode | null;
  expires_at?: string | null;
  /** Phase P1 — Workspaces. Non-null when this chat lives inside a
   *  :class:`Workspace`. Drives the sidebar grouping + breadcrumb. */
  workspace_id?: string | null;
  /** Workspace-chat visibility: ``"private"`` (creator-only) or
   *  ``"workspace"`` (members can read; sending stays creator-only). The
   *  creator toggles it; drives the share control + read-only banner. */
  visibility?: "private" | "workspace";
  /** Chat folders (0148). Non-null when this personal chat lives in a
   *  user-created sidebar folder. Mutually exclusive with ``workspace_id``. */
  folder_id?: string | null;
  /** Phase 1 — per-conversation custom instructions / system prompt.
   *  Free-text steer set from the chat header's "Instructions" editor.
   *  Null / empty when unset. */
  system_prompt?: string | null;
  /** Phase 9 — when true, auto-capture is paused for this conversation.
   *  Existing memories are still injected; only new fact extraction is off. */
  memory_capture_paused?: boolean;
  /** Archive (0082). ISO timestamp when the chat was archived, else
   *  ``null``/absent. Archived chats are hidden from the sidebar + global
   *  search and live on the dedicated Archive page. */
  archived_at?: string | null;
}

/** Phase Z1 — short-lived conversation modes. See ConversationSummary
 *  for full semantics. ``ephemeral`` = "incognito tab", ``one_hour`` =
 *  "scratchpad with sliding TTL". */
export type TemporaryMode = "ephemeral" | "one_hour";

/** Identity of a user that participates in a shared conversation —
 *  owner or accepted collaborator. */
export interface ConversationParticipant {
  user_id: string;
  username: string;
  email: string;
}

export interface ConversationDetail extends ConversationSummary {
  messages: ChatMessage[];
  /** Phase 4b — owner identity, used to attribute author chips. */
  owner?: ConversationParticipant | null;
  /** Phase 4b — accepted collaborators. Empty for solo chats; the
   *  presence of any entry tells the UI to render author chips on
   *  user messages so it's clear who said what. */
  collaborators?: ConversationParticipant[];
}

/** One match from ``GET /chat/conversations/search``. The snippet
 *  contains ``<mark>…</mark>`` runs around the matched terms; the
 *  sidebar renders it via ``dangerouslySetInnerHTML`` after the
 *  server already escaped everything else. */
export interface ConversationSearchHit {
  conversation_id: string;
  message_id: string;
  conversation_title: string | null;
  role: MessageRole;
  snippet: string;
  rank: number;
  created_at: string;
  /** Whether the match lives in a conversation the caller owns or
   *  one that was shared to them. Powers the two palette sections. */
  access: "owner" | "collaborator";
  /** How the hit was found (Phase 7): exact keyword, semantic
   *  (meaning-based), or both. Absent on older backends → treat as
   *  keyword. */
  match?: "keyword" | "semantic" | "hybrid";
}

export interface SendMessageResponse {
  stream_id: string;
  user_message: ChatMessage;
}

/** State of a single tool invocation streamed via SSE. Lives in
 *  ``chatStore.toolInvocations`` while the assistant turn is in flight
 *  and is cleared at the start of the next stream — once the assistant
 *  message is committed, attachments and the textual reply already
 *  carry the lasting record of what happened. */
export type ToolInvocationStatus = "pending" | "ok" | "error";

export interface ToolInvocation {
  /** OpenAI's per-call ``id`` — stable across the started/finished pair. */
  id: string;
  name: string;
  status: ToolInvocationStatus;
  /** Populated for ``error`` status; null while pending or on success. */
  error?: string | null;
  /** Distinguishes benign failure classes ("per_turn_cap", "timeout")
   *  from real tool errors so the activity card can tone them down. */
  errorKind?: string | null;
  /** Latest ``tool_progress`` note from a long-running tool (e.g.
   *  run_agents "2/4 agents done"). Shown under the running header;
   *  cleared irrelevant once the call finishes. */
  progressMessage?: string | null;
  /** Structured progress payload from a ``tool_progress`` event — e.g.
   *  run_agents' per-agent state array for the live fan-out view. */
  progressData?: ToolProgressData | null;
  /** Wall-clock duration of the call, reported on ``tool_finished``. */
  elapsedMs?: number | null;
  /** Files the tool produced. Only present on the ``finished`` event,
   *  but kept on the invocation so the UI can render a per-tool chip
   *  group inline before the assistant message is finalised. */
  attachments?: MessageAttachmentSnapshot[] | null;
  /** Tool-specific structured data (e.g. an image-gen prompt + model)
   *  surfaced for richer UI affordances. Opaque to the chat layer. */
  meta?: Record<string, unknown> | null;
  /** The reply has stopped at this call and is waiting for a yes or no
   *  (``tool_ask``): the approval card's meta. Cleared when it finishes. */
  ask?: Record<string, unknown> | null;
}

/** One sub-agent's live row in a run_agents fan-out (from the
 *  ``tool_progress`` event's structured ``data.agents``). */
export interface AgentProgress {
  label: string;
  task: string;
  status: "running" | "done" | "failed";
  detail: string;
  activity: number;
}

/** Structured ``tool_progress`` payload. Currently only run_agents
 *  emits one (the per-agent fan-out state). */
export interface ToolProgressData {
  agents?: AgentProgress[];
}

/** One entry of ``messages.tool_calls`` — the persisted per-turn tool
 *  log stamped onto assistant rows at finalize (Tool Activity Card).
 *  Compact by design: attachments and sources live on their own
 *  message columns, so scrollback re-derives the card from this plus
 *  those. Field names mirror the wire/JSONB shape (snake_case). */
export interface PersistedToolCall {
  id: string;
  name: string;
  ok: boolean;
  error?: string | null;
  error_kind?: string | null;
  elapsed_ms?: number | null;
  meta?: Record<string, unknown> | null;
}

/** State of a single vision-relay captioning call streamed via SSE.
 *
 *  When a user attaches an image to a chat whose active model can't
 *  read images natively, the backend routes each image through an
 *  admin-configured vision model to produce a text caption first.
 *  Each image emits a ``vision_relay_started`` / ``vision_relay_finished``
 *  pair which feeds this struct via ``chatStore.visionRelayInvocations``.
 *
 *  Lives in the store alongside ``toolInvocations`` and is cleared at
 *  the start of the next stream — the relayed captions are spliced
 *  into the chat model's prompt server-side, so the lasting record
 *  is the assistant reply itself (just like search citations end up
 *  in the sources footer, not in the live tool chip). */
export type VisionRelayStatus = "pending" | "ok" | "error";

export interface VisionRelayInvocation {
  /** UUID of the ``UserFile`` being captioned; stable across the
   *  started/finished pair. */
  id: string;
  /** 1-based ordering used by the chip ("Image #1", "Image #2", …)
   *  so multi-image sends are distinguishable at a glance. */
  index: number;
  filename: string;
  status: VisionRelayStatus;
  /** Display name of the provider hosting the relay model (e.g.
   *  "Gemini"). Populated on ``started`` so the pending chip can
   *  already tell the user *who* is doing the captioning. */
  relayProviderName: string;
  /** Catalog id of the relay model (e.g. ``gemini-2.0-flash``). */
  relayModelId: string;
  /** Caption text — populated on success. Null while pending or on
   *  error. The chip uses this for a click-to-expand tooltip so the
   *  user can see exactly what the chat model received. */
  caption?: string | null;
  /** Human-readable failure reason — populated on error. Surfaces in
   *  the red chip's hover tooltip. */
  error?: string | null;
}

// ---- MFA ----
export interface MfaStatus {
  enrolled: boolean;
  method: MfaMethod | null;
  enrolled_at: string | null;
  last_used_at: string | null;
  backup_codes_remaining: number;
  trusted_devices_count: number;
}

export interface MfaTrustedDevice {
  id: string;
  label: string;
  ip: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
}

/** TOTP enrollment payload. ``qr_data_uri`` is a self-contained PNG. */
export interface MfaTotpEnrollPayload {
  secret: string;
  otpauth_uri: string;
  qr_data_uri: string;
}

export interface MfaEmailEnrollPayload {
  sent: boolean;
  expires_in: number;
  email_hint: string;
}

export interface MfaEmailSendPayload {
  sent: boolean;
  expires_in: number;
  email_hint: string;
}

/**
 * Returned by every MFA setup-verify endpoint. ``backup_codes`` is the
 * one and only delivery — the user MUST copy them down before leaving
 * the screen. ``access_token`` is populated only by the ``forced``
 * variants (which finish a forced-enrollment login flow) — for an
 * already-authenticated user enabling MFA from settings it's an empty
 * string.
 */
export interface MfaEnrollmentCompletePayload {
  user: User;
  access_token: string;
  token_type: "bearer";
  expires_in: number;
  method: MfaMethod;
  backup_codes: string[];
}

export interface MfaBackupCodesPayload {
  codes: string[];
}
