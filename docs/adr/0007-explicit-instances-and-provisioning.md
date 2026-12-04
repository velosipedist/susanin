# Named dev/prod instances, explicit provisioning, and no browser demo

Every entry point that opens a database — the full-stack runner, the standalone
API, `db:reset` and `import:content` — requires exactly one instance flag,
`--dev` or `--prod`, with no default; a missing, doubled or invalid flag is an
error. Dev is the purgeable local file `apps/api/data/susanin-dev.db` and
ignores `DATABASE_FILE`; prod honours `DATABASE_FILE` (the VPS override,
ADR 0004) and otherwise uses `apps/api/data/susanin-prod.db`. The runner passes
the instance to the API child through `SUSANIN_INSTANCE`, which a systemd unit
can also supply; the bot and the frontends never open a database and take no
flag. The pre-instance local file is adopted as dev by a one-time rename, and
automated tests keep using fresh in-memory databases.

The API only opens and migrates — it seeds nothing. `db:reset` is the sole
provisioning path: it creates the database and schema if missing, wipes all
data down to the five groups A–E (the structure), then runs content import
unconditionally. A missing content file is a warning with a successful exit:
the groups-only database is still runnable — onboarding completes, scope is
empty, no cards appear. Dev never prompts; prod shows the exact destruction
counts and requires typing `prod`, and any other answer or EOF aborts with
nothing touched. VPS first boot is this command with `DATABASE_FILE` set —
intentional provisioning rather than auto-seeding; ADR 0004's manual deployment
otherwise stands.

Import replaces content from a single YAML file (the
[content-format specification](../content-format.md)) carrying sections,
topics, sides, all six field answers and per-field marked-not-applicable
flags; it retires the old two-text Brief/Syllabus import and its fuzzy
name-join. The
file is the source of truth: re-import overwrites admin UI edits, and the
file's group assignment wins over the stored map. Import follows the group
structure and never creates groups; when they are absent it refuses and points
at `db:reset`. Three distinct "resets" stay separate: `db:reset` wipes all data
to groups-only and re-provisions content; `import:content --reset-progress`
wipes field states only, keeping accounts and memberships; and the admin
edit-time Keep/Reset prompt (ADR 0003) returns per-topic verdicts to Untouched
for a confirmed edit.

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
the E2E walkthrough is manual and authentic. Content is reproducible from
extraction at the cost of overwriting admin edits between imports; the fact
check workflow is unaffected.
