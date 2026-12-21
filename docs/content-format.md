# Content format

One Tour's content is carried by a single YAML file: top-level Tour identity
(`tour_alias` and `name`), Sections with their Topics in route order and their
Side, and all six Field answers per Topic. `tour:parse:topics` creates and
updates the file; `tour:persist` installs it into one database. The file is the
source of truth for that Tour — persist overwrites admin UI edits for the named
Tour — and replacing one Tour never touches another.

The committed example fixture is
[`apps/api/test/fixtures/content.yaml`](../apps/api/test/fixtures/content.yaml).
Every name and fact in it is invented; none of it is verified Tour material. Real
content is parsed from the copyrighted PDFs into the gitignored `_local/`
directory and is never committed.

## The four-step pipeline

Every path argument is required; no command reads or writes a `_local` default.
`tour:parse:topics` requires both `--alias` and `--name` for a new output file.

```sh
# 1. Schema and migrations only: no Tours, content or seed rows.
pnpm db:init --dev|--prod

# 2. Syllabus PDF -> hand-editable Sides cache (identity-free, file only).
pnpm tour:parse:sides --syllabus path/to/syllabus.pdf --out path/to/sides.json

# 3. Brief PDF + Sides cache -> Content file (the durable Field cache).
pnpm tour:parse:topics \
  --brief path/to/brief.pdf \
  --sides path/to/sides.json \
  --out path/to/content.yaml \
  --alias <alias> \
  --name <name>

# 4. Content file -> one database instance.
pnpm tour:persist --dev|--prod --file path/to/content.yaml
```

The parse steps run locally and never open a database, so they take no instance
flag. Only `db:init` and `tour:persist` target an instance and require exactly
one of `--dev` or `--prod`. Dev is the fixed local file; prod honours
`DATABASE_FILE` and otherwise uses `data/susanin-prod.db`.

Every step is rerunnable:

- `db:init` is additive and idempotent. It applies schema and migrations only,
  seeds no rows, and never destroys content or accounts. Rerunning it leaves
  existing Tours untouched, including a renamed `HARTCO-2026`. `--wipe` is the
  explicit destructive rebuild (see below).
- `tour:parse:sides` refuses to overwrite an existing cache without `--force`,
  so hand edits survive an accidental rerun.
