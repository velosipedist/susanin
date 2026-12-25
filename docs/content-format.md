# Content format

One Tour's content is carried by a single YAML file: top-level Tour identity
(`tour_alias` and `name`), Sections with their Topics in route order and their
deprecated Side, and each Topic's ordered Milestones with all six Field answers
per Milestone. Authors edit and validate the Content YAML against this
specification; `tour:persist` validates it again and installs it into one
database. The file is the source of truth for that Tour — persist overwrites
admin UI edits for the named Tour — and replacing one Tour never touches another.

The committed example fixture is
[`apps/api/test/fixtures/content.yaml`](../apps/api/test/fixtures/content.yaml).
Every name and fact in it is invented; none of it is verified Tour material. Real
content stays in the gitignored `_local/` directory and is never committed.

## The installation pipeline

Every path argument is required; no command reads or writes a `_local` default.

```sh
# 1. Schema and migrations only: no Tours, content or seed rows.
pnpm db:init --dev|--prod

# 2. Optionally check the Content YAML offline; no database or instance flag.
pnpm tour:persist:validate --file path/to/content.yaml

# 3. Validate the Content YAML against this document, then install one Tour.
pnpm tour:persist --dev|--prod --file path/to/content.yaml
```

The retired PDF parse commands (`tour:parse:sides` and `tour:parse:topics`) are
not part of authoring or installation; the Content YAML is authored and
validated against this specification before persistence. Among the Tour
commands, only `db:init`, `tour:persist`, and `tour:progress:reset` target an
instance and require exactly one of `--dev` or `--prod`. Dev is the fixed local
file; prod honours `DATABASE_FILE` and otherwise uses `data/susanin-prod.db`.
`tour:persist:validate` is file-only and takes no instance flag.

`tour:persist:validate --file <yaml>` checks one file with the same validation
unit as `tour:persist`. It is file-only: it needs no database, no network and no
instance flag; it accepts only `--file` (required) and `--help`, and rejects
unknown arguments including `--dev` and `--prod`. On success it prints the Tour
Alias and display name plus Section, Topic and Milestone counts and authored,
not-applicable and unwritten Field counts, then exits zero. On a missing or
invalid file it exits nonzero and lists every invalid path in one pass.

Every step is rerunnable:

- `db:init` is additive and idempotent. It applies schema and migrations only,
  seeds no rows, and never destroys content or accounts. Rerunning it leaves
  existing Tours untouched, including a renamed `HARTCO-2026`. `--wipe` is the
  explicit destructive rebuild (see below).
- `tour:persist` is deterministic and rerunnable: it calls no model and uses no
  network. It validates the whole Content YAML first, then installs the file,
  replacing only the named Tour's content and resetting only that Tour's
  progress. A missing or invalid file writes nothing.

`tour:persist` owns only the Tour header, Sections, Topics, Milestones, Sides,
and Fields; Section-level assignment keys are not part of the format.

## Legacy Content files

The Content file must carry a valid `tour_alias` and `name`. A legacy `group:`
key is no longer part of the shape and is ignored as an unknown superset key
(see Superset keys below). Correct a legacy Milestone-less file to the current
Content YAML shape and validate it against this document before running
`tour:persist`. `HARTCO-2026` is the only pre-Tour database migration default;
new Content files never silently join a default Tour.

## The YAML shape

See [the spec file](./import-shape-tour.yaml).

### Tour header

- `tour_alias` is required and is the Tour's stable identity across imports,
  API paths, and learner routes. It is case-sensitive: 2–64 characters of ASCII
  letters in both cases, digits, and single internal hyphens, starting and
  ending alphanumeric. `HARTCO-2026` is valid and distinct from
  `hartco-2026`.
- `name` is required display copy: trimmed, non-empty, and at most 200
  characters. Changing only `name` renames the same Tour; changing `tour_alias`
  identifies a different Tour.

### Sections

- `number` is the route order within this Tour: an integer from 1 to 999,
  unique within the file. Section numbers are scoped per Tour, so two Tours may
  both have Section 1.
- `name` is required, non-empty after trimming, at most 200 characters.
- `topics` is the ordered list of the section's Topics; it may be omitted or
  empty for a section with no content yet.

