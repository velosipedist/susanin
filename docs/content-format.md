# Content format

The Tour's content is carried by a single YAML file: Sections with their Group
assignment, Topics in route order with their Side, and all six Field answers per
Topic. `tour:parse:topics` creates and updates the file; `tour:persist` installs
it into one database. The file is the source of truth — persist overwrites admin
UI edits — and it follows the existing Group structure rather than owning it.

The committed example fixture is
[`apps/api/test/fixtures/content.yaml`](../apps/api/test/fixtures/content.yaml).
Every name and fact in it is invented; none of it is verified Tour material. Real
content is parsed from the copyrighted PDFs into the gitignored `_local/`
directory and is never committed.

## The four-step pipeline

Every path argument is required; no command reads or writes a `_local` default.

```sh
# 1. Structure only: schema, migrations and Groups A–E.
pnpm db:init --dev|--prod

# 2. Syllabus PDF -> hand-editable Sides cache.
pnpm tour:parse:sides --syllabus path/to/syllabus.pdf --out path/to/sides.json

# 3. Brief PDF + Sides cache -> Content file (the durable Field cache).
pnpm tour:parse:topics \
  --brief path/to/brief.pdf \
  --sides path/to/sides.json \
  --out path/to/content.yaml

# 4. Content file -> one database instance.
pnpm tour:persist --dev|--prod --file path/to/content.yaml
```

The parse steps run locally and never open a database, so they take no instance
flag. Only `db:init` and `tour:persist` target an instance and require exactly
one of `--dev` or `--prod`. Dev is the fixed local file; prod honours
`DATABASE_FILE` and otherwise uses `data/susanin-prod.db`.

Every step is rerunnable:

- `db:init` is additive and idempotent. It never destroys content or accounts.
  `--wipe` is the explicit destructive rebuild (see below).
- `tour:parse:sides` refuses to overwrite an existing cache without `--force`,
  so hand edits survive an accidental rerun.
- `tour:parse:topics` skips Topics already present under the same Section number
  and name, spending no model calls and preserving their authored Fields. It
  always re-derives every Side from the cache and writes the merged file through
  a temporary file and atomic rename after each completed Topic. A crash keeps
  every finished Topic and loses at most the in-flight one.
  `--force-regenerate-fields` re-authors existing Topics' Fields.
- `tour:persist` is deterministic and rerunnable: it calls no model and uses no
  network. Re-running it installs the file again and resets progress again.

On the first `tour:parse:topics` run, all detected Sections are split evenly
across Groups A–E as contiguous chunks in number order, extras to earlier
Groups, and the initial `group:` values are written into the file. Reruns
preserve every existing assignment, including an explicit `group: null`, and
only fill Sections with no group key. Neither parse command opens the database.

## The YAML shape

```yaml
sections:
  - number: 1                 # integer 1–999, unique within the file
    name: Example Waterfront  # non-empty, at most 200 characters
    group: A                  # A–E assigns, null clears, omitted preserves
    topics:                   # array order is the route order
      - name: Sample Ferry Pier
        side: left            # left | supplementary | right; null/omitted when
                              # the Syllabus does not name the Topic
        fields:
          what:
            text: A fictional pier where the example ferry docks.
          when:
            text: Built in the invented year 1901.
          where: {}           # unwritten: still waiting to be authored
          why:
            notApplicable: true   # Marked not applicable: permanently unaskable
          who:
            notApplicable: true
          how:
            text: Walk the example promenade to the pier gate.
      - name: Unnamed Statue  # no side: the Syllabus is silent
        fields:
          what:
            text: A statue of an invented person.
          who:
            text: Depicts the fictional explorer Example Explorer.
```

### Sections

- `number` is the route order: an integer from 1 to 999, unique within the file.
  The same generic bound applies to Section numbers detected in the Brief and
  Syllabus documents.
- `name` is required, non-empty after trimming, at most 200 characters.
- `group` is the Group assignment: one of A–E to assign, `null` to clear the
  stored assignment, or omitted to preserve it. The absent-versus-explicit-null
  distinction matters on persist (see below).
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
`notApplicable:` with a non-boolean value, an unknown side) is an error naming the
offending path rather than a silent default.

## What tour:persist writes

Persist replaces content in one transaction:

1. Every Field State is deleted, so all learner progress is reset.
2. Sections the file does not name are deleted with their Topics, assignments
   and verdicts.
3. Sections are upserted by `number` (the file's `name` wins).
4. Every remaining stored Topic is deleted — cascading its six Fields and every
   verdict — and the file's Topics are inserted in array order with their Side.
5. All six Field texts and per-field Marked not applicable flags are written for
   every inserted Topic; the database triggers keep exactly six rows per Topic.
6. The `group` key per Section is applied: a present Group replaces the stored
   assignment, an explicit `null` clears it, and an absent key preserves it. The
   unique index keeps the one-Group-per-Section invariant.

A partial file therefore produces a partial Tour: the file is the whole truth,
and small fixes between reinstallations belong in the admin app. Because the
file is the source of truth, persist overwrites admin UI edits to names, sides,
field texts, flags and assignments. The Fact check workflow (admin corrections
between persists) is unaffected.

## What tour:persist never touches

- **Groups.** Persist never creates or deletes Groups; they are structure, owned
  by provisioning. When any of A–E is missing, persist refuses with an error
  pointing at `db:init` — run the provisioning command first.
- **Accounts, Group memberships and invite attempts.** Learners stay onboarded
  across a content replacement; only their Field States are wiped.

## Destructive operations, kept distinct

Three different operations destroy data; they are not interchangeable (ADR 0007
and ADR 0009):

| Operation | What it destroys | What it keeps |
| --- | --- | --- |
| `pnpm db:init --wipe --dev\|--prod` | Every row, then recreates the schema from migrations | Nothing but the structure: the five Groups A–E |
| `pnpm tour:persist --dev\|--prod --file <yaml>` | All tour content, group→section assignments, Field States and progress | Accounts, Group memberships and invite attempts; the Tour is rebuilt from the file |
| The admin edit-time Keep/Reset prompt ([ADR 0003](adr/0003-save-time-reset-choice.md)) | Only the affected Topics' verdicts, and only when Reset is chosen | Everything else; the confirmed edit is written either way |

On prod both `db:init --wipe` and `tour:persist` first show exact destruction
counts and require the operator to type `prod`. A wrong answer or EOF aborts with
a nonzero exit and nothing touched. Dev never prompts.

## Warnings and errors

- A missing or invalid Content file makes `tour:persist` exit nonzero, name the
  problem and point at `tour:parse:topics`; nothing is written.
- A missing or invalid Sides cache makes `tour:parse:topics` exit nonzero and
  point at `tour:parse:sides`; no model call is made and nothing is written.
- An uninitialised database or missing Groups make `tour:persist` exit nonzero
  and point at `db:init`; the database file is not created or migrated.
- A missing Brief or Syllabus PDF fails before any output is written.
- On success, each command prints the four-step checklist with the next command.
  A missing prerequisite is marked in the checklist with the command to run
  first, so the next step is always explicit.
