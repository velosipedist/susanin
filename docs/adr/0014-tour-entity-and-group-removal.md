# Tours are first-class entities keyed by Tour Alias, and Groups are removed

Susanin previously assumed exactly one Tour existed by convention: Sections had one global number space, Content files carried no Tour identity, learner routes opened that only Tour directly, and Groups A–E partitioned Sections and Accounts. That could not support multiple Tours without collisions, bound learner access to Groups and a Group-choice onboarding step, and made every Tour import threaten all content and progress. This ADR adds the Tour entity identified by a case-sensitive Tour Alias, makes every learner Tour-scoped, removes Groups completely, and records the final admin, API, CLI, and content contracts. It reverses ADR 0009 and ADR 0013's rejection of a Tour entity and removes the Group decisions from ADRs 0006, 0007, 0009, and 0013.

## Domain model and visibility

- A `tours` table holds a numeric internal id, a unique case-sensitive `alias`, and a display `name`.
- A Tour Alias is 2–64 characters of ASCII letters in both cases, digits, and single internal hyphens; it starts and ends alphanumeric. Identity is exact and case-sensitive, so `HARTCO-2026` is valid and distinct from `hartco-2026`.
- A Tour display name is required, trimmed, non-empty, and at most 200 characters. It is copy, not identity.
- Every Section belongs to exactly one Tour, with Section number uniqueness scoped to `(tour_id, number)`. Topics, Fields, and Field States belong to one Tour through their Section/Topic chain, so cascades and resets stay within that Tour.
- A **Showable Tour** is derived on read, never stored: a Tour with at least one Section containing at least one Topic with at least one authored, applicable Field (`text` non-empty and not marked not applicable). Hidden Tours remain stored with their content and learner Field States, and reappear intact when content becomes learnable again.
- Learner and admin Tour lists order by case-insensitive display name with exact alias as tiebreak.
- Quizzes remain global and independent of Tours and Tour visibility; their schema and behaviour are unchanged except that Group fields disappear from admin and learner read models.

## Complete Group removal

- The Group schema is deleted: the `groups` and `group_sections` tables, `accounts.group_name`, and all related constraints and foreign keys. No replacement cohort, audience, ACL, or visibility-by-Account feature is added.
- Onboarding stages collapse to `awaiting-invite` and `ready`. Redeeming the Invite Code creates an Account in the ready state; there is no Group-choice route, state, bot callback, or Change group button. The bot opens Susanin directly after joining.
- Learner session and API requirements reduce to an existing Account; there is no `group-required` response, state, or copy.
- Every onboarded Account studies all learnable Sections of every Showable Tour. Learner home, all-sections, run construction, and section cards carry no Group filters and no in-scope/out-of-scope labels.
- Admin People, Learners, and Quiz rosters list every Account. All Group payload fields, selects, columns, cohort endpoints, and Group assignment/move endpoints are removed.
- `db:init` provisions only schema and migrations, with no seed rows. Database readiness checks the schema only. `db:init --wipe` reports and destroys data without Groups or Group→Section assignments and leaves an empty schema.

## Content file and CLI contracts

- A Content file has required top-level `tour_alias` and `name` plus `sections`; Section-level `group` is no longer part of the shape and is rejected as an unknown key. Unknown keys remain errors anywhere in the file.
- `tour:parse:topics` on a new output file requires both `--alias` and `--name` with no defaults. On an existing Content file it preserves the stored header, and any supplied flags must match it exactly or the command errors without writing.
- Legacy Content files lacking the header remain readable by `tour:parse:topics`: missing `tour_alias` and/or `name` default individually to `HARTCO-2026`. When rewritten, legacy section-level `group:` keys are dropped. Strict `tour:persist` rejects a missing header and any `group:` key, so a legacy file must be rewritten by `tour:parse:topics` first.
- `tour:parse:sides` remains identity-free and file-only. All parse steps still never open a database.
- `tour:persist` reads the header and upserts one Tour by exact, case-sensitive `tour_alias`. Changing only `name` renames the same Tour in place; changing the alias creates a new Tour and leaves the old one untouched.
- Persist replaces only the named Tour's Sections, Topics, Fields, and Sides, deletes that Tour's absent Sections with their Topics and verdicts, and resets only Field States belonging to that Tour's Topics. Other Tours and their progress, Accounts, invite attempts, Quizzes, and quiz progress are preserved.
- Tour persist keeps always-reset installation semantics: no `admin_touched` guard, no partial keep/overwrite Tour content merging, and no Tour delete command. On prod it names the Tour alias and display name, reports destruction counts for only that Tour, and requires typing the exact word `prod`; dev never prompts.
- The only legacy defaults are the fixed alias/name `HARTCO-2026` for pre-Tour database adoption and legacy Content file reads. New Content creation never assumes a default Tour.

