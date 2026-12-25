# Topics are divided into Milestones, and Content validation tolerates superset keys

Susanin previously stored all six Fields and their Field States on a Topic, so a
learner saw a whole history in one card and an admin could only correct it at
Topic granularity. The retired `tour:parse:sides` and `tour:parse:topics`
commands also kept a non-deterministic PDF extraction pipeline beside the
Content YAML, and strict unknown-key validation rejected research snapshots
carrying extra metadata. This ADR records the Milestone model, the deprecation
of Side, superset-tolerant one-pass Content validation, the new validation and
progress-reset CLIs, the Admin-touched Tour persist guard, and the removal of
the PDF parse commands. It amends ADR 0003, ADR 0005, ADR 0007, ADR 0009,
ADR 0013, and ADR 0014.

## Domain model, Side, and migration

- A Milestone is owned by exactly one Topic: a required owning foreign key with
  cascade delete, an ordered position per Topic, and a required trimmed
  non-empty name of at most 200 characters. The array order in Content files
  and admin drafts is the Milestone order; there is no explicit position key.
- The six Fields move from Topic ownership to Milestone ownership, and Field
  States are keyed by Account, Milestone, and Field key. A whole Milestone's
  verdicts are written together or not at all. Database triggers keep exactly
  six Field rows per Milestone, but do not require every Topic to have one;
  that is a Content and Showable Tour rule.
- Side remains stored on Topic and remains an optional valid Content key with
  accepted values `left`, `supplementary`, and `right`; null or omitted means
  unset. Persist continues to store it. Side is deprecated compatibility
  metadata in types, schema comments, and documentation: neither the learner
  app nor the admin app shows or edits it, admin draft saves preserve stored
  Side values, and learner read models and UI do not depend on or display it.
- A migration creates the Milestone and milestone-owned Field/Field State
  structures, adds `tours.admin_touched` defaulting to false, and backfills one
  Milestone per existing Topic named `Overview`. The name comes from the
  documented shared constant `LEGACY_MILESTONE_NAME` in
  `apps/api/src/content.ts`; migration tests tie the SQL literal back to that
  constant. Existing Field text, not-applicable flags, Side values, Field
  States, and `graded_at` timestamps are preserved. Fresh databases still start
  with zero Tours.

## Showable Tour and learner behaviour

- A **Showable Tour** has at least one Topic, every Topic has at least one
  Milestone, and at least one authored, applicable Milestone Field exists.
  Empty Sections are allowed. A Tour with no Topics or any milestone-less Topic
  is hidden from learner routes; hidden Tours stay stored with their progress.
- Learner section cards represent Topics, each carrying its ordered visible
  Milestones. Milestones with no authored, applicable Fields are omitted, and
  Topics with no visible Milestone are omitted. Each Milestone carries its
  gradeable Fields in canonical What, When, Where, Why, Who, How order, and
  each Topic's cards carry progress counts (`learned`, `unlearned`, `untouched`)
  over its authored, applicable Milestone Fields. Tour home, all-sections,
  progress counts, Learn new, and Repeat gaps derive from Field States on
  Milestone Fields; Repeat gaps uses Unlearned Fields on authored, applicable
  Milestone Fields.
- `POST /api/tours/:alias/milestones/:milestoneId/progress` replaces the Topic
  progress endpoint. Its body carries verdicts for exactly the Milestone's
  gradeable Fields. A foreign, invalid, incomplete, empty, or all-not-applicable
  Milestone write is rejected without writing. The old Topic progress endpoint
  is retired.
- A Topic selection modal appears before a single-Section Run from a Section
  row or Section deep link, but not before Tour-wide Learn new or Repeat gaps.
  It lists runnable Topics in route order with checkboxes and an `All` checkbox
  at the top. A Topic is preselected when at least one of its applicable
  Milestone Fields is Untouched or Unlearned; a fully Learned Topic starts
  unchecked. `All` is checked when every listed Topic is selected, unchecked
  when none is, and indeterminate when some are; toggling it selects or clears
  all listed Topics. OK is disabled while zero Topics are selected, Cancel
  closes the modal and leaves the learner on the Tour home, and confirming
  starts the single-Section Run with only the selected Topics in route order.