### Topics

- `name` is required, non-empty after trimming, at most 200 characters.
- `side` is `left`, `supplementary` or `right`, or null when omitted or
  explicitly null. Side is deprecated compatibility metadata retained in
  Content files and stored on Topics; it is never graded.
- `milestones` is required and non-empty: the Topic's ordered list of
  Milestones. A missing or empty list is an error.
- A Topic's position is its array order: the first entry is position 1. There is
  no position key.

### Milestones

- `name` is required, non-empty after trimming, at most 200 characters.
- `fields` is required and must carry all six explicit Field keys (see below).
- A Milestone's position is its array order within its Topic: the first entry is
  position 1. There is no position key.

### Fields

Every Milestone is answered by the six canonical Fields: `what`, `when`, `where`,
`why`, `who`, `how`. Every Milestone's `fields` mapping requires all six keys
explicitly; a missing key is an error naming its path. Each field entry
distinguishes three states:

| State | How the file expresses it | What learners see |
| --- | --- | --- |
| Authored | `text: <non-empty string>` | the fact, gradeable |
| Unwritten | explicit `null`, `{}`, or empty/absent `text` (for example `text: ""`) | nothing yet; not gradeable |
| Marked not applicable | `notApplicable: true` | hidden, excluded from progress and stats |

An object field entry accepts optional `text` and `notApplicable`. Only
`notApplicable: true` hides a Field: `notApplicable` is an explicit per-field
flag, never inferred from empty text, so a Field still waiting to be written
must not disappear from the authoring worklist. When a Topic is a person, `who`
describes the person, not the author, builder or owner of a place.

### Superset keys and validation

Superset keys are allowed and ignored at every object level, including inside
`fields` and inside individual field entries. Unknown extra keys never cause an
error as long as all required keys are present and valid, so a research snapshot
carrying extra metadata can be validated and persisted without error.

Required keys, value types, Section number uniqueness and range, Tour Alias
rules, name bounds and the six canonical Field keys are still validated.
Validation reports every invalid path in one pass, including multiple missing
Field keys across different Topics and Milestones and duplicate Section numbers;
a missing required key is an error even if a misspelled extra key sits beside
it. `tour:persist:validate` and `tour:persist` share this validation unit and
accept or reject the same file; `tour:persist` validates the whole file first
and writes nothing when it is invalid.

## What tour:persist writes

Persist reads the Tour header and replaces only the named Tour's content in one
transaction:

1. The Tour is upserted by exact `tour_alias`; its display `name` is updated
   from the file. A new alias creates a new Tour and leaves every existing Tour
   untouched.
2. Every Field State belonging to the named Tour's Milestones is deleted, so
   that Tour's learner progress is reset. Other Tours' Field States are
   untouched.
3. Every stored Topic of the named Tour is deleted — cascading its Milestones,
   their six Fields and every verdict — so the file's Topics are inserted fresh.
4. Sections of the named Tour that the file does not name are deleted, and each
   Section in the file is upserted by number within that Tour (the file's
   `name` wins). Its Topics are inserted in array order with their Side, and
   each Topic's Milestones are inserted in array order with their names.
5. All six Field texts and per-field Marked not applicable flags are written
   for every inserted Milestone; the database triggers keep exactly six rows per
   Milestone.

A partial file therefore produces a partial Tour for the named Tour only: the
file is the whole truth for that Tour, and small fixes between reinstallations
belong in the admin app. Because the file is the source of truth, persist
overwrites admin UI edits to that Tour's names, sides, milestone names, field
texts, and flags after the Admin-touched guard below. The Fact check workflow
(admin corrections between persists) is unaffected.

## Admin-touched Tour guard

An Admin-touched Tour is a Tour whose content was changed through the admin app:
any successful content save (Section draft save, Topic or Milestone edit) or
Topic reorder sets its `admin_touched` flag, even when the save is a no-op.
`tour:persist` checks only that flag, not a content diff. When the flag is set,
persist writes nothing until the operator types the exact Tour Alias in an
interactive terminal, on both dev and prod; prod also still requires typing
`prod`, in either order. A wrong value, EOF or non-interactive input aborts
nonzero with the database and flag unchanged. A confirmed persist clears the
flag in the same transaction as the content replacement and progress reset.
There are no partial keep/overwrite controls and no content diff for the guard.