## Legacy database adoption and provisioning

- A migration creates `tours` and restructures Section/Topic ownership. When an existing pre-Tour database already contains Sections, migration adopts them into one Tour with alias and display name `HARTCO-2026`, preserving Topics, Fields, Field States, and Accounts. A fresh, empty, or wiped database ends with zero Tours.
- Rerunning `db:init` over a migrated database leaves existing Tours untouched — no duplicate `HARTCO-2026` and no display-name reset. A fresh database after `db:init` or `db:init --wipe` has zero Tours and is runnable: Onboarding completes and the learner Tour directory is empty until content is persisted.
- Legacy Group rows and assignments are dropped without migration or preservation.

## Learner API and routes

Every Tour-scoped learner route requires a signed-in Account, resolves the exact case-sensitive alias, and returns 404 `{ "error": "tour-not-found" }` for unknown, wrong-case, or hidden aliases. Old unkeyed Tour content endpoints and all Group endpoints are retired.

- `GET /api/tours` returns `{ tours: [{ alias, name }] }` containing only Showable Tours in directory order.
- `GET /api/tours/:alias` returns the Tour study home: account first name, Tour name/alias, filled Sections, and total filled Section count.
- `GET /api/tours/:alias/sections` returns every filled Section of that Tour.
- `GET /api/tours/:alias/runs/:kind` builds Learn new (`learn-new`) or Repeat gaps (`repeat-gaps`) over that Tour's Sections.
- `GET /api/tours/:alias/sections/:number/cards` returns the Section's cards, and `POST /api/tours/:alias/topics/:topicId/progress` writes a whole card's verdicts only when the Topic belongs to the named Tour.
- Quizzes remain global under `/api/quizzes`; Tour visibility and imports do not change them.
- The learner SPA serves `/tours` as the Showable Tour directory (shown even when there is only one) and redirects `/` when none exists. `/tours/[alias]` is the Tour study home and `/tours/[alias]/sections` is its all-sections screen; hidden or unknown aliases redirect to `/tours`. The Section deep link is `/tours/[alias]?section=N` and clears its query after opening. Old `/tours?section=N` and `/tours/sections` URLs are retired.
- The hub shows its Tours entry only while at least one Showable Tour exists; Quizzes stays independent.

## Admin contracts

- `GET /api/admin/tours` lists every installed Tour, including hidden Tours, with name and alias. Tour-scoped content APIs live under `/api/admin/tours/:alias` and nested Section/Topic routes: detail and Sections, Section/Topic reads, review, save with Keep/Reset, and immediate reorder. Unknown or wrong-case aliases return 404; hidden Tours are editable like any other.
- There are no Tour create, rename, alias-edit, or delete API routes or UI controls; CLI installation owns Tour lifecycle.
- The admin SPA home directory remains entity-first with Tables for Tours, Quizzes, and Learners. Selecting a Tour opens `/admin/tours/[alias]`; Section and Topic editors are nested at `/admin/tours/[alias]/sections/[number]` and `/admin/tours/[alias]/topics/[id]`.
- Existing admin auth, session, Section/Topic editing, Keep/Reset, Quiz editing and Quiz persist guard, Quiz stats, People, and learner summary behaviour remain, with Group fields removed. Old unkeyed `/api/admin/dashboard`, `/api/admin/sections/*`, `/api/admin/topics/*`, `/api/admin/cohort`, and Group assignment/move routes are retired.