- The Run card shows the Topic name, with the current Milestone's name under it
  instead of `Topic n of m`; Side is not rendered. Only the current Milestone's
  gradeable Fields are shown. When the Topic has more than one visible Milestone,
  a row of Milestone-name pills appears above Back/Next with the current pill
  highlighted; tapping another pill switches in memory with no prompt and no
  network write, and verdicts and reveals are retained per Milestone while
  switching. The pill row is hidden when a Topic has only one visible Milestone.
  Back and Next continue navigating between Topics.
- On Back, Next, or Exit for the current Topic, each visible Milestone is
  classified as untouched (zero verdicts), partial (some verdicts), or complete
  (every gradeable Field has a verdict). Complete Milestones are saved through
  the Milestone progress endpoint; untouched Milestones need no write. If any
  Milestone is partial, one confirmation appears before leaving: Keep editing
  stays on the card with all in-memory state, while Discard saves complete
  Milestones, drops only partial ones, then leaves. With no partial Milestone,
  complete ones are saved and the learner leaves without a prompt. If any save
  fails, the learner stays on the card with the error treatment. A
  single-Milestone Topic follows the same rules with the pill row hidden.
  Advancing past the last Topic finishes the Run as before.

## Content validation, persist, and new CLIs

- Content YAML requires non-empty `milestones` under every Topic. Each Milestone
  requires `name` and `fields`, and `fields` requires all six explicit keys
  (`what`, `when`, `where`, `why`, `who`, `how`); a missing key is an error.
  Unwritten Fields are represented by explicit entries such as null, an empty
  mapping, or empty text. An object Field entry accepts optional `text` and
  `notApplicable`; only `notApplicable: true` hides a Field.
- Superset keys are allowed and ignored at every object level, including inside
  `fields` and individual field entries. Unknown extra keys never cause an error
  as long as all required keys are present and valid. Required keys and types,
  Section number uniqueness and range, Tour Alias rules, name bounds, and the
  six canonical Field keys remain validated. Validation reports every invalid
  path in one pass, and `tour:persist` and `tour:persist:validate` share the same
  validation unit.
- `tour:persist:validate --file <yaml>` is file-only: it takes no `--dev` or
  `--prod` flag, opens no database, and uses no network. It accepts only the
  required `--file` plus `--help` and rejects unknown arguments, including
  instance flags. On success it prints the Tour Alias and display name plus
  Section, Topic, Milestone, and authored/not-applicable/unwritten Field counts
  and exits zero; on failure it exits nonzero listing all invalid paths in one
  pass.
- `tour:persist` keeps its exactly-one-instance and explicit-file contract. It
  replaces only the named Tour's Sections, Topics, Milestones, Fields, and Sides,
  deletes absent content, resets only that Tour's Field States, and preserves
  other Tours, Accounts, invite attempts, Quizzes, and quiz progress. Content
  reports and persist summaries include Milestone counts. A confirmed persist
  clears the Tour's Admin-touched flag in the same transaction.
- `tour:progress:reset --dev|--prod` requires exactly one instance flag and
  accepts no Tour argument or file; unknown, missing, or doubled flags error. It
  deletes all Field States for all Tours and Accounts in the selected instance
  and preserves all Tours and content, Accounts, invite attempts, Quizzes, quiz
  progress, and Admin-touched flags. Dev never prompts. Prod prints exact
  destruction counts (Field States split learned/unlearned, affected Accounts,
  and affected Tours) and requires typing `prod` in an interactive terminal; a
  wrong answer, EOF, or non-interactive input aborts nonzero with nothing
  changed.
- Every successful admin save that changes Tour content (Section draft save,
  Topic reorder, Topic or Milestone edit) sets the Tour's `admin_touched` flag,
  even if the save is a no-op, matching the Admin-touched Quiz convention.
  Installation and learner activity never set it. `tour:persist` guards an
  Admin-touched Tour: an interactive TTY is required, the operator types the
  exact Tour Alias on both dev and prod, and prod additionally requires typing
  `prod` (in either order); a wrong value, EOF, or non-interactive input aborts
  nonzero with the database and flag untouched. Dev never prompts for a
  non-Admin-touched Tour; prod still requires typing `prod` as before.