## Resetting learner progress

`pnpm tour:progress:reset --dev|--prod` deletes every Field State for every Tour
and Account in the chosen instance. It requires exactly one instance flag and
accepts no Tour argument or file; a missing, doubled, or unknown flag errors.
All Tours and their content (Sections, Topics, Milestones, Fields, and Sides),
Accounts, invite attempts, Quizzes, quiz progress, and Admin-touched flags are
kept.

Dev never prompts. Prod prints the exact destruction counts — Field States split
learned/unlearned, affected Accounts, and affected Tours — and requires typing
`prod` in an interactive terminal; a wrong answer, EOF, or non-interactive input
aborts nonzero with nothing changed. A missing or uninitialized database exits
nonzero pointing at `db:init` without creating or migrating the file.

## What tour:persist never touches

- **Other Tours.** Their Sections, Topics, Milestones, Fields, Sides, Field
  States, and progress are never modified; same-numbered Sections and Topic ids
  cannot cross Tours.
- **Accounts and invite attempts.** Learners stay onboarded across a content
  replacement; only the named Tour's Field States are wiped.
- **Quizzes and quiz progress.** Quizzes are global and independent of Tours.
- **The Tour itself when its alias changes.** A different alias creates a new
  Tour; the old Tour remains stored with its content and progress. There is no
  Tour delete command. A confirmed persist clears only the named Tour's
  Admin-touched flag; other Tours' flags are untouched.

## Destructive operations, kept distinct

Four different operations destroy data; they are not interchangeable (ADR 0007,
ADR 0009, ADR 0014, and [ADR 0015](adr/0015-topic-milestones.md)):

| Operation | What it destroys | What it keeps |
| --- | --- | --- |
| `pnpm db:init --wipe --dev\|--prod` | Every row and user table, then recreates the schema from migrations | Nothing but the migrated schema — zero Tours, Accounts, or other rows |
| `pnpm tour:persist --dev\|--prod --file <yaml>` | The named Tour's content, its Field States and progress | Other Tours and their progress, Accounts, invite attempts, Quizzes, and quiz progress; the named Tour is rebuilt from the file |
| `pnpm tour:progress:reset --dev\|--prod` | Every Tour Field State for every Account | Tours and all content, Accounts, invite attempts, Quizzes, quiz progress, and Admin-touched flags |
| The admin edit-time Keep/Reset prompt ([ADR 0003](adr/0003-save-time-reset-choice.md)) | Only the affected changed Milestones' verdicts, and only when Reset is chosen | Everything else; the confirmed edit is written either way |

On prod `db:init --wipe`, `tour:persist`, and `tour:progress:reset` first show
exact destruction counts and require the operator to type `prod` in an
interactive terminal. The persist summary names the Tour alias and display name
and shows counts for that Tour only, including Section, Topic, Milestone and
Field counts for both the stored Tour and the Content file; the wipe summary
counts Accounts, Field States, invite attempts, Tours, Sections, Topics,
Milestones, and Fields; the progress-reset summary counts Field States split
learned/unlearned plus affected Accounts and Tours. For all of them, a wrong
answer, EOF or non-interactive input aborts with a nonzero exit and nothing
touched. Dev never prompts for a Tour that is not Admin-touched or for a
progress reset; an Admin-touched Tour requires the exact Tour Alias in an
interactive terminal on both dev and prod, with prod also requiring `prod` as
above.

## Warnings and errors

- A missing or invalid Content file — including a missing Tour header, an
  invalid Tour Alias or display name, a missing Milestone list or Milestone
  name, a missing Field key, or an invalid value — makes both
  `tour:persist:validate` and `tour:persist` exit nonzero and name every invalid
  path; `tour:persist` also directs the operator to validate the Content YAML
  against this document before running `tour:persist`, and nothing is written.
- An uninitialised database makes `tour:persist` and `tour:progress:reset` exit
  nonzero and point at `db:init`; the database file is not created or migrated.
- On success, `db:init` and `tour:persist` print the installation checklist with
  the next command. A missing prerequisite is marked in the checklist with the
  command to run first, so the next step is always explicit.