## Supersessions and amendments

- **ADR 0006 is superseded.** Groups, group-scoped study, invite-code-then-group onboarding, Group→Section assignment, and Group moves are removed. Every onboarded Account studies every learnable Section of every Showable Tour, and onboarding is invite-only.
- **ADR 0007 is amended.** Named dev/prod instances, explicit prod confirmation, no startup seeding, no browser demo, and the four-step installation/Keep-Reset destructive split stand. Group provisioning and Group-only readiness are removed: `db:init` applies schema/migrations only with no seed rows, readiness checks the schema, Content files carry Tour identity, `tour:persist` is Tour-scoped, and `HARTCO-2026` adoption covers legacy databases and legacy Content reads.
- **ADR 0009 is amended.** The four-step pipeline, file-only parse steps, inspectable field cache, atomic writes, and deterministic persist stand, but the rejection of a Tour entity is reversed. Tours exist with Tour Alias identity; Content files require `tour_alias` and `name`; `tour:parse:topics` requires `--alias`/`--name` for new files, preserves existing headers, rejects mismatched flags, and migrates legacy headerless files to `HARTCO-2026` while dropping legacy `group:` keys; Group bootstrap and assignments are removed; `tour:persist` replaces and resets one named Tour only.
- **ADR 0013 is amended.** Entity-first admin routes, the Quiz editor and Admin-touched guard, Keep/Reset, no Topic create/delete, and installation lifecycle ownership stand. The home directory now lists Tours, Quizzes, and Learners; Section/Topic screens and APIs are nested under the selected Tour; every installed Tour including hidden ones is editable; Group UI, fields, cohort routes, and Group moves are removed; and the prior rejection of a Tour entity is reversed without adding Tour CRUD.
- **Glossary and documentation conflict.** Earlier `CONTEXT.md` terms `Group`, `Structure`, and `Scope` described the reversed model and are removed. `CONTEXT.md` defines Tour, Tour Alias, and Showable Tour, describes invite-only Onboarding, and removes Group assignments from the Content file definition. Content format, import shape, admin, learner/API, Quiz, and README documentation and command examples state the final Tour header, `--alias`/`--name` flags, per-Tour persist behaviour, legacy `HARTCO-2026` rules, Tour-scoped learner/admin routes, and no Group copy.
- ADRs 0001–0005, 0008, 0010, 0011, and 0012 otherwise stand; Quizzes stay global and independent of Tours.

## Why the trade-off changed and rejected alternatives

A single Tour by convention made every Section number global and every import destructive to all content and progress; adding a second Tour required an identity boundary and per-Tour isolation. Groups were a cohort partition that no longer matched the product: they forced a Group choice in onboarding, scattered Group machinery through schema, APIs, UIs, and tests, and restricted learners to a subset of Sections. Removing them outright was simpler and more honest than keeping dead cohort concepts or inventing a generic replacement.

Rejected alternatives: a single-Tour installation with a prefix or configuration switch (collides and cannot safely hold multiple Tours); Tour create/rename/alias/delete in the admin app (installation owns lifecycle); auto-deleting hidden Tours (loses content and progress); progress-preserving Tour re-import or partial keep/overwrite merging (contradicts file-is-truth installation ownership); Tour-scoped Quizzes (the written test stays global); replacement cohorts, audiences, or visibility by Account (showability is content-only and universal); additional legacy default aliases beyond `HARTCO-2026`; and legacy Group data preservation or compatibility (Groups are gone). Picking specific Tour Sections before starting Learn new or Repeat gaps is intentionally out of scope for this model.

Consequences: the current single-Tour installation upgrades intact as Tour `HARTCO-2026`; a fresh install starts with zero Tours and reaches learners only after `tour:persist`; hidden Tours stay safe and reappear; operators can import several Tours by alias without destroying each other's content or learner progress; onboarding is one invite-code step; admins keep editing every Tour's content without Tour lifecycle controls; and all Group concepts, endpoints, schema, copy, fixtures, and tests are retired.
