# Susanin

Susanin drills the facts of a fixed Hong Kong Island coach tour: learners train
the six Fields of every Topic in their Group's Sections through a Telegram Mini
App, while admins correct the shared content in a desktop app.

The repository holds the full V1 study loop (issues #3–#12), the dev runner
and SSH tunnel (issues #14–#17), and the explicit-state rework (PRD #20,
issues #21–#24): a real API over SQLite, Telegram Onboarding that remembers
accounts, a signed session cookie for the Mini App, the B-layout learner home
reading from the database, topic cards that write a complete card atomically,
Learn new / Repeat gaps runs, the no-pagination 25-Section list, and an admin
dashboard behind Telegram OIDC sign-in with a section and topic editor whose
save-time Keep/Reset choice protects graded progress — plus two named database
instances (`--dev` / `--prod`), one-command provisioning (`pnpm db:reset`),
single-file YAML content import, and no browser demo mode.
[ADR 0007](docs/adr/0007-explicit-instances-and-provisioning.md) records those
decisions. A new maintainer can provision and walk the whole product from this
README alone: start with [Provisioning with db:reset](#provisioning-with-dbreset)
and the [Manual E2E walkthrough](#manual-e2e-walkthrough).

## What works

- `/start` from an unknown account asks for the invite code; a wrong code is
  rejected; 20 failures per account per hour are refused.
- The configured code creates the account; an account that has onboarded skips
  the code on `/start`, even after a restart.
- A–E group buttons follow the code. A group must be chosen before the single
  **Open Susanin** button appears.
- The Mini App exchanges Telegram `initData` for a signed session cookie and
  reads the account, its group and the group's sections from `GET /api/home`.
- The home layout is the B layout from the prototype: the Telegram first name
  (one line; half size above 15 characters), overall percentage, **Learn new**,
  **Repeat gaps**, the in-scope stops with bars and percentages, and the
  pinned **All 25 sections** footer.
- Tapping a home stop opens a single-section run: one card per authored topic,
  the direction-aware side label, six facts with Remember, Forgot and a separate
  reveal control, Next and Back. A complete card is written atomically; a partial
  card asks before it is discarded.
- **Learn new** walks every topic of every group section in number order and
  continues into the next section without stopping. **Repeat gaps** walks the same
  cards but only the sections where an Unlearned field remains. Both keep one
  **Card N of N** header and one continuous run bar; Back crosses section
  boundaries, and exhausting a run returns home to a green, dismissible
  run-finished note under the overall progress bar. Repeat with no gaps stays home
  with a nothing-to-repeat message.
- **All 25 sections** opens the full list without pagination or a "My five" tab.
  Every row shows its number, name, progress bar and counts, marks whether it is
  in the learner's group, and starts the same single-section run when tapped. A
  section with no authored content says so and cannot be trained.
- Content is provisioned explicitly: `pnpm db:reset` wipes to the five Groups
  and imports the YAML content file, and `pnpm import:content` replaces content
  from the file. The API itself seeds nothing; admins correct content in the
  editor between imports.
- The admin shell at `/admin/` is public and exposes no data until sign-in. A
  Telegram OIDC login with PKCE verifies the `id_token` against Telegram's JWKS
  and sets the same signed session cookie as the Mini App.
- Every `/api/admin/*` data route checks `ADMIN_IDS` (or the stored admin flag)
  on the request itself, so a signed-in non-admin gets 403 even on a direct call.
- The dashboard lists all 25 sections in one table with topic count, authored /
  not-applicable / empty field counts, and a status that marks a section with no
  authored content.
- Selecting a section name opens the editor: the section name, each topic's name
  and side, and its six field texts are editable, and any field can be marked not
  applicable or unmarked. **Review save** shows the changed section name, topics
  and fields and writes only when confirmed. The API diffs the full draft; topic
  names, field texts and not-applicable flags are content changes, while reorder,
  side changes and a section rename are not. A content change to a topic that any
  account has graded is refused with 409 carrying the affected topic ids and
  learner count, and nothing is written; the editor then names those topics and
  asks **Keep progress** or **Reset progress**. Keep writes the change and leaves
  every verdict, while Reset writes it and returns every field of the affected
  topics to Untouched for every account. A save with no graded field never asks.
- Dragging a topic's handle writes the new route order immediately, so cards and
  runs follow at once, and never asks about progress. **Add topic** appends a
  topic with six empty fields and no side; it stays in the draft and produces no
  card until a field is authored. **Delete** asks for confirmation; a topic that
  any learner has graded first asks Keep or Reset, and the topic and its states
  are removed either way.
- The cohort map assigns each section to at most one group A–E, or leaves it
  unassigned. Each group shows its section count; a count other than five is
  highlighted but never blocks the change.
- The people list shows every account's Telegram id, display name, group and the
  number of sections touched (at least one field state in that section). An admin
  moves a learner between groups without touching progress, and grants or revokes
  admin rights in-app; `ADMIN_IDS` still grants admin.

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
- `ADMIN_IDS` — comma-separated Telegram ids that may open the admin dashboard.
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
migrations and listens on `API_PORT`; it seeds nothing. Provision the database
with `pnpm db:reset --dev|--prod` (see
[Provisioning with db:reset](#provisioning-with-dbreset)). The startup log names
the instance and the database file it opened.

## 5. Serve the Mini App

```sh
pnpm dev
```

Open the app from Telegram using the bot's **Open Susanin** button. The Mini App
must be opened inside Telegram because the home requires a signed-in account:
the only sign-in is the real Telegram `initData` exchange. There is no browser
demo sign-in; a plain browser stays signed out and points back to the bot. For
a phone, run the stack with `--with-ssh-tunnel` so the bot's button opens the
real Mini App through the VPS.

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
3. Pick A, B, C, D, or E.
4. Tap the single **Open Susanin** button.

An account that has already onboarded skips the code on `/start`. It can still
change group from the same message. Account membership and group survive bot
restarts because they live in SQLite.

## Manual E2E walkthrough

The whole lifecycle is walked by hand with real Telegram — the browser demo
mode is gone, so there is no fake-account shortcut
([ADR 0007](docs/adr/0007-explicit-instances-and-provisioning.md)):

1. **Provision.** `pnpm db:reset --dev` wipes the dev instance down to the five
   Groups and imports the YAML content file
   ([shape](docs/content-format.md)). With `_local/content.yaml` (or
   `--file <path>`) present, one command yields a walkthrough-ready database;
   without it the Groups-only database is still runnable — Onboarding
   completes, Scope is empty, no cards.
2. **Run the stack.** `pnpm full-stack --dev --with-ssh-tunnel`, with
   `WEBAPP_TUNNEL_URL`, `WEBAPP_TUNNEL_PORT` and `TUNNEL_SSH_HOST` set (see
   [Expose the learner app through the VPS](#expose-the-learner-app-through-the-vps)).
   Any HTTPS tunnel works (see [Configure](#1-configure)); the SSH path is the
   one the runner automates.
3. **Onboard through the real bot.** In Telegram: `/start`, the Invite Code
   from `.env`, then a Group A–E, then the single **Open Susanin** button. The
   Mini App opens inside Telegram with the Group's Scope.
4. **Train.** Walk **Learn new** or a single Section, grade Fields with
   Remember / Forgot, and watch the Field States change: the home percentages
   and Section bars move, and **Repeat gaps** picks up the Unlearned Fields.
5. **Check the admin side.** Sign in at <http://localhost:5174/admin/> with
   real Telegram OIDC credentials (see [Serve the admin app](#6-serve-the-admin-app))
   and verify the dashboard counts and the people list's touched-Section
   counts.

To rehearse first open again, re-run `pnpm db:reset --dev`: every Account,
Field State and Group membership is wiped, so the bot asks for the Invite Code
again. To refresh content for learners who stay onboarded, use
`pnpm import:content --dev --reset-progress` instead — Accounts and memberships
survive, verdicts do not.

## Data model

The schema is created once for the whole domain (`apps/api/src/db/schema.ts`),
with committed migrations in `apps/api/drizzle/`:

- accounts (Telegram id, display name, group, admin flag)
- groups A–E and group→section assignment with a unique section constraint
- sections, topics, and exactly six fields per topic (database triggers keep the
  six-field invariant)
- field states keyed by account/topic/field with `graded_at`; absence means
  Untouched, and a whole topic's verdicts are written in one transaction

Progress counts only authored fields that are not marked not applicable.
Learned, Unlearned and Untouched are counted; percentages are derived.

## Provisioning with db:reset

`db:reset` is the one-command provisioning path. It creates the database and
applies migrations if missing, wipes every Account (cascading Field States and
Group memberships), invite attempt, Section, Topic, Field and group→section
assignment, keeps and ensures the five Groups A–E, then runs the YAML content
import:

```sh
pnpm db:reset --dev
# prod shows the exact destruction counts and requires typing "prod":
pnpm db:reset --prod
```

- The instance flag is required, exactly as for the API and the importer; dev
  is the fixed local file, prod honours `DATABASE_FILE`.
- Dev never prompts, and reset proceeds whether or not the stack is running.
- A missing content file is a console warning with a successful exit code: the
  Groups-only database is still runnable — Onboarding completes, Scope is
  empty, no cards.
- On prod, the prompt shows Accounts (learners/admins), Group memberships,
  Field States (learned/unlearned), Sections and Topics. A wrong answer or EOF
  aborts with a nonzero exit and nothing changed.
- This is one of three distinct "resets" — see
  [The three resets, kept distinct](#the-three-resets-kept-distinct).

### First boot on the VPS

[ADR 0004](docs/adr/0004-caddy-systemd-single-origin.md)'s manual deployment
stands: both apps are built off the VPS and rsynced as static artifacts, Caddy
serves one origin, and the API runs under systemd with SQLite outside the
deployed checkout (`/var/lib/susanin/…`). Nothing seeds at startup — the API
only opens and migrates, and migrations do not create Groups — so first boot is
an intentional provisioning step. Once, on the VPS, in the deployed checkout
with `DATABASE_FILE` pointing at the production file:

```sh
DATABASE_FILE=/var/lib/susanin/susanin.db pnpm db:reset --prod
```

The prompt shows the exact destruction counts (all zero on a fresh file) and
requires typing `prod`; an aborted confirmation changes nothing and never even
creates the file. Bring the extracted YAML to the VPS and pass
`--file /path/to/content.yaml` to provision content in the same command;
without a content file the database is Groups-only and Onboarding still
completes. The systemd unit supplies `SUSANIN_INSTANCE=prod` and the same
`DATABASE_FILE`, so the running API opens exactly the provisioned file.
Deploys never touch the database; later content refreshes use
`pnpm import:content --prod` with the same `DATABASE_FILE` (and
`--reset-progress` once learners have graded anything).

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
| `bash scripts/deploy-isusanin.sh provision` | Copy `_local/content.yaml` up and re-run `db:reset --prod` (typed `prod` confirmation) |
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

## Extracting content from the Brief PDF

`pnpm extract:content` performs Extraction: it turns a Brief PDF into the content
YAML that `import:content` consumes, so an admin does not transcribe the Tour by
hand. It detects Sections from standalone `Section N – name` lines and Topics from
underlined headings, authors the six Fields per Topic with one sequential DeepSeek
call each (the Brief is authoritative; the web fills askable gaps only), and
validates the result against the import schema before writing.

```sh
pnpm extract:content path/to/brief.pdf
# or with an explicit output file:
pnpm extract:content path/to/brief.pdf --out _local/content.yaml
# assign Sides from the Syllabus table:
pnpm extract:content path/to/brief.pdf --syllabus path/to/syllabus.pdf
# reprocess Topics already in the output file:
pnpm extract:content path/to/brief.pdf --overwrite-existing-topics
```

Set `DEEPSEEK_API_KEY` in the root `.env` (see `.env.example`); `DEEPSEEK_API_BASE`
defaults to the provider's public endpoint. `--out` defaults to
`_local/content.yaml` at the repo root. Extraction never opens the database, so it
needs no instance flag. Per-Topic progress goes to stderr and the final report to
stdout.

Re-runs are safe: a Topic already present under the same Section number and name
is skipped verbatim — keeping its authored Fields, Unwritten Fields and stored
Side — and makes no model call. The output is always merged, never replaced:
existing Group assignments, Sections absent from this Brief, and existing Topics
the parser failed to detect (appended after the detected ones, with a warning) all
survive. New Sections are left unassigned. When the output file exists and stdin
is a real TTY, the run asks before any API spend — "N existing topics will be
skipped, M will be processed. Overwrite existing topics? [y/N]" — and yes is
equivalent to `--overwrite-existing-topics`. Piped (non-TTY) runs never prompt and
default to skipping, so automation never overwrites silently.

A long run survives transient blips and surfaces broken Topics instead of burning
budget silently. HTTP error codes, connection failures and timeouts are retried per
Topic with 2s/4s/8s backoff, honoring `Retry-After`; the counter resets for each new
Topic and the fourth error on one Topic crashes the run. Malformed or whitespace-only
model JSON, and any Field answer over the 500-character hard limit, get exactly one
re-attempt; a second failure crashes immediately. On any crash the YAML of all
completed Topics is written (merged with existing content), a stderr summary lists
what is missing, and the exit code is non-zero — so a re-run picks up where the crash
left off.

Detection handles the Brief's layout: table-of-contents leaders never become
Sections, wrapped Section names join, front and back matter are ignored,
multi-line underlined headings join into one Topic name, and PDF artifacts such
as split superscripts are cleaned so the Brief text reads clean English. The
copyrighted Brief/Syllabus PDFs stay gitignored; the user-cleared test samples and
the forged unhappy-path fixtures are committed under `apps/api/test/fixtures/pdf/`.

Sides come only from the Syllabus, their one legitimate source. `--syllabus` parses
the table PDF — the row number is the Section number, the vertical rulings give the
column boundaries, and each numbered commentary item is assigned left,
supplementary or right by its x-position (sub-bullets and continuation lines are
excluded) — into a local `syllabus-cache.json` beside the output YAML. Passing the
flag always rebuilds the cache so corrections propagate; a run without the flag
reuses an existing cache; no cache and no flag leaves every Side unset. Each new
Topic's Side is its normalized-exact match in the cache (case, punctuation,
diacritics and simple plurals ignored). A name the Syllabus does not match stays
null — distinct from supplementary — and is listed in a stderr warning so the admin
can fix the mismatch by hand; a null Side is omitted from the YAML, never invented.
Skipped Topics keep their stored Side regardless of the cache.

## Importing content from YAML

The content importer provisions the Tour from a single YAML file: sections with
their group assignment, topics in route order with their side, and all six field
answers per topic, with per-field Marked not applicable distinct from unwritten
text. The shape is specified in [docs/content-format.md](docs/content-format.md),
with a committed example fixture at
[`apps/api/test/fixtures/content.yaml`](apps/api/test/fixtures/content.yaml)
(invented content, not verified Tour facts).

The copyrighted PDFs stay out of the repository: extract them locally into the
gitignored `_local/` directory, then run:

```sh
pnpm import:content --dev
# or with an explicit file, against the prod instance:
pnpm import:content --prod --file /path/to/content.yaml
```

The instance flag is required and selects the database exactly as for the API:
dev is the fixed local file, prod honours `DATABASE_FILE`. There is no separate
database-path flag. `--file` defaults to `_local/content.yaml` at the repo root.

- The file is the source of truth: import transactionally replaces sections,
  topics, sides, field texts and not-applicable flags, and the file's group
  assignment per section wins over the stored cohort map. Re-import overwrites
  admin UI edits.
- Import never creates Groups; they are structure, owned by provisioning. When
  they are absent it refuses and points at `db:reset`.
- A missing content file is a console warning with a successful exit code;
  nothing is touched.
- The importer refuses to run while any Field State exists. `--reset-progress`
  wipes every learner verdict first while keeping Accounts and Group
  memberships. On prod it shows the exact progress counts and requires typing
  `prod`; a wrong answer or EOF aborts with nothing changed.

## The three resets, kept distinct

Three different operations are called "reset"; they are not interchangeable
([ADR 0007](docs/adr/0007-explicit-instances-and-provisioning.md)):

| Operation | What it wipes | What it keeps |
| --- | --- | --- |
| `pnpm db:reset --dev\|--prod` | All data: Accounts, Field States, Group memberships, invite attempts, Sections, Topics, Fields and group→section assignments | The structure — the five Groups A–E — then imports content from the YAML file |
| `pnpm import:content --dev\|--prod --reset-progress` | Every Field State | Accounts and Group memberships; content is replaced from the file |
| The admin edit-time Keep/Reset prompt ([ADR 0003](docs/adr/0003-save-time-reset-choice.md)) | Only the affected Topics' verdicts, and only when Reset is chosen | Everything else; the confirmed edit is written either way |

## Tests

```sh
pnpm test
```

The API tests boot the Hono app in-process against a fresh in-memory SQLite
database per test, provisioned through ensure-Groups plus importing the committed
YAML fixture — the same import path `db:reset` uses. They cover onboarding over
HTTP (including a Groups-only database with empty Scope), the invite-code failure
limit, persistent membership, `initData` validation, session rejection, the
group-required rule, the home payload, the section list, single-section
cards, atomic whole-topic writes, multi-section run construction for Learn new and
Repeat gaps, the admin OIDC round trip, dashboard counts, non-admin rejection,
the cohort map with its unique section assignment, the people list and
touched-section counts, group moves with progress untouched, in-app promotion and
demotion on the next request, the editor's load and diff rules (content changes
versus reorder, side and rename), not-applicable fields disappearing from cards
and progress, invalid drafts, the 409 refusal with its affected topics and learner
count without writing anything, the Keep/Reset round trip with Reset clearing
states across several learners and Keep preserving them, the no-prompt path for a
reorder, side change or rename, appended empty topics producing no card, dragged
order reaching cards at once, deletion with and without states and its Keep/Reset
gate, and the YAML content importer at the process boundary against the committed
example fixture (section and topic order, sides, all six field answers, file-wins
re-import, the missing-file warning, progress blocking with `--reset-progress`,
and the prod typed confirmation's accept/reject/abort flows).
The `db:reset` CLI is tested at the same process boundary in a temporary working
directory: fresh-checkout provisioning, the wipe down to Groups-only, the
missing-file warning, the runnable Groups-only state walked through the real
Onboarding HTTP routes, and the prod typed confirmation's accept/reject/abort
flows including an aborted first boot that never creates the file.
The `extract:content` CLI is tested at the same process boundary against the
user-cleared Section and Syllabus samples and forged Brief/Syllabus PDF fixtures,
with a local fake DeepSeek server (injected through `DEEPSEEK_API_BASE`, no live
API): the stdout report, per-Topic stderr progress, the one-call-per-Topic wire
contract, citation stripping, unwritten versus not-applicable Fields, the `--out`
default, the usage and failure exits, and every detection edge case — TOC decoys,
wrapped Section names, front and back matter, multi-line underlined headings, the
3–90 character bounds, duplicate Section numbers, zero-topic warnings and cleaned
PDF artifacts. The Syllabus slice is proven end-to-end with both cleared samples
together (deliberately unmatched names yield null Sides and the unmatched-names
warning) and on forged fixtures: left/supplementary/right assignment by x-position,
normalized-exact matching, sub-bullet exclusion, the cache lifecycle (rebuild on
`--syllabus`, reuse without it, unset with neither), a cache null omitted from the
YAML, and skipped Topics keeping their stored Side.
The OIDC unit tests verify a signed `id_token` against a local test JWKS and
reject a wrong issuer, wrong audience, expiry and a bad signature. They assert
observable behaviour, not private helpers or SQL shapes.

## Deliberately not in this build

- Verified Tour content: the committed example fixture is invented, and real
  facts arrive later via extraction into the YAML file. The importer has not
  been run against real extracted content in this build.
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
| `pnpm db:reset --dev\|--prod` | Wipe to the five Groups A–E, then import content (provisioning) |
| `pnpm extract:content <brief.pdf>` | Extraction: author content YAML from a Brief PDF with DeepSeek |
| `pnpm import:content --dev\|--prod` | Replace content from a single YAML file |
| `pnpm typecheck` | Type-check every workspace package |
| `pnpm test` | Run every package's tests and the dev-runner tests |
