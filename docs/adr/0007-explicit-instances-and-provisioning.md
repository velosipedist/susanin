# Named dev/prod instances, explicit provisioning, and no browser demo

_Amended by [ADR 0009](0009-four-step-tour-installation.md): `db:reset` is
replaced by `db:init` plus the tour installation pipeline; no content is
imported at provisioning time. The instance rules, prod confirmation,
no-startup-seeding and no-demo decisions below stand._

_Amended by [ADR 0014](0014-tour-entity-and-group-removal.md): Group
provisioning and Groups are removed. `db:init` applies schema and migrations
only with no seed rows, readiness checks the schema only, and `db:init --wipe`
reports and destroys data without Groups. Content files carry required Tour
identity (`tour_alias` and `name`), `tour:persist` replaces and resets one named
Tour only, and legacy pre-Tour databases adopt `HARTCO-2026`. The instance,
prod-confirmation, no-startup-seeding and no-demo decisions stand; the Group
references below are superseded._

_Amended by [ADR 0015](0015-topic-milestones.md): Content files require a
non-empty `milestones` list under every Topic and all six explicit Field keys
per Milestone while tolerating superset keys at every object level, so legacy
`group:` is ignored rather than rejected. Fields and Field States are
Milestone-owned, Side is deprecated compatibility metadata retained in storage
and Content files without UI, `tour:persist` resets only the named Tour's
Milestone Field States, and admin Keep/Reset clears only affected Milestones'
verdicts. `tour:persist:validate --file` checks Content offline,
`tour:progress:reset --dev|--prod` clears all Field States for one instance,
and the `tour:parse:sides`/`tour:parse:topics` PDF parse pipeline is retired.
The Content-file, reset-scoping and parse references below are superseded; the
instance, prod-confirmation, no-startup-seeding and no-demo decisions stand._

Every entry point that opens a database — the full-stack runner, the standalone
API, `db:init` and `tour:persist` — requires exactly one instance flag,
`--dev` or `--prod`, with no default; a missing, doubled or invalid flag is an
error. Dev is the purgeable local file `apps/api/data/susanin-dev.db` and
ignores `DATABASE_FILE`; prod honours `DATABASE_FILE` (the VPS override,
ADR 0004) and otherwise uses `apps/api/data/susanin-prod.db`. The runner passes
the instance to the API child through `SUSANIN_INSTANCE`, which a systemd unit
can also supply; the bot and the frontends never open a database and take no
flag. The pre-instance local file is adopted as dev by a one-time rename, and
automated tests keep using fresh in-memory databases.

The API only opens and migrates — it seeds nothing. `db:init` is the sole
provisioning path: it creates the database and schema if missing, applies
migrations, and ensures the five Groups A–E (the structure); it installs no
tour content. `--wipe` drops and recreates the schema with all data. Dev never
prompts; prod's `--wipe` shows the exact destruction counts and requires typing
`prod`, and any other answer or EOF aborts with nothing touched. VPS first boot
is this command with `DATABASE_FILE` set — intentional provisioning rather than
auto-seeding; ADR 0004's manual deployment otherwise stands. A Groups-only
database is runnable: onboarding completes, scope is empty, no cards appear.

Tour content is installed from a single content file (the
[content-format specification](../content-format.md)) carrying sections,
group assignments, topics, sides, all six field answers and per-field
marked-not-applicable flags, through the installation pipeline in ADR-0009. The
file is the source of truth: `tour:persist` overwrites admin UI edits, applies
the file's group map, deletes sections absent from the file, and resets every
field state. Persist follows the group structure and never creates groups; when
they are absent it refuses and points at `db:init`. Two destructive paths stay
distinct: `db:init --wipe` destroys everything and re-provisions structure;
`tour:persist` destroys all tour content and progress while keeping accounts
and memberships. The admin edit-time Keep/Reset prompt (ADR 0003) remains the
third, per-topic reset.

The browser demo mode is deleted entirely — the dev-auth config fields, the
demo account seed, the dev session route, the dev sign-in buttons in both
clients, and the tunnel's dev-auth forcing and probe (replaced by a health
check). Why: a single auto-seeded database with a pre-graded demo account made
the full lifecycle unrehearsable — a maintainer could not reach a clean
"nobody has completed onboarding" state, and fake progress polluted every
walkthrough. A default instance was rejected because it lets a command silently
touch the wrong database; startup seeding was rejected because database state
must be explicit and reproducible from one command; keeping the demo fallback
was rejected because a fake account survives every reset.

Consequences: local access requires real Telegram — the bot plus an HTTPS
tunnel for the learner Mini App, real OIDC credentials for the admin app — and
there is no browser-only shortcut. The reset state is honest and stable, and
the E2E walkthrough is manual and authentic. Content is reproducible from the
content file at the cost of overwriting admin edits between persists and
resetting progress; the fact check workflow is unaffected.
