# Content format

The Tour's content is provisioned from a single YAML file: Sections with their
Group assignment, Topics in route order with their Side, and all six Field
answers per Topic. The file is the source of truth — re-import overwrites admin
UI edits — and import follows the existing Group structure rather than owning it.

The committed example fixture is
[`apps/api/test/fixtures/content.yaml`](../apps/api/test/fixtures/content.yaml).
Every name and fact in it is invented; none of it is verified Tour material. Real
content is extracted from the copyrighted PDFs into the gitignored `_local/`
directory (see `pnpm extract:content`) and is never committed.

## Running the import

```sh
pnpm import:content --dev
# or with an explicit file, against the prod instance:
pnpm import:content --prod --file /path/to/content.yaml
```

The instance flag is required and selects the database exactly as for the API:
dev is the fixed local file, prod honours `DATABASE_FILE`. There is no separate
database-path flag. `--file` takes a single path (relative paths resolve against
the working directory); its default is `_local/content.yaml` at the repo root.

## The YAML shape

```yaml
sections:
  - number: 1                 # integer 1–999, unique within the file
    name: Example Waterfront  # non-empty, at most 200 characters
    group: A                  # A–E, or null/omitted for an unassigned section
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
- `group` is the Group assignment: one of A–E, or null/omitted to leave the
  section unassigned. The file wins over the stored cohort map (see below).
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

## What import writes

Import replaces content in one transaction:

1. Sections are upserted by `number` (the file's `name` wins).
2. Every stored Topic is deleted — cascading its six Fields and every verdict —
   and the file's Topics are inserted in array order with their Side.
3. All six Field texts and per-field Marked not applicable flags are written for
   every inserted Topic; the database triggers keep exactly six rows per Topic.
4. The Group assignment per Section in the file wins over the stored map: the
   stored assignment for each named Section is replaced, and a Section the file
   leaves unassigned loses its stored assignment. The existing unique index
   keeps the one-Group-per-Section invariant.

Sections the file does not name keep their row and their stored assignment, but
their Topics are still replaced — import always rebuilds the Topic set from the
file alone.

Because the file is the source of truth, re-import overwrites admin UI edits to
names, sides, field texts, flags and assignments. The Fact check workflow (admin
corrections between imports) is unaffected.

## What import never touches

- **Groups.** Import never creates or deletes Groups; they are structure, owned
  by provisioning. When any of A–E is missing, import refuses with an error
  pointing at `db:reset` — run the provisioning command first.
- **Accounts and Group memberships.** Learners stay onboarded across a content
  refresh; only their Field States can be wiped, and only deliberately.

## Learner progress

Replacing Topics destroys every Field State that references them, so import
refuses to run while any Field State exists unless `--reset-progress` is passed;
the refusal names the flag.

`--reset-progress` wipes all Field States while keeping Accounts and Group
memberships, then proceeds. On prod it first shows the exact progress counts —
Field States split learned/unlearned and the number of accounts — and requires
the operator to type `prod`. A wrong answer or EOF aborts with a nonzero exit and
nothing touched. Dev never prompts.

This is one of three distinct "resets", which must not be confused:

- `db:reset` wipes all data down to the five Groups (structure survives) and then
  runs content import — the provisioning path.
- `import:content --reset-progress` wipes Field States only, keeps Accounts and
  memberships, and replaces content from the file.
- The admin edit-time Keep/Reset prompt (ADR 0003) returns per-Topic verdicts to
  Untouched when a confirmed edit affects graded content.

## Warnings and errors

- A missing content file is a console warning with a successful exit code;
  nothing is touched. Reset succeeds even before the YAML exists.
- Invalid YAML or a schema violation exits nonzero naming the file and the
  offending path; nothing is written.
- Missing Groups and existing Field States without `--reset-progress` exit
  nonzero with the exact remedy (`db:reset`, `--reset-progress`).