- `tour:parse:topics` on an existing file preserves its stored `tour_alias` and
  `name`; any supplied `--alias` or `--name` must match exactly (including the
  alias's case) or the command errors and writes nothing. It skips Topics
  already present under the same Section number and name, spending no model
  calls and preserving their authored Fields. It always re-derives every Side
  from the cache and writes the merged file through a temporary file and atomic
  rename after each completed Topic. A crash keeps every finished Topic and
  loses at most the in-flight one. `--force-regenerate-fields` re-authors
  existing Topics' Fields.
- `tour:persist` is deterministic and rerunnable: it calls no model and uses no
  network. Re-running it installs the file again, replaces only the named
  Tour's content, and resets only that Tour's progress.

Neither parse command opens the database. `tour:parse:sides` stays
identity-free and file-only. `tour:parse:topics` owns only the Tour header,
Sections, Topics, Sides, and Fields; Section-level assignment keys are not part
of the format.

## Legacy Content compatibility

A legacy Content file without `tour_alias` and/or `name` is accepted by
`tour:parse:topics` on its read-and-rewrite path: each missing header key
defaults to `HARTCO-2026`, and legacy section-level `group:` keys are dropped
when the file is rewritten while Sections, Topics, Sides, and Fields are
preserved. A present header key is still validated strictly, and every other
unknown key remains an error.

`tour:persist` is strict: the Content file must carry a valid `tour_alias` and
`name`, and a legacy `group:` key is refused as an unknown key. Rewrite a legacy
file with `tour:parse:topics` before persisting it. `HARTCO-2026` is the only
legacy default; new Content files never silently join a default Tour and must
pass explicit `--alias` and `--name` flags.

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
  both have Section 1. The same generic bound applies to Section numbers
  detected in the Brief and Syllabus documents.
- `name` is required, non-empty after trimming, at most 200 characters.
- `topics` is the ordered list of the section's Topics; it may be omitted or
  empty for a section with no content yet.

### Topics

- `name` is required, non-empty after trimming, at most 200 characters.
- `side` is `left`, `supplementary` or `right`. It is null when omitted or
  explicitly null — the Syllabus is the only source of a Topic's Side, and it
  does not name every Topic. Side is displayed, never graded.
- A Topic's position is its array order: the first entry is position 1. There is
  no position key.
- `fields` carries the six Field answers (see below); it may be omitted, which
  leaves all six unwritten.

### Fields

Every Topic is answered by the six canonical Fields: `what`, `when`, `where`,
`why`, `who`, `how`. Each field entry distinguishes three states:

| State | How the file expresses it | What learners see |
| --- | --- | --- |
| Authored | `text: <non-empty string>` | the fact, gradeable |
| Unwritten | key omitted, `null`, `{}`, or empty/absent `text` | nothing yet; not gradeable |
| Marked not applicable | `notApplicable: true` | hidden, excluded from progress and stats |

`notApplicable` is an explicit per-field flag, never inferred from empty text: a
Field still waiting to be written must not disappear from the authoring worklist.
When a Topic is a person, `who` describes the person, not the author, builder or
owner of a place.

Unknown keys are refused anywhere in the file, so a typo (`whatt`,
`notApplicable:` with a non-boolean value, an unknown side, or a legacy
`group:` key) is an error naming the offending path rather than a silent
default. Strict persist rejects `group:`; only the legacy `tour:parse:topics`
rewrite path drops it.

## What tour:persist writes

Persist reads the Tour header and replaces only the named Tour's content in one
transaction:

1. The Tour is upserted by exact `tour_alias`; its display `name` is updated
   from the file. A new alias creates a new Tour and leaves every existing Tour
   untouched.
2. Every Field State belonging to the named Tour's Topics is deleted, so that
   Tour's learner progress is reset. Other Tours' Field States are untouched.
3. Every stored Topic of the named Tour is deleted — cascading its six Fields
   and every verdict — so the file's Topics are inserted fresh.
4. Sections of the named Tour that the file does not name are deleted, and each
   Section in the file is upserted by number within that Tour (the file's
   `name` wins) with its Topics inserted in array order and their Side.
5. All six Field texts and per-field Marked not applicable flags are written
   for every inserted Topic; the database triggers keep exactly six rows per
   Topic.

A partial file therefore produces a partial Tour for the named Tour only: the
file is the whole truth for that Tour, and small fixes between reinstallations
belong in the admin app. Because the file is the source of truth, persist
overwrites admin UI edits to that Tour's names, sides, field texts, and flags.
The Fact check workflow (admin corrections between persists) is unaffected.

## What tour:persist never touches

- **Other Tours.** Their Sections, Topics, Fields, Sides, Field States, and
  progress are never modified; same-numbered Sections and Topic ids cannot
  cross Tours.
- **Accounts and invite attempts.** Learners stay onboarded across a content
  replacement; only the named Tour's Field States are wiped.
- **Quizzes and quiz progress.** Quizzes are global and independent of Tours.
- **The Tour itself when its alias changes.** A different alias creates a new
  Tour; the old Tour remains stored with its content and progress. There is no
  Tour delete command and no `admin_touched` guard on Tour persist.

## Destructive operations, kept distinct

Three different operations destroy data; they are not interchangeable (ADR 0007,
ADR 0009, and ADR 0014):

| Operation | What it destroys | What it keeps |
| --- | --- | --- |
| `pnpm db:init --wipe --dev\|--prod` | Every row and user table, then recreates the schema from migrations | Nothing but the migrated schema — zero Tours, Accounts, or other rows |
| `pnpm tour:persist --dev\|--prod --file <yaml>` | The named Tour's content, its Field States and progress | Other Tours and their progress, Accounts, invite attempts, Quizzes, and quiz progress; the named Tour is rebuilt from the file |
| The admin edit-time Keep/Reset prompt ([ADR 0003](adr/0003-save-time-reset-choice.md)) | Only the affected Topics' verdicts, and only when Reset is chosen | Everything else; the confirmed edit is written either way |

On prod both `db:init --wipe` and `tour:persist` first show exact destruction
counts and require the operator to type `prod`. The persist summary names the
Tour alias and display name and shows counts for that Tour only; the wipe
summary counts Accounts, Field States, invite attempts, Tours, Sections, Topics,
and Fields. A wrong answer or EOF aborts with a nonzero exit and nothing
touched. Dev never prompts.

## Warnings and errors

- A missing or invalid Content file — including a missing Tour header, an
  invalid Tour Alias or display name, or a legacy `group:` key on strict persist
  — makes `tour:persist` exit nonzero, name the problem and point at
  `tour:parse:topics`; nothing is written.
- A new output for `tour:parse:topics` without both `--alias` and `--name`
  fails with no defaults and writes nothing. On an existing file, a supplied
  flag that does not match the stored header (or its legacy `HARTCO-2026`
  default) fails naming the mismatch and writes nothing.
- A missing or invalid Sides cache makes `tour:parse:topics` exit nonzero and
  point at `tour:parse:sides`; no model call is made and nothing is written.
- An uninitialised database makes `tour:persist` exit nonzero and point at
  `db:init`; the database file is not created or migrated.
- A missing Brief or Syllabus PDF fails before any output is written.
- On success, each command prints the four-step checklist with the next command.
  A missing prerequisite is marked in the checklist with the command to run
  first, so the next step is always explicit.