- `tour:parse:sides` and `tour:parse:topics` are removed along with their root
  and API scripts, parse-only source, PDF dependencies, fixtures, tests, and
  documentation references. `quiz:parse:distractors` and the shared
  DeepSeek/error helpers it uses remain intact. Content is authored and validated
  against `docs/content-format.md` and installed with `db:init` and
  `tour:persist`.

## Admin UX and API

- Admin Section drafts replace Topic-level Fields with an ordered list of
  Milestones per Topic; each Milestone carries its id, name, and six Fields.
  Draft load, review, and save identify Topics and Milestones by id and refuse
  added, deleted, duplicated, reordered, or cross-Tour entities. Milestone order
  is not editable, and no admin Milestone create, delete, or reorder endpoint or
  control is added. Topic reorder remains unchanged.
- Topic detail shows the Topic name and the ordered Milestones breakdown, with
  each Milestone's name and the authored/not-applicable/unwritten state of its
  six Fields, plus a link to its deep-linkable nested editor route
  `/admin/tours/[alias]/topics/[id]/milestones/[milestoneId]`. That editor
  changes the Milestone name and six Fields with the existing explicit save and
  diff review.
- Diff review identifies changed Milestones. When changed Milestone content
  carries learner verdicts, Keep/Reset is scoped to those affected Milestones
  only; Reset deletes verdicts for only those Milestones across all Accounts in
  the same transaction. Section rename, Topic rename, Topic reorder,
  Milestone rename, and non-exposed Side changes do not trigger the progress
  prompt, but every successful save still sets the Tour's Admin-touched flag.
- Admin UI removes Side display from Section Topic lists and the Side selector
  from Topic detail while preserving stored Side values. The admin home Tours
  table shows an Admin-touched indicator. Hidden Tours remain listed, viewable,
  and editable.

## Supersessions and consequences

- **ADR 0003 is amended.** Save-time Keep/Reset is Milestone-scoped: Reset clears
  only the changed Milestones that carry verdicts, while Keep preserves all
  verdicts. Topic and Milestone renames, Section renames, and Topic reorder
  never prompt; Topics cannot be added or deleted, Milestones cannot be added,
  deleted, or reordered, and Side is no longer shown or edited in admin.
- **ADR 0005 is amended.** Fields and Field States now belong to a Milestone;
  the six fields of every Topic are the six Fields of each of its Milestones.
- **ADR 0007 is amended.** Content files carry the Milestone shape and tolerate
  superset keys (including legacy `group:`), Side is retained but deprecated
  without UI, admin Keep/Reset is Milestone-scoped, and
  `tour:persist:validate` plus `tour:progress:reset` join the CLI surface. The
  instance, prod-confirmation, no-startup-seeding and no-demo decisions stand.
- **ADR 0009 is amended.** The installation pipeline is deterministic over the
  Milestone Content shape; `tour:persist` tolerates superset keys, validates every
  invalid path in one pass, and resets only the named Tour's Milestone Field
  States. The PDF parse commands are retired; `tour:persist:validate` validates
  offline and `tour:progress:reset` clears all Field States for one instance.
- **ADR 0013 is amended.** Fields belong to Milestones, Topic detail shows the
  ordered Milestone breakdown and nested Milestone editor, Keep/Reset is
  Milestone-scoped, Side is removed from admin UI while stored values are
  preserved, there is no Milestone create/delete/reorder, and every successful
  Tour content save or Topic reorder sets the Tour-level Admin-touched flag.
  Hidden Tours stay editable.
- **ADR 0014 is amended.** Showable Tour now requires at least one Topic, a
  Milestone on every Topic, and at least one authored, applicable Milestone
  Field; Content files require the Milestone shape and tolerate superset keys;
  Fields and Field States are Milestone-owned; Side is deprecated; the learner
  Milestone progress endpoint and Topic selection modal replace the Topic flow;
  and admin editing is Milestone-scoped with no Milestone lifecycle controls.
- Consequences: learners study one meaningful period or event per card and can
  move between a Topic's Milestones without losing work; admins correct content
  at Milestone granularity without wiping sibling Milestones' progress; research
  snapshots with extra metadata can be validated and persisted; operators can
  check content offline without a database and reset all learner progress
  safely; and Side remains readable compatibility data without cluttering
  either app.
