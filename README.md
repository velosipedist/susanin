# Susanin

Susanin drills the facts of Tours: learners choose a Showable Tour, study one
Milestone at a time and train the six Fields of each Milestone in its learnable
Sections through a Telegram Mini App, while admins correct the shared content in
a desktop app.

The repository holds the full V1 study loop (issues #3–#12), the dev runner
and SSH tunnel (issues #14–#17), and the explicit-state rework (PRD #20,
issues #21–#24): a real API over SQLite, invite-only Telegram Onboarding that
remembers accounts, a signed session cookie for the Mini App, the B-layout
learner Tour home reading from the database, Milestone cards that write a
complete Milestone atomically, Learn new / Repeat gaps runs across a Tour, the
no-pagination Section list, and an entity-first admin app behind Telegram OIDC
sign-in whose Section, Topic and Milestone editors protect graded progress with
a save-time Keep/Reset choice — plus two named database instances (`--dev` /
`--prod`), the explicit Tour installation pipeline, and no browser demo mode.
Multiple Tours (PRD #81) add the Tour entity with case-sensitive Tour Alias
identity, the learner Tours directory and Tour-scoped study routes, Tours in the
admin directory with nested Section/Topic editing, per-Tour import isolation,
legacy `HARTCO-2026` adoption, and complete removal of the obsolete cohort
model. Topic Milestones (PRD #93) divide every Topic into ordered Milestones
with Milestone-owned Fields and Field States, add the single-Section Topic
selection modal and Milestone pill study flow, Milestone-scoped admin Keep/Reset
and the Admin-touched Tour guard, deprecate Side while retaining it in storage
and Content files, make Content validation superset-tolerant and one-pass, add
`tour:persist:validate` and `tour:progress:reset`, and remove the PDF parse
commands. Quizzes (PRD #47) add a root study hub, a global written-test list
independent of Tours, persisted Blind Runs whose latest completed result
determines the Quiz's Rating, and Feedback practice over exactly the failed
Questions. The admin app also edits installed Quiz names, answers and
Distractors behind an Admin-touched guard, and shows read-only Quiz monitoring.
[ADR 0007](docs/adr/0007-explicit-instances-and-provisioning.md),
[ADR 0009](docs/adr/0009-four-step-tour-installation.md),
[ADR 0010](docs/adr/0010-quiz-rating-blind-runs.md),
[ADR 0012](docs/adr/0012-quiz-dont-know-resolution.md),
[ADR 0013](docs/adr/0013-entity-first-admin-and-quiz-edit-guard.md),
[ADR 0014](docs/adr/0014-tour-entity-and-group-removal.md) and
[ADR 0015](docs/adr/0015-topic-milestones.md) record the instance,
installation, Quiz, admin-app, multi-Tour and Milestone decisions.
A new maintainer can install and walk the whole product from this README alone:
start with [Installing the Tour](#installing-the-tour) and the
[Manual E2E walkthrough](#manual-e2e-walkthrough).

## What works

- `/start` from an unknown account asks for the invite code; a wrong code is
  rejected; 20 failures per account per hour are refused.
- The configured code creates the Account in ready state; an Account that has
  onboarded skips the code on `/start`, even after a restart.
- Onboarding is invite-only: a joined Account immediately sees the single
  **Open Susanin** button, with no second choice step or later membership
  control in the bot.
- The Mini App exchanges Telegram `initData` for a signed session cookie and
  reads the Showable Tours directory from `GET /api/tours`; every onboarded
  Account studies all learnable Sections of every Showable Tour.
- The root route is a hub with two entries: **Tours** and **Quizzes**. The Tours
  entry appears only while at least one Showable Tour exists; hidden Tours stay
  stored but are not listed or openable. Tours opens the directory at `/tours`
  (still shown with exactly one Tour) and selecting a Tour opens its study home
  at `/tours/[alias]`. Hidden or unknown aliases redirect to `/tours`, and
  `/tours` redirects to `/` when no Showable Tour exists. Quizzes
  opens `/quizzes`, which lists every installed Quiz with its name and its
  Rating once a Blind Run is completed. `GET /api/quizzes` serves that list and
  keeps the Rating null until a completed Blind Run exists; Quizzes remain
  global and are unaffected by Tour selection or imports. Quizzes are prepared
  from their YAML file with `pnpm quiz:parse:distractors --file <yaml>` and
  installed with `pnpm quiz:persist --dev|--prod --file <yaml>`; re-persisting
  keeps progress for Questions whose correct-answer structure did not change.
  An Admin-touched Quiz (edited in the admin app) is guarded: persist writes
  nothing until the operator interactively types its exact `quiz_code` on dev
  or prod, and prod still also requires typing `prod`; a confirmed persist
  clears the flag in the same transaction. The file shape and every rerun rule
  are specified in [docs/quiz-format.md](docs/quiz-format.md) and the learner
  Tour API and routes in [docs/learner-api.md](docs/learner-api.md).
- **Quiz Run** starts or resumes a Blind Run over every Question in number order
  with no right/wrong feedback. Each Question needs one Option per Slot, or one
  whole-answer Option when it has no Slots, or **Don't know**, which resolves it
  as a deliberate failure without choosing an Option. Every entrance shuffles
  each Question's whole-answer Options and each Slot's Options independently,
  and that displayed order stays fixed for the entrance. Every reply and Don't
  know marker is stored immediately, unresolved Questions are revisited, and
  only finishing every Question gives the Quiz a new Rating. Starting a Blind
  retry leaves the previous Rating and Feedback pass untouched until the retry's
  first reply; that reply clears the old Rating, and completing the retry sets
  the new Rating and clears the old Feedback pass.
- **Learn** starts or resumes a Feedback pass over exactly the Questions failed
  in the latest completed Blind Run, reshuffles its Options on every entrance,
  reveals right/wrong per Slot or for the whole answer, locks each submitted
  reply, and never changes the Rating. The list, run and results behaviour is
  specified in [docs/quiz-format.md](docs/quiz-format.md#learner-behaviour).
- The Tour home layout is the B layout from the prototype: the Telegram first
  name (one line; half size above 15 characters), the Tour name and alias,
  overall percentage, **Learn new**, **Repeat gaps**, the Tour's filled stops
  with bars and percentages, and the pinned **All N sections** footer, where N is
  the filled-Section count (hidden at zero). The `/tours/[alias]?section=N` deep
  link clears the query back to `/tours/[alias]` and opens the Topic selection
  modal for that Section.
- Tapping a home stop or a Section row opens the Topic selection modal before
  the single-section run starts: it lists runnable Topics in route order,
  preselects Topics with any Untouched or Unlearned applicable Milestone Field,
  offers an `All` checkbox with an indeterminate partial state, disables OK when
  nothing is selected, and returns to the Tour home on Cancel. Confirming starts
  the run with only the chosen Topics in route order: one card per Topic and one
  Milestone at a time, with Remember, Forgot and a separate reveal control,
  Milestone pills for multi-Milestone Topics, Next and Back. Tour-wide Learn new
  and Repeat gaps skip the modal.
- **Learn new** walks every runnable Topic of every filled Section of the
  selected Tour in number order and continues into the next section without
  stopping. **Repeat gaps** walks the same cards but only the Sections of that
  Tour where an Unlearned Field on an authored, applicable Milestone Field
  remains. Both keep one **Card N of N** header and one
  continuous run bar; Back crosses section boundaries, and exhausting a run
  returns to the Tour home with a green, dismissible run-finished note under the
  overall progress bar. Repeat with no gaps stays on the Tour home with a
  nothing-to-repeat message.
- **All N sections** opens the full list of the Tour's filled Sections at
  `/tours/[alias]/sections` without pagination. Every row shows its number, name,
  progress bar and counts and opens the same Topic selection modal when tapped.
  Sections with no authored content are not shown to learners.
- Content is installed explicitly through the installation pipeline: `db:init`
  applies schema and migrations only (no seed rows or Tours), the Content YAML
  is authored and validated against [docs/content-format.md](docs/content-format.md)
  (optionally offline with `tour:persist:validate --file <yaml>`), and
  `tour:persist` replaces one named Tour's content and resets only that Tour's
  Field States. Content files require `tour_alias` and `name` headers, a
  non-empty `milestones` list under every Topic, and all six explicit Field keys
  under every Milestone; superset keys are tolerated and every invalid path is
  reported in one pass. The PDF parse commands (`tour:parse:sides` and
  `tour:parse:topics`) are removed. The API itself seeds nothing; admins correct
  content in the editor between persist runs. `tour:progress:reset --dev|--prod`
  clears every Field State for every Tour and Account without rebuilding
  content.
- The admin shell at `/admin/` is public and exposes no data until sign-in. A
  Telegram OIDC login with PKCE verifies the `id_token` against Telegram's JWKS
  and sets the same signed session cookie as the Mini App.
- Every `/api/admin/*` data route checks `ADMIN_IDS` (or the stored admin flag)
  on the request itself, so a signed-in non-admin gets 403 even on a direct call.
- The home screen at `/admin/` is an entity-first directory of three minimal
  tables with no counts or edit forms: **Tours** (display name, Tour Alias and
  Admin-touched indicator, including hidden Tours), **Quizzes** (display name,
  Quiz Code, Admin-touched indicator), and **Learners** (display name). Every
  screen or modal transition is its own URL, so browser Back, refresh and deep
  links work; the concrete screens, API, stats and validation rules are in
  [docs/admin-ui.md](docs/admin-ui.md).
- Selecting a Tour opens `/admin/tours/[alias]` with its Sections. Selecting a
  Section opens `/admin/tours/[alias]/sections/[number]`: its number is
  read-only, its name saves without a progress prompt, and its Topics are listed
  in route order without Side. Dragging a Topic's handle writes the new order
  immediately, so cards and runs follow at once, and never asks about progress.
  Selecting a Topic opens `/admin/tours/[alias]/topics/[id]`: its name is
  editable and its ordered Milestones are shown with each Field's
  authored/not-applicable/unwritten state and a link to the deep-linkable nested
  editor `/admin/tours/[alias]/topics/[id]/milestones/[milestoneId]`. The
  Milestone editor edits the Milestone name and the six Field texts and Marked
  not applicable states. **Review save** shows the changed content and writes
  only when confirmed. The API diffs the full draft; changed Milestone Field
  content on a Milestone that any account has graded is refused with 409
  carrying the affected Milestone ids and learner count, and nothing is written;
  the editor then names those Milestones and asks **Keep progress** or **Reset
  progress**. Keep writes the change and leaves every verdict, while Reset
  writes it and returns only the affected Milestones' fields to Untouched for
  every account. Milestone, Topic and Section renames and Topic reorder never
  ask about progress. A save with no graded affected Milestone never asks. Every
  successful admin Tour content save or Topic reorder, even a no-op save, marks
  the Tour Admin-touched; Side is no longer shown or edited while stored Side
  values are preserved, and hidden Tours remain listed and editable.
- Tour content lifecycle belongs to installation: there is no Add Topic or
  Delete Topic control or API endpoint, no Milestone create, delete or reorder
  control or endpoint, there are always exactly six Fields per Milestone, and
  there is no Tour create, rename, alias-edit or delete UI or API. A confirmed
  `tour:persist` clears the named Tour's Admin-touched flag; on dev and prod an
  Admin-touched Tour requires typing its exact Tour Alias (plus `prod` on prod)
  before anything is overwritten.
- Selecting a Quiz opens `/admin/quizzes/[code]` for display-name editing, the
  read-only Question list, and derived stats for every learner
  (latest completed Blind Result, Rating, open Blind Run progress, latest
  Feedback Run). Each Question opens
  `/admin/quizzes/[code]/questions/[number]`, where only correct answers and
  Distractor texts are editable; Question text, markers, Slot structure,
  Question number and Quiz Code are read-only. Every Quiz admin save sets its
  Admin-touched flag, even a no-op save, and learner activity never sets it. An
  answer change resets only that Question's Blind and Feedback replies and
  Don't know markers, rebuilds its Options, seeds continuation runs like
  `quiz:persist`, and reports how many replies reset; a Distractor edit
  updates Option rows in place and keeps Option ids and replies; a Quiz name
  change resets no replies. There is no Quiz or Question create, delete or
  renumber and no Slot add, remove or reorder.
- Quiz monitoring is read-only. Selecting a learner on Quiz detail opens
  `/admin/quizzes/[code]/learners/[telegramId]` with three blocks: latest
  completed Blind Result, current open Blind Run, and latest Feedback Run, each
  broken down per Question and per Slot. A Don't know Question has no chosen
  Option and counts as failed; no attempt history exists or is shown. Selecting
  a learner on the home Learners table opens the learner summary modal route
  `/admin/learners/[telegramId]`, listing every Quiz's status, Rating and
  Feedback status with links to that learner's Quiz stats detail.
- The people list at `/admin/people` shows every Account's Telegram id, display
  name and the number of Sections touched (counting a Section in each Tour it
  belongs to, with at least one Field State in that Section). An admin grants or
  revokes admin rights in-app; `ADMIN_IDS` still grants admin.

## Architecture

```
apps/learn      SvelteKit learner Mini App (static, base /learn)
apps/admin      SvelteKit desktop admin app (static, base /admin)
apps/api        Hono API over SQLite (Drizzle migrations), session and bot routes
apps/bot        Telegram bot: onboarding and the Open Susanin button
packages/shared Domain types shared by every package
```

In production Caddy serves `/learn`, `/admin` and `/api` from one origin
(ADR 0004). Until that lands, a temporary Piku instance serves the same
origin at `isusanin.konev.hk` (ADR 0008; see
[Temporary deploy](#temporary-deploy-isusaninkonevhk-piku)). In development
the learn dev server (port `LEARN_PORT`, default 5173) and the admin dev
server (port 5174) each proxy `/api` to `http://localhost:3000`.

## Prerequisites

- Node.js 22.17 or newer and pnpm 11.
- A Telegram bot token from [@BotFather](https://t.me/BotFather).
- Optional for a phone: an HTTPS URL that reaches the Vite dev server. Any
  tunnel or reverse proxy works; [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/)
  is only one example.
- Optional: a local Bot API server and Telegram `api_id` / `api_hash` from
  [my.telegram.org](https://my.telegram.org). Susanin does not need it; see
  [Optional: local Bot API server](#3-optional-local-bot-api-server).

## 1. Configure

```sh
pnpm install
cp .env.example .env
```

Fill in `.env`:

- `TELEGRAM_BOT_TOKEN` — the BotFather token.
- `INVITE_CODE` — the shared secret.
- `SESSION_SECRET` — a long random string that signs the session cookie.
- `BOT_API_SECRET` — a shared secret between the bot and the API.
- `TELEGRAM_API_BASE` — `https://api.telegram.org` for Telegram's cloud Bot API
  (the default). Set `http://localhost:8081` only if you run the optional local
  Bot API server.
- `WEBAPP_URL` — the Mini App URL. Telegram accepts a Web App button only for a
  public HTTPS URL; with `http://localhost` the bot sends a plain browser button
  instead. Use an HTTPS tunnel URL to get the in-Telegram Mini App.
- `ADMIN_IDS` — comma-separated Telegram ids that may open the admin app.
- `TELEGRAM_OIDC_CLIENT_ID` / `TELEGRAM_OIDC_CLIENT_SECRET` — from
  BotFather → your bot → **Login Widget**; leave both blank to disable admin
  login.
- `ADMIN_OIDC_REDIRECT_URI` — must exactly match one of the Allowed URLs
  registered in BotFather.
- `ADMIN_APP_URL` — where the API sends the browser after login.
- `LEARN_PORT` — the learner Vite dev server port (default `5173`). The dev
  server fails if that port is busy instead of moving to another one, because
  the optional SSH tunnel forwards the same value.
- `DATABASE_FILE` — the SQLite file for the **prod** instance only, relative to
  `apps/api`; the VPS sets an absolute path outside the deployed checkout
  (ADR 0004). Ignored for dev. Without it, prod uses
  `apps/api/data/susanin-prod.db`.
- `WEBAPP_TUNNEL_URL` — the public HTTPS URL for the learner app, for example
  `https://localhost.konev.hk/learn/`. Used only with `--with-ssh-tunnel`.
- `WEBAPP_TUNNEL_PORT` — the loopback port on the VPS that nginx proxies to.
  Used only with `--with-ssh-tunnel`.
- `TUNNEL_SSH_HOST` — the SSH alias or `user@host` of that VPS. Used only with
  `--with-ssh-tunnel`.

For a phone inside Telegram, Telegram requires HTTPS, so expose the dev server
through a tunnel and use the tunnel URL:

```sh
cloudflared tunnel --url "http://localhost:${LEARN_PORT:-5173}"
# then, for example:
# WEBAPP_URL=https://random-words.trycloudflare.com/learn/
```

`cloudflared` is just one hosted option. The repository also has an SSH tunnel
path for a VPS with nginx: set `WEBAPP_TUNNEL_URL`, `WEBAPP_TUNNEL_PORT` and
`TUNNEL_SSH_HOST`, then run `pnpm full-stack --dev --with-ssh-tunnel` (see
[Run the whole stack](#2-run-the-whole-stack)). Self-hosted `frp` or `rathole`
do the same job. The learner app proxies `/api` through Vite, so only the
learner port has to be reachable from the phone. For a desktop browser, skip the
tunnel: `http://localhost:5173/learn/` is enough. The bot still cannot put that
URL in a Web App button, because Telegram rejects HTTP and `localhost` even on
Telegram Desktop; it sends a plain **Open Susanin** browser button instead. Set
`WEBAPP_URL` to a tunnel URL when you need the real in-Telegram Mini App.

## 2. Run the whole stack

```sh
pnpm full-stack --dev
```

Every command that opens a database requires exactly one instance flag,
`--dev` or `--prod`, so you always know which database you are touching:

- **dev** is the purgeable local instance at the fixed path
  `apps/api/data/susanin-dev.db`. `DATABASE_FILE` is ignored for dev. An
  existing pre-instance `apps/api/data/susanin.db` is adopted as the dev
  instance by a one-time rename on first use.
- **prod** is the deployable instance. It uses `DATABASE_FILE` when set (the
  VPS override, ADR 0004), otherwise `apps/api/data/susanin-prod.db`. Running
  `pnpm full-stack --prod` locally exercises the prod-named instance as a
  sandbox.

A missing, doubled or invalid flag exits nonzero with a usage message. The bot
and the frontends never open a database and take no flag; the runner passes the
instance to the API through its environment (`SUSANIN_INSTANCE`), which a
systemd unit can also supply directly.

The command starts the API (port 3000), the learner app (`LEARN_PORT`, default
5173), the admin app (5174) and the bot together, with prefixed logs. Ctrl-C
stops all four. If one component exits, the runner stops the other three and
the command exits nonzero. It does not start the optional local Bot API server.
The sections below start each component on its own when you want separate
terminals.

### Expose the learner app through the VPS

Set `WEBAPP_TUNNEL_URL`, `WEBAPP_TUNNEL_PORT` and `TUNNEL_SSH_HOST` in `.env`,
then run:

```sh
pnpm full-stack --dev --with-ssh-tunnel
```

The runner starts SSH only after the learner port is listening. It forwards the
VPS's `127.0.0.1:WEBAPP_TUNNEL_PORT` to this machine's
`127.0.0.1:LEARN_PORT`, so the VPS's HTTPS nginx site can serve the learner app
without exposing the admin app or the API port. For that run it overrides
`WEBAPP_URL` with `WEBAPP_TUNNEL_URL`.

After starting SSH, the runner checks that the public URL returns 2xx/3xx and
that `GET /api/health` through the tunnel answers with the API's health ok,
retrying while nginx and the API come up. A failure names the likely VPS/nginx
cause. If SSH exits, the whole stack stops and the command exits nonzero; if the
stack exits, SSH stops too; Ctrl-C cleans up both. There is no separate tunnel
command and no continuous watchdog: the public checks run only at startup.

## 3. Optional: local Bot API server

You do not need this to run Susanin. The bot's calls — `getUpdates`,
`sendMessage`, `editMessageText` and `answerCallbackQuery` — all work against
Telegram's cloud Bot API, so leave `TELEGRAM_API_BASE=https://api.telegram.org`
in `.env` and skip this step.

A local [`telegram-bot-api`](https://github.com/tdlib/telegram-bot-api) server is
the official Telegram server implementation, not a stub. Run it only when you
want something the cloud Bot API does not give you: files up to 2 GB instead of
20 MB, your own request limits and logs, or an HTTP endpoint you control. It
still talks to Telegram, so it needs `api_id` and `api_hash`, and the same bot
token can only have one `getUpdates` consumer.

In a separate terminal:

```sh
telegram-bot-api \
  --api-id="$TELEGRAM_API_ID" \
  --api-hash="$TELEGRAM_API_HASH" \
  --local \
  --http-port=8081
```

Then set `TELEGRAM_API_BASE=http://localhost:8081` in `.env` and restart the bot.
The token path is added automatically. Stop any other process that polls the same
bot token, because Telegram allows one `getUpdates` consumer at a time.

If the bot logs `Telegram poll failed: fetch failed` and `http://localhost:8081`
is not responding, the local server is not running. Either start it, or switch
`TELEGRAM_API_BASE` back to `https://api.telegram.org` and restart the bot.

## 4. Start the API

```sh
pnpm api --dev
```

Like the full-stack runner, the standalone API requires `--dev` or `--prod`
(or `SUSANIN_INSTANCE=dev|prod` in the environment, for a service manager).
It only opens the instance's database file, applies the committed Drizzle
migrations and listens on `API_PORT`; it seeds nothing. Initialize the database
with `pnpm db:init --dev|--prod` and install the Tour with the pipeline (see
[Installing the Tour](#installing-the-tour)). The startup log names the instance
and the database file it opened.

## 5. Serve the Mini App

```sh
pnpm dev
```

Open the app from Telegram using the bot's **Open Susanin** button. The Mini App
must be opened inside Telegram because the study screens require a signed-in
account: the only sign-in is the real Telegram `initData` exchange. There is no
browser demo sign-in; a plain browser stays signed out and points back to the
bot. For a phone, run the stack with `--with-ssh-tunnel` so the bot's button
opens the real Mini App through the VPS.

## 6. Serve the admin app

```sh
pnpm admin
```

Open <http://localhost:5174/admin/>. The shell loads for anyone but shows no data
until a sign-in method sets the session cookie. A signed-in account without admin
rights sees a refusal; the data routes return 403 to it directly as well.

The login uses PKCE. The API builds the authorization URL, stores the verifier
in a short-lived signed cookie, exchanges the code server-side, verifies the
`id_token` against Telegram's JWKS (issuer, audience, expiry) and only then sets
the shared session cookie. Register the redirect URI in BotFather before trying
it against Telegram.

Local admin sign-in needs real Telegram OIDC credentials: set
`TELEGRAM_OIDC_CLIENT_ID` and `TELEGRAM_OIDC_CLIENT_SECRET` in `.env`, register
the redirect URI in BotFather, and put your Telegram id in `ADMIN_IDS`. There
is no demo fallback.

## 7. Start the bot

In another terminal:

```sh
pnpm bot
```

Then, in Telegram:

1. Send `/start` to the bot.
2. Send the invite code from `.env`.
3. Tap the single **Open Susanin** button.

Onboarding is invite-only: there is no second bot choice step and no later
membership-change control. An Account that has already onboarded skips the code
on `/start`. Account membership survives bot restarts because it lives in
SQLite.

## Manual E2E walkthrough

The whole lifecycle is walked by hand with real Telegram — the browser demo
mode is gone, so there is no fake-account shortcut
([ADR 0007](docs/adr/0007-explicit-instances-and-provisioning.md)):

1. **Install.** Run the installation pipeline against the dev instance
   ([details](#installing-the-tour)): `pnpm db:init --dev`, author and validate
   the Content YAML against [docs/content-format.md](docs/content-format.md),
   then `pnpm tour:persist --dev --file <content.yaml>`
   ([shape](docs/content-format.md)). With a Content file the result is
   walkthrough-ready; an empty schema database is still runnable — Onboarding
   completes, the Tours directory is empty, and only Quizzes is offered.
   Optionally install one Quiz:
   `pnpm quiz:parse:distractors --file <quiz.yaml>`, then
   `pnpm quiz:persist --dev --file <quiz.yaml>`
   ([shape](docs/quiz-format.md)).
2. **Run the stack.** `pnpm full-stack --dev --with-ssh-tunnel`, with
   `WEBAPP_TUNNEL_URL`, `WEBAPP_TUNNEL_PORT` and `TUNNEL_SSH_HOST` set (see
   [Expose the learner app through the VPS](#expose-the-learner-app-through-the-vps)).
   Any HTTPS tunnel works (see [Configure](#1-configure)); the SSH path is the
   one the runner automates.
3. **Onboard through the real bot.** In Telegram: `/start`, the Invite Code
   from `.env`, then the single **Open Susanin** button. The Mini App opens
   inside Telegram; the hub shows **Tours** when at least one Showable Tour
   exists, alongside **Quizzes**.
4. **Train.** Open **Tours** from the hub, choose a Showable Tour, and walk
   **Learn new**, **Repeat gaps**, or a single Section (after choosing Topics in
   the selection modal). Each Topic card shows the current Milestone's name under
   the Topic title; switch between a Topic's
   visible Milestones with the pills above Back/Next. Grade Fields with
   Remember / Forgot, and watch the Field States change: the Tour percentages
   and Section bars move, and **Repeat gaps** picks up the Unlearned Fields of
   that Tour. Leaving a Topic saves complete Milestones and asks once about
   partial ones. Tour deep links use `/tours/[alias]?section=N`, and hidden or
   unknown Tour URLs redirect to `/tours`.
5. **Rehearse the written test.** Open **Quizzes** from the hub and tap
   **Quiz Run** to start a Blind Run. Answer every Question, use **Don't know**
   to resolve one as a deliberate failure, edit a reply with Back, and finish
   the last Question to see the counts and the Quiz's Rating. A Don't know
   Question counts as failed and appears in the Feedback practice; there is no
   separate result category. If any Question failed, tap **Learn Failures** to
   practise exactly those Questions; feedback shows right/wrong per Slot or for
   the whole answer and locks once submitted. Completing another Blind Run
   replaces the Rating and clears the old Feedback practice.
6. **Check the admin side.** Sign in at <http://localhost:5174/admin/> with
   real Telegram OIDC credentials (see [Serve the admin app](#6-serve-the-admin-app)).
   The home directory should list Tours (including hidden Tours), Quizzes and
   Learners with no counts or edit forms. Open a Tour, then a Section to edit its
   name and drag its Topics; open a Topic to review its ordered Milestones and
   open a Milestone to edit its name and six Fields with the Keep/Reset prompt
   when graded Milestone content changes (Topics and Milestones cannot be added
   or deleted, Milestones cannot be reordered, and Side is not shown). Any Tour
   content save or Topic reorder should show the Tour as Admin-touched on the
   home screen, and `tour:persist` should then require typing its exact Tour
   Alias. Open a Quiz to edit its display name and inspect learner stats, open a
   Question to edit answers or Distractors, and verify the People screen and its
   touched-Section counts. Any Quiz save should show it as Admin-touched on the
   home and Quiz screens, and `quiz:persist` should then require typing its exact
   `quiz_code`.

To rehearse first-time onboarding again, run `pnpm db:init --wipe --dev`: every
Account, Field State, Tour, content row and Quiz is wiped, so the bot asks for
the Invite Code again. To refresh content for learners who stay onboarded,
re-run `pnpm tour:persist --dev --file <content.yaml>` — Accounts and invite
attempts survive, only that Tour's verdicts are reset, and other Tours, Quizzes
and quiz progress stay untouched.

## Data model

The schema is created once for the whole domain (`apps/api/src/db/schema.ts`),
with committed migrations in `apps/api/drizzle/`:

- accounts (Telegram id, display name, admin flag)
- tours (numeric internal id, unique case-sensitive Tour Alias, display name,
  admin-touched flag); hidden Tours stay stored, including Tours with no Topics,
  any milestone-less Topic, or no authored applicable Milestone Field
- sections belonging to one Tour with `(tour_id, number)` uniqueness; topics
  belong to one Tour and Section, and each Topic owns ordered Milestones, each
  with exactly six fields (database triggers keep the six-field invariant)
- field states keyed by account/milestone/field with `graded_at`; absence means
  Untouched, and a whole milestone's verdicts are written in one transaction
- quizzes (unique `quiz_code`, display name, `admin_touched` flag), quiz
  questions, Slots, and four Options per Slot or per Slot-less Question, with
  exactly one correct Option
- Blind Runs with one reply choice per Slot or whole answer, Don't know markers,
  and Feedback Runs with the failed Questions they snapshot and their write-once
  replies

Progress counts only authored fields that are not marked not applicable.
Learned, Unlearned and Untouched are counted; percentages are derived. A Quiz's
Rating is derived from the latest completed Blind Run and is never stored.

## Installing the Tour

`db:init` and `tour:persist` are the only installation commands, and every file
argument is required — no command reads or writes a `_local` default. Both target
exactly one instance; `tour:persist:validate` is a file-only check that takes no
instance flag, and `tour:progress:reset` targets exactly one instance to clear
learner progress without rebuilding content. The PDF parse commands
(`tour:parse:sides` and `tour:parse:topics`) are removed: the Content YAML is
authored and validated against [docs/content-format.md](docs/content-format.md)
before persistence. Each Content file carries the required top-level
`tour_alias` and `name` header and installs one named Tour. The file shape and
every rerun rule are specified in
[docs/content-format.md](docs/content-format.md).

### 1. Provision schema: `db:init`

```sh
pnpm db:init --dev
pnpm db:init --prod
```

This creates the database if missing and applies every committed migration. It
seeds nothing: no Tours, Sections, Topics, Milestones, Fields, Accounts, or
other rows live in code or a seed. A fresh database has zero Tours and is
runnable — Onboarding completes, the Tours directory is empty, and the hub
offers only Quizzes until a Tour is persisted. Rerunning is additive and
idempotent, and leaves existing Tours untouched — no duplicate `HARTCO-2026`
and no display-name reset. A legacy pre-Tour database that already has Sections
is adopted by migration into one Tour with alias and display name `HARTCO-2026`,
preserving its Topics, Fields, Field States, and Accounts; the Milestone
migration moves each existing Topic's six Fields into one `Overview` Milestone
(from the shared `LEGACY_MILESTONE_NAME` constant), preserving Field text,
not-applicable flags, Side values, Field States, and `graded_at` timestamps
while defaulting `admin_touched` to false. An empty pre-Tour database stays at
zero Tours. The API only opens and migrates; `db:init` is the sole provisioning
path.

`db:init --wipe` is the explicit destructive rebuild: it drops every user table
including the migration journal, re-runs the migrations and leaves an empty
schema — zero Tours, Accounts, or other rows. Dev never prompts; on prod it
shows exact destruction counts (Accounts, Field States, invite attempts, Tours,
Sections, Topics, Milestones, Fields) and requires typing `prod`. A wrong
answer or EOF aborts nonzero with nothing touched and never creates the file.

### 2. Author and validate the Content YAML

Write or update the Content YAML against
[docs/content-format.md](docs/content-format.md). The committed example
[`apps/api/test/fixtures/content.yaml`](apps/api/test/fixtures/content.yaml)
shows the shape. The file requires a non-empty `milestones` list under every
Topic, each Milestone's name and `fields`, and all six explicit Field keys per
Milestone. `tour:persist` validates the whole file before writing and refuses a
missing Tour header, an invalid Tour Alias or display name, a missing Milestone
or Milestone name, a missing required Field key, or an invalid value; superset
keys are tolerated and ignored at every object level, and every invalid path is
reported in one pass. It writes nothing when validation fails. A missing or
invalid file prints the validation error and points back at
[docs/content-format.md](docs/content-format.md) and `tour:persist`.

Check a Content file offline before importing it; the command uses the same
validation unit, needs no database or network, accepts only `--file` and
`--help`, and rejects instance flags:

```sh
pnpm tour:persist:validate --file path/to/content.yaml
```

On success it prints the Tour Alias and display name plus Section, Topic,
Milestone and Field counts (authored, not applicable, unwritten) and exits zero.
A missing or invalid file exits nonzero and lists every invalid path in one
pass. The copyrighted research documents stay gitignored; nothing else is
required on the server.

### 3. Persist the Content file: `tour:persist`

```sh
pnpm tour:persist --dev --file path/to/content.yaml
pnpm tour:persist --prod --file path/to/content.yaml
```

Persist is deterministic: no model, no network. It reads the Content file's
required `tour_alias` and `name`, upserts the Tour by exact, case-sensitive alias,
and replaces only that Tour's content in one transaction. Changing only `name`
renames the Tour in place; changing the alias creates a new Tour and leaves the
old Tour with its content and progress untouched. For the named Tour it resets
all of its Field States, deletes its Sections absent from the file with their
Topics, Milestones and verdicts, upserts the file's Sections, and replaces their
Topics, Milestones, Fields and Sides. Other Tours and their progress, Accounts,
invite attempts, Quizzes, and quiz progress are kept. The file is the whole
truth for that Tour: a partial file produces a partial Tour, and persist
overwrites admin content edits for that Tour made since the previous persist,
after the Admin-touched guard below. It is always-resetting with no partial
keep/overwrite merging and no Tour delete command; validation refuses a missing
header or missing required Milestone/Field structure and directs the operator to
Content YAML validation and `tour:persist`.

Dev never prompts for a Tour that is not Admin-touched. On prod, persist names
the Tour alias and display name, shows the exact progress and content counts for
that Tour only that it will destroy or replace, and requires typing `prod` in an
interactive terminal; any other answer, EOF or non-interactive input aborts
nonzero with nothing written. When the Tour is Admin-touched (its `admin_touched`
flag was set by an admin content save or reorder), persist writes nothing until
the operator types the exact Tour Alias in an interactive terminal on dev and
prod; prod also still requires typing `prod`, in either order. A wrong value,
EOF or non-interactive input aborts nonzero with the database and flag
unchanged. A confirmed persist clears the flag and resets only that Tour's Field
States in the same transaction as the content replacement. On success,
`db:init` and `tour:persist` print the installation checklist with the next
command; a missing prerequisite is marked with the command to run first.

### 4. Reset learner progress: `tour:progress:reset`

```sh
pnpm tour:progress:reset --dev
pnpm tour:progress:reset --prod
```

The command takes exactly one instance flag and no Tour argument or file;
missing, doubled or unknown arguments error. It deletes every Field State for
every Tour and Account in the chosen instance and keeps all Tours and content,
Accounts, invite attempts, Quizzes, quiz progress and Admin-touched flags. Dev
never prompts. Prod prints exact destruction counts (Field States split
learned/unlearned, affected Accounts and affected Tours) and requires typing
`prod` in an interactive terminal; a wrong answer, EOF or non-interactive input
aborts nonzero with nothing changed.

### The destructive paths stay distinct

| Operation | What it destroys | What it keeps |
| --- | --- | --- |
| `pnpm db:init --wipe --dev\|--prod` | Every row and user table, then recreates the schema from migrations | Nothing but the migrated schema — zero Tours, Accounts, or other rows |
| `pnpm tour:persist --dev\|--prod --file <yaml>` | Only the named Tour's content, its Field States and progress | Other Tours and their progress, Accounts, invite attempts, Quizzes, and quiz progress; the named Tour is rebuilt from the file |
| `pnpm tour:progress:reset --dev\|--prod` | Every Tour Field State for every Account | Tours and all content, Accounts, invite attempts, Quizzes, quiz progress and Admin-touched flags |
| `pnpm quiz:persist --dev\|--prod --file <yaml>` | Only the named Quiz's reset or removed Questions, their Slots, Options and replies, and Feedback Runs whose snapshot empties | Unchanged Questions and their Option ids, Blind Runs, Feedback Runs with surviving snapshots, other Quizzes, Tours and their progress, Accounts and invite attempts |
| The admin edit-time Keep/Reset prompt ([ADR 0003](docs/adr/0003-save-time-reset-choice.md)) | Only the affected changed Milestones' verdicts, and only when Reset is chosen | Everything else; the confirmed edit is written either way |

## Installing a Quiz

One YAML file is the source of truth for one Quiz. It carries a stable,
URL-safe `quiz_code`, a display `name`, and numbered Questions in one of three
forms: `answer` (single-Slot shorthand), `slots` (one or more marked Slots), or
`choice` (no Slots, four whole-answer Options). Each Slot or `choice` needs
exactly three Distractors before it is playable; generation is a separate,
file-only step (`quiz:parse:distractors`, specified in
[docs/quiz-format.md](docs/quiz-format.md)).

```sh
# 1. Author only the missing Distractors in place (file only; no database).
pnpm quiz:parse:distractors --file path/to/quiz.yaml

# 2. Install the Quiz into one database.
pnpm db:init --dev
pnpm quiz:persist --dev --file path/to/quiz.yaml
pnpm quiz:persist --prod --file path/to/quiz.yaml
```

Parse is the only model step: it validates the whole file first, requires
`DEEPSEEK_API_KEY` in the root `.env`, and asks DeepSeek only for the missing
Distractors of each Slot, shorthand `answer` or `choice`, exactly the missing
count. Existing Distractors are never rewritten and complete Questions are
skipped, so reruns spend no model calls. Every reply is checked for duplicate or
answer-equal values, and the prompt forbids accidental correctness and absurd
options; the file is written through a temporary file and atomic rename after
each completed Question, so a crash loses at most the in-flight Question. It
never opens a database or takes an instance flag.

Persist is deterministic: no model, no network. In one transaction it upserts
the Quiz by `quiz_code`, replaces its display name, and matches Questions by
their stable `number`. A Question whose Slot shape and correct answers are
unchanged keeps its Option ids and every Blind and Feedback reply, including a
Don't know marker; its Question text and Distractor texts are updated in place.
A changed correct answer, Slot count or position, slotted or Slot-less shape, or
malformed stored Option set resets that Question alone, deleting its Slots,
Options, replies and marker. Added Questions have no replies; removed Questions
are deleted with theirs. Blind Runs and Feedback Runs survive, with a Feedback
Run losing reset or removed Questions from its snapshot and being deleted when
that snapshot empties. A completed Blind Run stays completed, and its Rating is
derived over the currently installed Questions, so reset or added Questions
count as unanswered. When that completed result no longer covers every current
Question and the learner has no open Blind Run, persist creates a continuation
open Blind Run seeded with the surviving replies and markers; an existing open
run, including an empty Start-over run, is left alone. The completed result
stays until the continuation's first reply.
Other Quizzes, Accounts, invite attempts, and Tours with their content, Field
States and progress are kept. Fresh installs and reset Questions get a new
deterministic stored Option order; unchanged Questions keep that order and their
Option ids. Stored order is an internal storage detail, not learner-visible: on
every Blind Run and Feedback Run entrance the app shuffles each Question's
whole-answer Options and each Slot's Options independently, keeps that order
fixed for the entrance, and assigns A–D labels by displayed order, while
grading still uses Option identity. A changed `quiz_code` creates a different
Quiz and leaves the old one untouched.

Dev never prompts for an unflagged Quiz. On prod, persist shows exact counts of
Questions kept (and edited), reset, added and removed, plus replies kept and
reset, learners losing a reply, continuation open runs created, completed results
left with missing answers, and Feedback Runs pruned or removed, and requires
typing `prod`; any other answer or EOF aborts nonzero with nothing written. If
the Quiz is Admin-touched (edited in the admin app), persist writes nothing
until the operator interactively types its exact `quiz_code`, on dev and prod;
prod still also requires typing `prod`. A wrong value, EOF, or non-interactive
stdin aborts nonzero with the database and flag unchanged; a confirmed persist
applies the whole file under the rules above and clears `admin_touched` in the
same transaction. A missing or uninitialized database refuses and points at
`db:init`.

### First boot on the VPS

[ADR 0004](docs/adr/0004-caddy-systemd-single-origin.md)'s manual deployment
stands: both apps are built off the VPS and rsynced as static artifacts, Caddy
serves one origin, and the API runs under systemd with SQLite outside the
deployed checkout (`/var/lib/susanin/…`). Nothing seeds at startup — the API
only opens and migrates, migrations seed no rows, and a fresh database has zero
Tours (only a legacy pre-Tour database with Sections is adopted as
`HARTCO-2026`) — so first boot is an intentional provisioning step. Once, on the
VPS, in the deployed checkout with `DATABASE_FILE` pointing at the production
file:

```sh
DATABASE_FILE=/var/lib/susanin/susanin.db pnpm db:init --prod
DATABASE_FILE=/var/lib/susanin/susanin.db pnpm tour:persist --prod --file /path/to/content.yaml
```

Author and validate the Content YAML locally against
[content-format.md](docs/content-format.md) and upload only the Content file.
Every Content file carries its required `tour_alias` and `name` header; a legacy
headerless file must first be corrected to the current Content YAML shape. The
persist prompt names the Tour, shows that Tour's exact counts, and requires
typing `prod`; an aborted confirmation changes
nothing. Without a Content file the database stays an empty schema with zero
Tours, and Onboarding still completes. The systemd unit supplies
`SUSANIN_INSTANCE=prod` and the same `DATABASE_FILE`, so the running API opens
exactly the provisioned file. Deploys never touch the database; later content
refreshes upload a new Content file and re-run `tour:persist` for that Tour
(accounts survive, only that Tour's progress resets, other Tours and Quizzes are
untouched). A full rebuild including accounts is `db:init --wipe --prod`
followed by new persists for each installed Tour.

## Temporary deploy: isusanin.konev.hk (Piku)

A temporary public instance runs on the VPS as the Piku app `isusanin`
([ADR 0008](docs/adr/0008-temporary-piku-isusanin.md)) until the production
deploy of ADR 0004 (`susanin.konev.hk`, Caddy + systemd) lands. It serves the
same single origin — `/learn/`, `/admin/` and `/api/` on
`https://isusanin.konev.hk` — with the API and bot as Piku workers and SQLite
in Piku's `DATA_ROOT` (`/home/piku/.piku/data/isusanin/susanin.db`), outside
the deployed checkout. Deploys are `git push`; Piku's release phase
(`scripts/piku-release.sh`) installs dependencies and builds both SPAs on
the VPS.

One-time prerequisites:

1. In BotFather → your bot → **Login Widget**, add
   `https://isusanin.konev.hk/api/admin/auth/callback` to the Allowed URLs
   (keep the localhost one for dev).
2. Fill the local `.env`: setup reads `TELEGRAM_BOT_TOKEN`, `INVITE_CODE`,
   `ADMIN_IDS` and the OIDC credentials from it, and generates fresh
   `SESSION_SECRET`/`BOT_API_SECRET`. Optional overrides live in a gitignored
   `.env.isusanin` (appended last, wins).
3. Commit the deploy files (`Procfile`, `ENV`, `piku-includes/`, `scripts/`);
   the commands refuse to push them uncommitted.
4. `~/.ssh/config` must define the aliases `prod` (piku user) and `prod-root`
   (root) for the VPS; the script hard-codes no addresses or keys.

| Command | Purpose |
| --- | --- |
| `pnpm deploy:tmp:setup` | One-time: install secrets on the VPS, first push, nginx site + certbot, provision, health checks |
| `pnpm deploy:tmp` | Repeat deploy: push HEAD, Piku rebuilds and restarts, reload nginx, health checks |
| `bash scripts/deploy-isusanin.sh provision` | Copy `_local/content.yaml` up, run `db:init --prod`, then `tour:persist --prod` (typed `prod` confirmation) |
| `bash scripts/deploy-isusanin.sh logs [web\|bot]` | Tail the VPS logs |
| `bash scripts/deploy-isusanin.sh status` | Piku process counts and the public health check |
| `bash scripts/deploy-isusanin.sh bot-off` / `bot-on` | Scale the VPS bot to 0 / 1 |
| `bash scripts/deploy-isusanin.sh teardown` | Destroy the app and its nginx site; certificate and data are kept |

**Same bot token.** The temporary instance polls the same Telegram bot token
as local development, and Telegram allows one `getUpdates` consumer per
token. While the VPS bot runs, do not run `pnpm bot` or `pnpm full-stack`
locally — run `bot-off` first, and `bot-on` when the local run is over. While
the VPS bot polls, its **Open Susanin** button points every user of that
token at `https://isusanin.konev.hk/learn/`.

TLS: first issuance is certbot webroot through Piku's ACME location; the
VPS's existing `piku-sync-certs` renewal hook then keeps the certificate in
sync automatically. `/etc/nginx/sites-enabled` is a symlink to Piku's nginx
conf directory, so each deploy's generated vhost is enabled automatically
and the script only reloads nginx. Secrets are never committed: they live in
`~piku/.piku/envs/isusanin/ENV` (piku-owned, mode 600), installed by setup.

## Tests

```sh
pnpm test
```

The API tests boot the Hono app in-process against a fresh in-memory SQLite
database per test, provisioned by persisting the committed YAML fixture (which
carries the required `tour_alias` and `name` header) — the same write path
`tour:persist` uses. They cover invite-only onboarding over HTTP (including an
empty schema with zero Showable Tours), the invite-code failure limit,
persistent membership, `initData` validation, session rejection, no obsolete
membership-required state, Showable Tour filtering (no Topics, milestone-less
Topics, empty Sections allowed, authored applicable Milestone Fields) and
directory ordering with alias tiebreak, hidden/unknown/wrong-case Tour 404s,
Tour-scoped home, filled Section list, runs, cards with ordered visible
Milestones and per-Topic progress counts, whole-Milestone progress isolation
across Tours and Accounts, the retired Topic progress route, hidden Tour
storage/progress preservation/restoration, multi-Section run construction for
Learn new and Repeat gaps, Topic selection modal state helpers, Milestone
classification and leave planning helpers, the admin OIDC round trip,
entity-first admin home lists (Tours including hidden ones with Admin-touched
state, Quizzes with the Admin-touched state, Learners), the admin Tour
directory and nested Section, Topic and Milestone routes, hidden Tour editing,
non-admin rejection on every admin route, the People list and all-account
touched-Section counts, in-app promotion and demotion on the next request,
Section detail, Topic detail and Milestone editor loads, ordered Milestone
drafts, the editor's diff rules (content changes versus reorder and renames),
not-applicable fields disappearing from cards and progress, invalid drafts, the
409 refusal with its affected Milestones and learner count without writing
anything, Milestone-scoped Keep/Reset with Reset clearing only affected
Milestones across several learners and Keep preserving them, Side preservation
without UI exposure, the no-prompt path for a reorder or rename, dragged order
reaching cards at once, the Admin-touched Tour flag on every content save and
reorder, the removed Topic/Milestone create/delete and Tour
create/update/delete routes, retired old admin/learner content routes and
cohort routes, the absence of obsolete schema and payload fields, Quiz name
saves including no-op saves, learner activity never setting the flag, Question
editor reads and answer/Distractor saves with validation, read-only field
rejection, Option id and reply preservation, answer-change resets and
continuation seeding, the learner roster and per-learner Quiz stats blocks
including Don't know and unanswered after content changes, learner summary
data, and admin auth 401/403 on the new routes. Schema tests cover Tour Alias
case-sensitive uniqueness, per-Tour Section uniqueness and cascades, removal of
the obsolete cohort schema with Accounts and content preserved, fresh databases
with zero Tours, pre-Tour HARTCO-2026 adoption preserving content, progress and
Accounts, and the legacy Milestone migration backfilling one `Overview`
Milestone per Topic from `LEGACY_MILESTONE_NAME` while preserving Fields, Field
States, `graded_at`, Side values and defaulting `admin_touched` to false. The
learner and admin SvelteKit apps are checked by `svelte-check`
(`pnpm typecheck`) and production builds (`pnpm build:learn`,
`pnpm build:admin`).

The command entry points are tested as real subprocesses in temporary working
directories:

- `db:init`: first dev and prod init with an empty schema and zero Tours,
  additive reruns over an installed database leaving renamed Tours untouched,
  `--wipe` to an empty schema with no obsolete tables, the runnable empty-schema
  state walked through the real Onboarding routes (empty Tours directory, no Tour
  to open), and the prod typed confirmation's accept/reject/abort flows
  including an aborted first boot that never creates the file.
- `tour:persist:validate`: success summary with Tour identity and Section,
  Topic, Milestone and Field counts, file-only `--file`/`--help` argument
  contract rejecting unknown arguments and instance flags, no database or
  network access, and every invalid path collected in one pass on failure.
- `tour:persist`: newly created, renamed-in-place and alias-changed Tours,
  full, partial and empty replacement scoped to the named Tour, deletion of
  that Tour's absent Sections, per-Tour progress reset with other Tours,
  Accounts, invite attempts, Quizzes and quiz progress kept, strict rejection
  of missing headers, missing Milestones and missing explicit Field keys,
  invalid Content files, superset-key tolerance at every object level, Milestone
  counts in reports and summaries, dev without a prompt, the prod typed
  confirmation naming the Tour and showing only that Tour's counts with
  accept/reject/abort flows, and the Admin-touched Tour Alias guard on dev and
  prod including non-TTY, EOF, wrong-alias aborts, unrelated-data preservation
  and clearing the flag on confirmation.
- `tour:progress:reset`: exactly-one-instance argument contract rejecting
  missing, doubled, unknown and Tour arguments, dev reset without a prompt,
  prod exact destruction counts and typed `prod` confirmation's
  accept/reject/EOF/non-interactive flows, and preservation of Tours, content,
  Accounts, invite attempts, Quizzes, quiz progress and Admin-touched flags.
- `quiz:parse:distractors`: help and file-only flag validation, invalid YAML
  naming the path, missing-only generation with exactly the missing count,
  existing Distractors preserved, complete Questions skipped without model
  calls, a missing or malformed `DEEPSEEK_API_KEY`, crash-safe flushing after
  each Question, an unusable reply never writing its Question, `choice`
  generation, and the `multi_item` list hint, all against the fake DeepSeek
  server.
- `quiz:persist`: required flags and file, valid and invalid YAML, added, kept,
  edited, reset and removed Questions, Slot and choice shapes, stable stored
  Option order and ids, reply survival through text and Distractor edits,
  answer-change resets, Feedback Run pruning and removal, completed Blind Runs
  kept with a recomputed Rating, continuation runs seeded with surviving
  replies, other Quizzes and Tour content untouched, missing Distractors
  pointing at `quiz:parse:distractors`, missing or uninitialized databases, dev
  without a prompt, the full prod summary and typed confirmation's
  accept/reject/abort flows, and the Admin-touched `quiz_code` guard on dev and
  prod including non-TTY, EOF, wrong-code aborts and clearing the flag on
  confirmation.

The learner API client tests stub fetch for the Tour-scoped paths, Milestone
progress writes and hidden/unknown not-found states; shared pure tests cover
Topic-picker preselection and `All` states, Milestone classification, leave
planning and pill switching; the bot tests cover invite-only onboarding without
a retired second stage and the Open Susanin keyboard. A shared pipeline test
asserts the installation checklist and prerequisite errors, and a retirement
test asserts the retired `tour:parse:sides`, `tour:parse:topics` and old
provisioning scripts, CLI entry points, dependencies and fixtures are gone while
the remaining scripts including `tour:persist:validate`,
`tour:progress:reset` and `quiz:parse:distractors` are exposed. The OIDC unit
tests verify a signed `id_token` against a local test JWKS and reject a wrong
issuer, wrong audience, expiry and a bad signature. All tests assert observable
behaviour, not private helpers or SQL shapes.

## Deliberately not in this build

- Verified Tour content: the committed example fixture is invented, and real
  facts arrive through Content YAML authored and validated against
  [docs/content-format.md](docs/content-format.md). The operator verifies real
  deployment execution, command run-throughs and file uploads manually.
- An automated E2E suite: the walkthrough above is manual.
- Deploy automation: production deployment is manual per ADR 0004 (build off
  the VPS, rsync, Caddy + systemd). The temporary Piku instance at
  `isusanin.konev.hk` has scripted deploy commands
  ([ADR 0008](docs/adr/0008-temporary-piku-isusanin.md),
  [Temporary deploy](#temporary-deploy-isusaninkonevhk-piku)); it is not the
  production path.

## Scripts

| Command | Purpose |
| --- | --- |
| `pnpm full-stack --dev\|--prod` | Run the API, learner app, admin app and bot together against the chosen instance |
| `pnpm full-stack --dev --with-ssh-tunnel` | Same stack, exposing only the learner app through the VPS over SSH |
| `pnpm api --dev\|--prod` | Run the Hono API (opens and migrates the instance database; seeds nothing) |
| `pnpm dev` | Vite dev server for the learner app |
| `pnpm admin` | Vite dev server for the admin app |
| `pnpm build` | Static build of both apps (bases `/learn` and `/admin`) |
| `pnpm build:learn` | Build only the learner app |
| `pnpm build:admin` | Build only the admin app |
| `pnpm preview` | Preview the static build |
| `pnpm deploy:tmp:setup` | One-time setup of the temporary Piku instance (ADR 0008) |
| `pnpm deploy:tmp` | Deploy HEAD to the temporary Piku instance at isusanin.konev.hk |
| `pnpm bot` | Run the Telegram bot (loads the root `.env`) |
| `pnpm db:init --dev\|--prod [--wipe]` | Apply schema and migrations only (no seed rows); `--wipe` rebuilds an empty schema from scratch |
| `pnpm tour:persist:validate --file <yaml>` | Validate one Content YAML file offline with no database, instance flag or network; print the Tour and content summary on success or every invalid path on failure |
| `pnpm tour:persist --dev\|--prod --file <yaml>` | Validate the Content YAML and deterministically replace the named Tour's content and reset only its Field States, guarding Admin-touched Tours behind a typed Tour Alias confirmation |
| `pnpm tour:progress:reset --dev\|--prod` | Delete every Field State for every Tour and Account in one instance while keeping content, Accounts, Quizzes and Admin-touched flags; prod shows counts and requires typing `prod` in a terminal |
| `pnpm quiz:parse:distractors --file <yaml>` | Validate one Quiz YAML file and author only its missing Distractors with DeepSeek (file only; no database) |
| `pnpm quiz:persist --dev\|--prod --file <yaml>` | Deterministically install or update one Quiz from its YAML file, keeping progress for unchanged correct answers and guarding Admin-touched Quizzes behind a typed `quiz_code` confirmation |
| `pnpm typecheck` | Type-check every workspace package |
| `pnpm test` | Run every package's tests and the dev-runner tests |
