# Telegram authoring capabilities

Research for wayfinder ticket [#115](https://github.com/velosipedist/susanin/issues/115)
(December 2026). Sources are Telegram's primary Bot API, Bot Features, Mini Apps,
Webhook, FAQ and Telegram Login/OIDC documentation, plus the project's own
decision records where the question compares a capability with Susanin's
existing design. Access date: 2026-12-28. Telegram documentation is live and
versioned; the Bot API changelog currently lists **Bot API 10.5 (November 22,
2026)** ([Bot API changelog](https://core.telegram.org/bots/api-changelog));
numbers below are from the pages cited and Telegram notes limits may change.

## Summary of constraints and recommendations

| Area | Hard constraints (primary sources) | Recommendation for Susanin |
| --- | --- | --- |
| Bot commands | Command 1–32 chars, `[a-z0-9_]`; description 1–256; at most 100 commands per `setMyCommands` call; scopes are display only and updates carry no scope proof. | Keep a tiny command set (`/start`, `/help`, optional `/author`); authorize every command server-side against the Account, never by scope. |
| Deep links | `?start=` payload: `A-Za-z0-9_-`, max 64 chars, base64url recommended; becomes `/start <payload>`. Mini App `?startapp=<value>` is delivered as `start_param` and GET `tgWebAppStartParam`; no max length is stated in the Mini App pages checked. | Use URL path/query for screen routing and a short opaque `startapp` token (fit within 64 chars) resolved server-side; never treat it as authorization. |
| Opening Mini App | Inline `web_app` buttons are private-chat only and require an HTTPS `WebAppInfo.url`; MenuButtonWebApp also launches a Mini App; KeyboardButton `web_app` opens the App but `initData` is empty for keyboard-button launches. | Keep the existing private-chat inline `web_app` button; add a MenuButtonWebApp entry if persistent access is wanted; use HTTPS public URLs. |
| Photos | `getFile` downloads max 20 MB; download link valid ≥ 1 h; `file_id` is per-bot and persistent; `sendPhoto` accepts ≤ 10 MB with width+height ≤ 10,000 total and aspect ≤ 20; multipart upload 10 MB photo / 50 MB other; URL 5 MB photo / 20 MB other; albums are 2–10 items; captions ≤ 1,024 chars. | For authoring intake, accept one photo/document per message; download immediately via `getFile` (≤ 20 MB) and store in app storage; keep `file_id` only as a convenience; never expose the bot token download URL. Prefer document upload when preserving originals matters. |
| Inline keyboards | `callback_data` is 1–64 **bytes**; callbacks display a progress bar until `answerCallbackQuery`; answer text 0–200 chars. | Use compact opaque callback IDs, not JSON; always answer callbacks immediately; use Mini App URLs for complex editing flows. |
| Editing / progress / limits | Edit messages with no `reply_markup` or with inline keyboards; text 1–4,096 chars; caption 0–1,024 chars; `sendChatAction` status lasts ≤ 5 s; `sendMessageDraft` is a temporary 30-second preview. FAQ guidance: avoid > 1 msg/s per chat, > 20 msg/min in groups, ~30 msg/s broadcast; `429` returns `retry_after`. | Throttle one status message per operation to ≤ 1 edit/s, coalesce updates, back off on `retry_after`; use `sendChatAction` for brief work and `sendMessageDraft` only for streaming text in private chats. |
| Webhooks | HTTPS TLS 1.2+ on ports 443/80/88/8443, IPv4, cert CN/SAN match, no redirects; `secret_token` 1–256 chars arrives in `X-Telegram-Bot-Api-Secret-Token`; non-2xx is retried then dropped after reasonable attempts; `max_connections` 1–100 (default 40); updates kept ≤ 24 h; webhooks and `getUpdates` are mutually exclusive. | If switching from polling: verify `secret_token` in constant time, return `200` immediately, enqueue work, dedupe by `update_id`, monitor `getWebhookInfo`. Current polling is acceptable per Telegram FAQ. |
| Mini App auth | `initData` is validated server-side with HMAC-SHA256 (`WebAppData` key over bot token, then data-check-string) and an `auth_date` check; no fixed TTL is specified; `initDataUnsafe` must not be trusted. | Keep OIDC for the desktop admin app (ADR 0001). If a Telegram admin Mini App is added, exchange validated `initData` for the existing signed session cookie, then enforce admin on every `/api/admin/*` request. |
| Map | Telegram documents platform/version/WebView debugging but promises no specific WebView engine/WebGL version; Mapbox GL JS v3 and MapLibre GL JS v6 require WebGL2; OSM's public tile servers require attribution, valid Referer/User-Agent, caching ≥ 7 days, no bulk/offline use, and offer no SLA. | Feasible with runtime WebGL2 detection and graceful fallback; prefer MapLibre GL JS with self-hosted or contracted OSM-derived vector tiles over `tile.openstreetmap.org` in production; test inside real iOS/Android Telegram WebViews. |

---

## 1. Bot command routing and deep links

### Commands

- Commands start with `/`, are **up to 32 characters**, and use Latin letters,
  numbers and underscores; simple lowercase text is recommended. Commands
  should be specific (`/newlocation`) rather than generic with arguments
  ([Bot Features — Commands](https://core.telegram.org/bots/features#commands)).
- The `BotCommand` object restricts `command` to **1–32 characters**, lowercase
  English letters, digits and underscores, and `description` to **1–256
  characters**. `setMyCommands` accepts **at most 100 commands**
  ([Bot API — BotCommand](https://core.telegram.org/bots/api#botcommand),
  [Bot API — setMyCommands](https://core.telegram.org/bots/api#setmycommands)).
- `/start`, `/help` and `/settings` are the global commands Telegram asks all
  developers to support ([Bot Features — Global Commands](https://core.telegram.org/bots/features#commands)).
- Command scopes control what the client shows, but Bot API updates **contain
  no information about the scope**; the backend must always verify that a
  received command is valid and that the user is authorized to use it
  ([Bot Features — Command Scopes](https://core.telegram.org/bots/features#commands)).
- Bots with privacy mode in groups receive only explicitly addressed commands,
  general commands when the bot was last to send, inline messages and replies;
  private chats always deliver all messages ([Bot Features — Privacy Mode](https://core.telegram.org/bots/features#privacy-mode),
  [Bot FAQ — What messages will my bot get?](https://core.telegram.org/bots/faq#what-messages-will-my-bot-get)).

### Bot deep links

- A Bot deep link has the form `https://t.me/<bot_username>?start=<payload>`.
  Allowed payload characters are **`A-Z`, `a-z`, `0-9`, `_` and `-`**;
  base64url is recommended; the parameter can be **up to 64 characters** long.
  Opening the link sends `/start <payload>` to the bot. Group links use
  `?startgroup=<payload>` and produce `/start@your_bot <payload>`
  ([Bot Features — Deep Linking](https://core.telegram.org/bots/features#deep-linking)).
- `https://t.me/<bot_username>` opens the bot chat and passes parameters
  directly, without user input ([Bot Features — Deep Linking](https://core.telegram.org/bots/features#deep-linking)).

### Mini App deep links

- A bot's **main Mini App** can be opened by `https://t.me/botusername?startapp`
  and a named direct-link Mini App by
  `https://t.me/botusername/appname?startapp=command`; `mode=compact` opens at
  half-height instead of full-screen height ([Bot Mini Apps — Launching the main Mini App](https://core.telegram.org/bots/webapps#launching-the-main-mini-app),
  [Bot Mini Apps — Direct Link Mini Apps](https://core.telegram.org/bots/webapps#direct-link-mini-apps)).
- A non-empty `startapp` parameter is passed to the Mini App in the
  `start_param` field of `WebAppInitData` and in the GET parameter
  `tgWebAppStartParam` ([Bot Mini Apps — Launching the main Mini App](https://core.telegram.org/bots/webapps#launching-the-main-mini-app),
  [Bot Mini Apps — Direct Link Mini Apps](https://core.telegram.org/bots/webapps#direct-link-mini-apps),
  [Bot Mini Apps — WebAppInitData](https://core.telegram.org/bots/webapps#webappinitdata)).
  The `WebAppInitData` table describes `start_param` as the attachment-menu
  `startattach` value, while the direct-link sections state `startapp` is passed
  there; both official statements should be handled (see recommendation).
- Direct-link Mini Apps start full-screen by default since Bot API 7.6; they
  have **no access to the chat** (cannot read or send chat messages) and receive
  `chat_type` and `chat_instance` ([Bot Mini Apps — Direct Link Mini Apps](https://core.telegram.org/bots/webapps#direct-link-mini-apps)).
- The Mini App pages checked do **not** state a maximum length or character set
  for `startapp` (only the bot `start` deep-link parameter's 64-character limit
  is documented). Treat 64 URL-safe base64url characters as the safe budget,
  and keep `startapp` short regardless.

**Recommendation.** Route bot commands to minimal, server-authorized actions.
For Mini App screens, put the route in the Mini App URL path/query (for example
`/<prefix>/admin/tours/<alias>/...` as the existing admin app already does) and
use `startapp` only as an opaque, short context token for links opened from
outside Telegram. Resolve the token server-side after authentication; verify
admin role and Tour existence/visibility before rendering or mutating. Never
treat `start_param` as proof of anything: it is client-visible and only as
trustworthy as the validated `initData` that carries it.

## 2. Opening the Mini App from bot buttons

- **Inline keyboard button `web_app`**: launches the `WebAppInfo.url` in a
  private chat between the user and the bot; not supported in business-account
  messages or ephemeral messages. The Mini App receives user information and a
  unique `query_id`; the bot can call `answerWebAppQuery` to send a message on
  the user's behalf and close the App
  ([Bot Mini Apps — Inline Button Mini Apps](https://core.telegram.org/bots/webapps#inline-button-mini-apps),
  [Bot API — InlineKeyboardButton](https://core.telegram.org/bots/api#inlinekeyboardbutton),
  [Bot API — answerWebAppQuery](https://core.telegram.org/bots/api#answerwebappquery)).
- **Menu button**: `setChatMenuButton` changes the default or per-chat menu
  button; `MenuButtonWebApp` has `text` and `web_app`, and may point at a `t.me`
  link to a bot Web App instead of a raw URL. BotFather can also set the menu
  button ([Bot API — setChatMenuButton](https://core.telegram.org/bots/api#setchatmenubutton),
  [Bot API — MenuButtonWebApp](https://core.telegram.org/bots/api#menubuttonwebapp),
  [Bot Mini Apps — Launching Mini Apps from the Menu Button](https://core.telegram.org/bots/webapps#launching-mini-apps-from-the-menu-button)).
- **Reply keyboard `web_app` button**: available in private chats; the Mini App
  can call `sendData` to send a service message of **up to 4,096 bytes** and
  close, but `WebAppInitData` is **empty when launched from a keyboard button**
  (or from inline mode). `WebAppData.data` and `button_text` are explicitly
  untrusted ("a bad client can send arbitrary data") ([Bot API — KeyboardButton](https://core.telegram.org/bots/api#keyboardbutton),
  [Bot API — WebAppData](https://core.telegram.org/bots/api#webappdata),
  [Bot Mini Apps — Keyboard Button Mini Apps](https://core.telegram.org/bots/webapps#keyboard-button-mini-apps),
  [Bot Mini Apps — WebAppInitData](https://core.telegram.org/bots/webapps#webappinitdata),
  [Bot Mini Apps — sendData](https://core.telegram.org/bots/webapps#initializing-mini-apps)).
- **Main Mini App / profile button**: configuring a Main Mini App in BotFather
  adds a prominent **Launch app** button on the bot profile plus direct-link
  access ([Bot Mini Apps — Launching the main Mini App](https://core.telegram.org/bots/webapps#launching-the-main-mini-app)).
- `WebAppInfo.url` is an **HTTPS URL**; production Mini App links must use HTTPS
  (HTTP links are allowed only in the test environment)
  ([Bot API — WebAppInfo](https://core.telegram.org/bots/api#webappinfo),
  [Bot Features — Testing your bot](https://core.telegram.org/bots/features#testing-your-bot)).
- Security hardening in Bot API 10.2: Mini App methods are disallowed from
  origins different from the original Mini App domain; the protection was
  automatically enabled for all Mini Apps on **July 20, 2026** unless explicitly
  opted out in BotFather ([Bot API — Recent changes, Bot API 10.2](https://core.telegram.org/bots/api#recent-changes)).

**Recommendation.** Use an inline keyboard `web_app` button (the existing bot
already does this, with a plain `url` fallback for non-HTTPS local dev) for the
primary "open authoring" action; it provides `initData` identity and works only
in private chats, which matches Susanin's private bot workflow. Add a
`MenuButtonWebApp` for persistent entry rather than a reply-keyboard `web_app`
button, because keyboard-button launches give empty `initData` and thus cannot
authenticate the Admin. Serve the App from its registered HTTPS origin; do not
embed it on other origins.

## 3. Photo upload, download, albums, hosting and retention

### Receiving and downloading

- A photo message carries `photo: PhotoSize[]` — the available sizes of the
  photo — while an original sent as a file appears as a `document` with fields
  such as `file_name` and `mime_type` ([Bot API — Message](https://core.telegram.org/bots/api#message),
  [Bot API — PhotoSize](https://core.telegram.org/bots/api#photosize)).
- `getFile` returns a `File` and prepares it for download; **bots can download
  files of up to 20 MB** via the cloud Bot API. The download URL is
  `https://api.telegram.org/file/bot<token>/<file_path>` and is guaranteed valid
  for **at least 1 hour**; when it expires, call `getFile` again
  ([Bot API — getFile](https://core.telegram.org/bots/api#getfile),
  [Bot API — File](https://core.telegram.org/bots/api#file),
  [Bot FAQ — Handling Media](https://core.telegram.org/bots/faq#handling-media)).
- `getFile` may **not preserve the original file name and MIME type**; the app
  must save the name and MIME type when it receives the `File`
  ([Bot API — getFile](https://core.telegram.org/bots/api#getfile)).
- `file_id` identifies a file for download/reuse. It is **unique per bot** and
  cannot be transferred to another bot; `file_unique_id` is stable across bots
  but cannot download or reuse. Telegram's FAQ says `file_id`s can be treated as
  persistent ([Bot API — File](https://core.telegram.org/bots/api#file),
  [Bot API — Sending files](https://core.telegram.org/bots/api#sending-files),
  [Bot FAQ — Handling Media](https://core.telegram.org/bots/faq#handling-media)).
- The cloud Bot API has a **50 MB upload** limit; a local Bot API server raises
  upload to 2,000 MB and removes the download limit (official vs local table:
  download 20 MB vs unlimited, upload 50 MB vs 2,000 MB) ([Bot Features — Local Bot API](https://core.telegram.org/bots/features#local-bot-api),
  [Bot API — Using a Local Bot API Server](https://core.telegram.org/bots/api#using-a-local-bot-api-server)).

### Sending and album limits

- Sending files has three paths: reuse an existing `file_id` (no size limit),
  supply an HTTP URL (Telegram downloads it; **5 MB max for photos, 20 MB max
  for other content**), or multipart upload (**10 MB max for photos, 50 MB for
  other files**) ([Bot API — Sending files](https://core.telegram.org/bots/api#sending-files)).
- `sendPhoto` requires the photo to be **at most 10 MB**, with **width and
  height not exceeding 10,000 in total** and **aspect ratio at most 20**; the
  caption is **0–1,024 characters** ([Bot API — sendPhoto](https://core.telegram.org/bots/api#sendphoto)).
- Resending a photo by `file_id` sends **all of its sizes**; it is not possible
  to change the file type when resending by `file_id` ([Bot API — Sending by file_id](https://core.telegram.org/bots/api#sending-by-file_id)).
- Albums use `sendMediaGroup` with **2–10 items**; `InputMediaPhoto` captions are
  **0–1,024 characters** after entity parsing
  ([Bot API — sendMediaGroup](https://core.telegram.org/bots/api#sendmediagroup),
  [Bot API — InputMediaPhoto](https://core.telegram.org/bots/api#inputmediaphoto)).
- Telegram models a `photo` as several `PhotoSize` variants; it does not expose
  a filename/MIME type for those variants, unlike `document`
  ([Bot API — Message](https://core.telegram.org/bots/api#message),
  [Bot API — PhotoSize](https://core.telegram.org/bots/api#photosize)).
  Preserve originals by taking the file/document path rather than relying on
  client-compressed photo variants.

### Hosting and retention implications

- Telegram's storage is not an archive for Susanin: update delivery retains
  updates for **at most 24 hours**, and file download links are valid only
  **at least 1 hour** before needing a fresh `getFile` call
  ([Bot API — Getting updates](https://core.telegram.org/bots/api#getting-updates),
  [Bot API — File](https://core.telegram.org/bots/api#file)).
- `file_id` persistence is useful for re-fetching, but it is bot-specific and
  cannot be shared with another bot; the bot token embedded in the download URL
  is a secret and must stay server-side
  ([Bot API — Sending files](https://core.telegram.org/bots/api#sending-files),
  [Bot API — Making requests](https://core.telegram.org/bots/api#making-requests)).
- Telegram warns that limits may change and that flood limits are not raised in
  the test environment ([Bot Features — Testing your bot](https://core.telegram.org/bots/features#testing-your-bot)).

**Recommendation.** For photo authoring, accept a single photo or document per
message (albums add ordering/reply complexity for little gain). Download
immediately through the API process via `getFile`, enforce the 20 MB download
ceiling before calling, record original name/MIME if the message is a document,
and store the durable copy in Susanin's own storage (or a configured object
store) rather than serving Telegram URLs. Keep `file_id` optionally as a
convenience cache, never as the authoritative copy. When displaying in the bot,
stay under `sendPhoto`'s 10 MB/10,000-total/ratio-20 limits and keep captions
≤ 1,024 chars. Never send `api.telegram.org/file/bot<token>/...` URLs to the
client; proxy or re-host the bytes.

## 4. Inline keyboards and callback data

- An `InlineKeyboardMarkup` is an array of button rows; each
  `InlineKeyboardButton` has `text` plus exactly one action field (for example
  `url`, `callback_data`, `web_app`, `login_url`, `switch_inline_query`,
  `copy_text`) ([Bot API — InlineKeyboardMarkup](https://core.telegram.org/bots/api#inlinekeyboardmarkup),
  [Bot API — InlineKeyboardButton](https://core.telegram.org/bots/api#inlinekeyboardbutton)).
- `callback_data` is **1–64 bytes**, sent in the resulting `CallbackQuery.data`
  ([Bot API — InlineKeyboardButton](https://core.telegram.org/bots/api#inlinekeyboardbutton),
  [Bot API — CallbackQuery](https://core.telegram.org/bots/api#callbackquery)).
- Pressing an inline callback button does **not** send a message to the chat;
  the bot receives a `callback_query` update with `id`, `from`, optional
  `message`, `chat_instance` and `data` ([Bot Features — Inline Keyboards](https://core.telegram.org/bots/features#inline-keyboards),
  [Bot API — CallbackQuery](https://core.telegram.org/bots/api#callbackquery)).
- Telegram clients show a progress bar after a callback press until the bot calls
  `answerCallbackQuery`; the bot must answer even when no notification is needed.
  Notification text is **0–200 characters**; `show_alert` switches to an alert
  ([Bot API — CallbackQuery](https://core.telegram.org/bots/api#callbackquery),
  [Bot API — answerCallbackQuery](https://core.telegram.org/bots/api#answercallbackquery)).
- The docs recommend editing an inline keyboard
  (`editMessageReplyMarkup`/`editMessageText`) instead of sending a new message
  and deleting the old one when navigating or toggling ([Bot Features — Inline Keyboards](https://core.telegram.org/bots/features#inline-keyboards),
  [Bot API — editMessageReplyMarkup](https://core.telegram.org/bots/api#editmessagereplymarkup)).

**Recommendation.** Fit callback data into 64 bytes with a compact opaque
scheme (for example a short action code + numeric IDs, or an opaque server-side
token). Never put JSON, names or free text in `callback_data`; 64 bytes is a
hard byte limit, not characters. Always call `answerCallbackQuery` promptly
(including on errors) and edit the originating message to show the new state.
For multi-field edits or anything that needs a keyboard, open the Mini App via a
`web_app` button/URL instead of building a chat-driven form.

## 5. Message editing, progress/typing and rate limits

### Editing

- Messages can be edited only if they have **no `reply_markup` or an inline
  keyboard**; reply keyboards cannot be edited
  ([Bot API — Updating messages](https://core.telegram.org/bots/api#updating-messages)).
- `editMessageText` text is **1–4,096 characters** after entity parsing;
  `editMessageCaption` captions are **0–1,024 characters**. Business messages
  not sent by the bot and without an inline keyboard can only be edited within
  48 hours (not relevant to normal bot-sent chat messages)
  ([Bot API — editMessageText](https://core.telegram.org/bots/api#editmessagetext),
  [Bot API — editMessageCaption](https://core.telegram.org/bots/api#editmessagecaption)).
- Inline messages and bot-sent messages can be edited with `chat_id` +
  `message_id` or `inline_message_id` ([Bot API — editMessageText](https://core.telegram.org/bots/api#editmessagetext)).

### Typing and streaming progress

- `sendChatAction` shows a status (for example `typing`, `upload_photo`,
  `upload_document`) that is set for **5 seconds or less**; Telegram clears it
  when a message arrives from the bot. Use it only when a response will take a
  noticeable amount of time ([Bot API — sendChatAction](https://core.telegram.org/bots/api#sendchataction)).
- `sendMessageDraft` streams a partial message to a private chat as a temporary
  **30-second preview**; `draft_id` must be non-zero, text is 0–4,096 characters,
  and the bot must call `sendMessage` with the complete message to persist it.
  Optional `can_stop` shows a Stop button and emits a
  `stopped_message_generation` update ([Bot API — sendMessageDraft](https://core.telegram.org/bots/api#sendmessagedraft),
  [Bot Features — Streaming Replies](https://core.telegram.org/bots/features#streaming-replies)).

### Rate limits

- Telegram's FAQ guidance: avoid sending **more than one message per second in
  a single chat**; bots cannot send **more than 20 messages per minute in a
  group**; bulk notifications are limited to about **30 messages per second**
  unless paid broadcasts are enabled. Short bursts may be allowed before `429`
  errors appear ([Bot FAQ — My bot is hitting limits](https://core.telegram.org/bots/faq#my-bot-is-hitting-limits-how-do-i-avoid-this)).
- Bot API responses can include `parameters.retry_after` — seconds to wait after
  exceeding flood control — on errors ([Bot API — ResponseParameters](https://core.telegram.org/bots/api#responseparameters)).
- The test environment does not raise flood limits (and may make them stricter);
  Telegram advises handling errors with retry policies and not depending on
  hardcoded limit values ([Bot Features — Testing your bot](https://core.telegram.org/bots/features#testing-your-bot)).
- Telegram does not publish a separate numeric rate limit for
  `editMessageText` or `sendChatAction` on the pages checked; they are subject
  to the same flood-control errors.

**Recommendation.** For long-running authoring operations (photo download,
OCR/AI extraction, persist), send one status message and edit it at most once
per second, skipping edits when the text has not changed. Keep a per-chat queue
and back off on `429` by `retry_after` (plus jitter). Use `sendChatAction` for
short waits; reserve `sendMessageDraft` for genuinely streaming text in private
chats and always finish with `sendMessage`. Do not send a fresh message per
progress step.

## 6. Webhook response constraints

- Updates can be received by `getUpdates` **or** a webhook; the two are mutually
  exclusive. `getUpdates` returns at most 100 updates with a long-poll timeout;
  pending updates are stored **no longer than 24 hours**
  ([Bot API — Getting updates](https://core.telegram.org/bots/api#getting-updates),
  [Bot API — getUpdates](https://core.telegram.org/bots/api#getupdates),
  [Bot FAQ — Getting Updates](https://core.telegram.org/bots/faq#getting-updates)).
- `setWebhook` requires an **HTTPS URL**; if an update delivery gets any
  response status outside **2XY**, Telegram repeats the request and gives up
  after a reasonable number of attempts ([Bot API — setWebhook](https://core.telegram.org/bots/api#setwebhook)).
- Supported ports are **443, 80, 88 and 8443**; webhook servers must support
  IPv4 and TLS 1.2+, have a certificate whose CN/SAN matches the domain,
  present intermediate certificates, and accept POSTs from Telegram's subnets
  `149.154.160.0/20` and `91.108.4.0/22`; redirects are not supported and
  wildcard certificates may not be supported
  ([Bot Webhooks guide](https://core.telegram.org/bots/webhooks),
  [Bot FAQ — I'm having problems with Webhooks](https://core.telegram.org/bots/faq#im-having-problems-with-webhooks)).
- `secret_token` is **1–256 characters** from `A-Z`, `a-z`, `0-9`, `_`, `-`
  and is sent in every request as the header
  **`X-Telegram-Bot-Api-Secret-Token`**; Telegram's FAQ also recommends a secret
  path in the webhook URL ([Bot API — setWebhook](https://core.telegram.org/bots/api#setwebhook),
  [Bot FAQ — How can I make sure that Webhook requests are coming from Telegram?](https://core.telegram.org/bots/faq#how-can-i-make-sure-that-webhook-requests-are-coming-from-telegram)).
- `max_connections` is **1–100** (default **40**); `allowed_updates` filters
  update types; `drop_pending_updates` clears the queue
  ([Bot API — setWebhook](https://core.telegram.org/bots/api#setwebhook)).
- When replying to a webhook, a bot may directly issue a Bot API method by
  returning `application/json`, `application/x-www-form-urlencoded` or
  `multipart/form-data` with a `method` field; Telegram warns it is **not
  possible to know whether that request succeeded or get its result**
  ([Bot API — Making requests when getting updates](https://core.telegram.org/bots/api#making-requests-when-getting-updates),
  [Bot FAQ — How can I make requests in response to updates?](https://core.telegram.org/bots/faq#how-can-i-make-requests-in-response-to-updates)).
- The Bot API changelog adds that a webhook can use the `Retry-After` response
  header to configure retry delay after an unsuccessful response, and that a
  webhook returning HTTP `410 Gone` for all requests for more than **23 hours
  successively** can be automatically removed
  ([Bot API changelog — July 26, 2018](https://core.telegram.org/bots/api-changelog#july-26-2018)).
- `getWebhookInfo` reports `pending_update_count`, `last_error_date`,
  `last_error_message`, `max_connections` and `allowed_updates` for monitoring
  ([Bot API — WebhookInfo](https://core.telegram.org/bots/api#webhookinfo)).
- Telegram's official webhook pages checked do **not** state an explicit HTTP
  response timeout; they state that non-2xx responses are retried. Keep handling
  fast and acknowledge with 2xx.

**Recommendation.** The current bot uses `getUpdates`; that is a supported,
valid choice (Telegram FAQ says keep it if it works). If the authoring flow
needs webhook push, put the endpoint behind the existing HTTPS single origin on
a supported port, configure `secret_token` (and optionally a secret path),
compare the header in constant time, return `200` **before** doing slow work,
enqueue the update, and process idempotently keyed by `update_id` (Telegram
documents retries and repeated updates). Monitor `getWebhookInfo` after deploy.

## 7. Mini App auth vs existing admin OIDC/session and admin-only API

### Project context

- ADR 0001 chooses **two clients over one API**: a Telegram Mini App for
  learners and a separate ordinary HTTPS web app for admins, both served from
  the same origin under different prefixes. It explicitly rejected a single
  role-gated Mini App because admin work needs a keyboard, wide table and
  multi-minute sessions, and requires every admin capability to be enforced on
  the API, never by hiding screens ([ADR 0001](../adr/0001-two-clients-one-api.md)).
- The README states the admin app uses **Telegram OIDC Authorization Code +
  PKCE**: the API builds the authorization URL, stores the verifier in a
  short-lived signed cookie, exchanges the code server-side, verifies the
  `id_token` against Telegram's JWKS (issuer, audience, expiry), and sets the
  same signed session cookie as the Mini App. Every `/api/admin/*` data route
  checks `ADMIN_IDS` or the stored admin flag on the request itself, returning
  403 to signed-in non-admins ([README — What works / Serve the admin app](../../README.md)).
- The Mini App side already validates `initData` server-side with HMAC-SHA256
  using the `WebAppData` key derived from the bot token, checks `auth_date`
  freshness (configured `INIT_DATA_MAX_AGE_SECONDS`, default 5 minutes), and
  exchanges it for the signed session cookie (`apps/api/src/auth/init-data.ts`,
  `apps/api/src/config.ts`; `SESSION_TTL_SECONDS` default 30 days, cookie
  `HttpOnly`, `SameSite=Lax`, `Secure` in production, path `/api`).

### Telegram's primary auth documentation

- **OIDC** (Telegram Login): documented as standard Authorization Code Flow
  with PKCE support; scopes include required `openid`; user info is returned in
  the `id_token`; validate signature via JWKS, check `iss` is
  `https://oauth.telegram.org`, `aud` matches the Bot ID, and `exp` is not past.
  Telegram signs with `RS256` by default (configurable to ES256/EdDSA/ES256K);
  endpoints are `https://oauth.telegram.org/auth`, `/token` and
  `/.well-known/jwks.json` ([Telegram Login — OpenID Connect](https://core.telegram.org/bots/telegram-login#openid-connect),
  [Telegram Login — Validating ID Tokens](https://core.telegram.org/bots/telegram-login#validating-id-tokens)).
- **Mini App `initData`**: `Telegram.WebApp.initData` is the raw query string;
  `initDataUnsafe` is explicitly untrusted and must not be used server-side
  without validation. Validation computes the **data-check-string** of all
  received fields except `hash`, sorted alphabetically, as `key=<value>` joined
  by `\n` (0x0A); derives a secret key by HMAC-SHA-256 of the bot token with
  the constant string `WebAppData` as key; compares
  `hex(HMAC_SHA-256(data_check_string, secret_key))` with `hash`. Check
  `auth_date` "to prevent the use of outdated data"; the docs do **not** mandate
  a specific TTL. Complex values such as `user` are JSON-serialized
  ([Bot Mini Apps — WebAppInitData](https://core.telegram.org/bots/webapps#webappinitdata),
  [Bot Mini Apps — Validating data received via the Mini App](https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app)).
- **Third-party validation**: if data is shared with a third party that lacks
  the bot token, they validate the `signature` parameter (Ed25519 over a
  data-check-string prefixed with `<bot_id>:WebAppData\n`, excluding `hash` and
  `signature`) using Telegram's published public key, and still check
  `auth_date` ([Bot Mini Apps — Validating data for Third-Party Use](https://core.telegram.org/bots/webapps#validating-data-for-third-party-use)).
- `WebAppInitData` includes `user`, `query_id` (needed for
  `answerWebAppQuery`), `start_param`, `chat_type`/`chat_instance` for direct
  links, `auth_date`, `hash` and `signature`; the object is empty when launched
  from a keyboard button or from inline mode
  ([Bot Mini Apps — WebAppInitData](https://core.telegram.org/bots/webapps#webappinitdata)).
- OIDC and `initData` both prove a Telegram identity, but via different trust
  paths: OIDC gives a short-lived signed JWT verified against Telegram's JWKS
  for browser login; `initData` is a bot-token HMAC-signed payload available
  only inside a Telegram Mini App and must be exchanged server-side for a
  session. In both cases the Telegram user id (`id` claim / `WebAppUser.id`)
  must be mapped to a Susanin Account, and the live OIDC `id` can arrive as a
  string (existing `apps/api/src/auth/oidc.ts` deliberately parses both and
  refuses to fall back to `sub`).

**Recommendation.** Keep the desktop admin app on the existing OIDC + signed
session cookie, per ADR 0001; do not move desktop authoring into Telegram or
replace OIDC with `initData`. If a Telegram authoring Mini App is added later:

1. Serve it from the registered HTTPS origin. On load, send raw
   `Telegram.WebApp.initData` (never `initDataUnsafe`) to a dedicated exchange
   endpoint over same-origin HTTPS.
2. Validate HMAC exactly as documented, check `auth_date` freshness using a
   short configured max age and a small future-skew allowance, require a valid
   `user`, and require the Account to exist/be onboarded; then issue the same
   signed `HttpOnly`/`Secure`/`SameSite=Lax` session cookie. Treat exchange as
   server-side verification, not as a long-lived bearer token.
3. Enforce admin on every `/api/admin/*` request from that session (`ADMIN_IDS`
   or the stored admin flag), with 401 unauthenticated and 403 non-admin. The
   UI may hide buttons, but the API check is the control. Never authorize from
   `start_param`, `callback_data`, query strings or client-side role flags.
4. Keep the bot token, OIDC client secret and session secret server-side; use
   constant-time comparisons for hashes/secrets; rate-limit login/exchange and
   reject malformed/replayed/stale payloads.
5. For the learner Mini App keep the existing `initData` → session flow; the
   admin Mini App, if built, should reuse that exchange and add the admin gate
   rather than create a second identity system.

## 8. Map rendering feasibility in Telegram WebView on mobile

### What Telegram documents

- Mini Apps are web pages launched inside Telegram clients; the WebApp object
  exposes `version` (Bot API version available in the user's Telegram app),
  `platform`, theme colors, viewport/safe-area fields and fullscreen controls
  ([Bot Mini Apps — Initializing Mini Apps](https://core.telegram.org/bots/webapps#initializing-mini-apps)).
- Telegram documents debugging Mini Apps inside the iOS WebView via Safari
  "Develop" and inside Android's WebView via `chrome://inspect` / "Enable WebView
  Debug", and shows Android User-Agent strings containing a Chrome WebView
  version (example `Chrome/113.0...`, `Telegram-Android/11.3.3`, performance
  class) ([Bot Mini Apps — Debug Mode for Mini Apps](https://core.telegram.org/bots/webapps#debug-mode-for-mini-apps),
  [Bot Mini Apps — Additional Data in User-Agent](https://core.telegram.org/bots/webapps#additional-data-in-user-agent)).
- Telegram's Mini App pages checked do **not** guarantee a minimum WebView
  engine version or WebGL support, nor do they document a WebView engine
  contract beyond the platform/version fields and debugging guides. Test on
  real iOS and Android devices; do not assume desktop browser behavior.

### Map libraries and tiles

- **Mapbox GL JS** is a client-side JavaScript vector-map library rendered with
  WebGL; its v3 requires **WebGL2** (WebGL 1 support discontinued). Mapbox
  provides `mapboxgl.supported()` and notes that if unsupported, the client
  should show a fallback; Mapbox's browser-support page says GL JS requires
  modern browsers with WebGL and points to a compatibility example. Mapbox maps
  require an access token and are a commercial service
  ([Mapbox GL JS guide](https://docs.mapbox.com/mapbox-gl-js/guides/),
  [Mapbox GL JS v3 migration](https://docs.mapbox.com/mapbox-gl-js/guides/migrate-to-v3/),
  [Mapbox browser support](https://docs.mapbox.com/help/dive-deeper/mapbox-browser-support/),
  [Mapbox check-for-support example](https://docs.mapbox.com/mapbox-gl-js/example/check-for-support/)).
- **MapLibre GL JS** is a TypeScript/WebGL library rendering interactive maps
  from vector tiles; **v6 requires WebGL2** and throws `GPUInitializationError`
  when WebGL2 is unavailable; v6 is ESM-only and needs worker/CSP configuration
  (`worker-src 'self'`, with `blob:` only for cross-origin CDN setups)
  ([MapLibre GL JS introduction](https://maplibre.org/maplibre-gl-js/docs/),
  [MapLibre v5→v6 migration — WebGL2 is now required](https://maplibre.org/maplibre-gl-js/docs/guides/v5-to-v6-migration-guide/#webgl2-is-now-required),
  [MapLibre CSP directives](https://maplibre.org/maplibre-gl-js/docs/#csp-directives)).
- **OpenStreetMap tiles**: the public raster tile server
  `https://tile.openstreetmap.org/{z}/{x}/{y}.png` is best-effort with **no SLA**;
  usage must show visible OSM attribution, send a valid HTTP User-Agent and,
  from web pages, a valid **HTTP Referer**, must not set a restrictive
  `Referrer-Policy` that strips the Referer, must honour caching headers (or
  cache ≥ **7 days**), and must not bulk-download/prefetch/offer offline use.
  OSM says modern browsers with default settings satisfy the technical
  requirements, but it may block usage without notice
  ([OSMF Tile Usage Policy](https://operations.osmfoundation.org/policies/tiles/)).
- OSM's `vector.openstreetmap.org` vector tile service has a separate policy
  with the same attribution/User-Agent/Referer/caching/no-bulk-download
  requirements and no SLA ([OSMF Vector Tile Usage Policy](https://operations.osmfoundation.org/policies/vector/)).

**Recommendation.** Interactive map rendering is feasible in modern Telegram
mobile WebViews, but should be treated as progressive enhancement:

1. Prefer **MapLibre GL JS** with self-hosted or contracted OSM-derived vector
   tiles for tour maps/route overlays rather than depending on
   `tile.openstreetmap.org` in production (the public tile service offers no
   SLA, prohibits offline/prefetch, and can block usage). If using OSM public
   tiles at all, keep attribution visible, keep Referer/User-Agent intact, do
   not prefetch tiles, and respect caching; avoid offline "save map" features on
   OSM servers.
2. Detect WebGL2 at runtime before constructing the map (`MapLibre` throws
   `GPUInitializationError` when missing; Mapbox offers `mapboxgl.supported()`)
   and provide a fallback: a static map image, an external `openLink` to a map
   URL, Leaflet with non-WebGL raster tiles, or MapLibre GL JS v5 (the prior
   major with WebGL1 support) where WebGL1 is available. `WebApp.openLink` may
   be called only in response to user interaction
   ([Bot Mini Apps — openLink](https://core.telegram.org/bots/webapps#initializing-mini-apps)).
3. Account for Telegram gestures and chrome: use safe-area/viewport fields,
   consider `disableVerticalSwipes()` (Bot API 7.7+) while panning a map, and
   test in full-screen and compact modes; follow Telegram's design guidance to
   respect safe areas ([Bot Mini Apps — disableVerticalSwipes](https://core.telegram.org/bots/webapps#initializing-mini-apps),
   [Bot Mini Apps — Design Guidelines](https://core.telegram.org/bots/webapps#design-guidelines)).
4. Keep CSP compatible with MapLibre's worker; lazy-load the map library only
   when the map screen is opened; and test on real iOS WKWebView and Android
   WebView inside Telegram because Telegram does not guarantee an engine version.

---

## 9. Recommended authoring flow shape

1. **Primary editing stays in the desktop admin app** with OIDC + signed session
   cookie and API-side admin checks (ADR 0001). The Telegram bot remains the
   private-chat entry point.
2. **Entry points**: `/start` (and optional short admin commands) show an inline
   `web_app` button to the authoring Mini App; a MenuButtonWebApp can provide
   persistent access. Keep URLs HTTPS; put screen/Tour context in the URL
   path/query and use a short opaque `startapp` token for external links.
3. **Auth**: Mini App sends raw `initData` to a server exchange endpoint; the
   API validates HMAC + `auth_date`, resolves the Account, requires admin, and
   issues the existing signed session cookie. Every admin API call re-checks
   admin server-side. `start_param` and callback data are never authorization.
4. **Photo intake**: one photo/document per message → `getFile` (≤ 20 MB) →
   immediate server-side download → persist bytes + original name/MIME in
   Susanin storage; keep `file_id` only as optional convenience; never hand bot
   token URLs to clients. Display limits: photo ≤ 10 MB, width+height ≤ 10,000,
   aspect ≤ 20; albums 2–10; captions ≤ 1,024 chars.
5. **Progress**: one status message edited at ≤ 1 edit/s with a per-chat queue
   and `429 retry_after` backoff; `sendChatAction` for short waits;
   `sendMessageDraft` only for streaming text; always finish with `sendMessage`.
6. **Callbacks/keyboards**: compact ≤ 64-byte `callback_data`; answer every
   callback promptly; edit markup/message instead of sending a new message;
   open a Mini App for complex forms.
7. **Webhook vs polling**: keep polling unless push is needed; if webhook,
   verify the secret-token header, ack `200` fast, enqueue and dedupe by
   `update_id`.
8. **Maps**: MapLibre GL JS + owned/contracted tiles, WebGL2 feature check,
   static fallback, real-device tests in Telegram on iOS/Android.

## Sources consulted

- Telegram Bot API — <https://core.telegram.org/bots/api> (Bot API 10.2, July 14, 2026; sections cited inline)
- Telegram Bot Features — <https://core.telegram.org/bots/features>
- Telegram Mini Apps — <https://core.telegram.org/bots/webapps>
- Telegram Bot FAQ — <https://core.telegram.org/bots/faq>
- Telegram Webhooks guide — <https://core.telegram.org/bots/webhooks>
- Telegram Login / OpenID Connect — <https://core.telegram.org/bots/telegram-login>
- Mapbox GL JS — <https://docs.mapbox.com/mapbox-gl-js/guides/>, browser support and v3 migration pages cited inline
- MapLibre GL JS — <https://maplibre.org/maplibre-gl-js/docs/> and v5→v6 migration guide
- OpenStreetMap Foundation tile policies — <https://operations.osmfoundation.org/policies/tiles/>, <https://operations.osmfoundation.org/policies/vector/>
- Susanin project context — `docs/adr/0001-two-clients-one-api.md`, `README.md`, `apps/api/src/auth/*`, `apps/api/src/config.ts`
