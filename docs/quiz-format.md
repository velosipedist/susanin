# Quiz format

A Quiz is a named set of Questions on general history beyond the Tour, shared by
every learner. One YAML file per Quiz is the source of truth for installation
and refinement: its stable `quiz_code`, display name, numbered Questions, their
Slots (when present), and — once generated — three Distractors per Slot or per
Slot-less Question.
`quiz:parse:distractors` authors missing distractors into that same file;
`quiz:persist` installs the file into one database. The two commands mirror the
parse/persist split of the Tour pipeline ([ADR 0009](adr/0009-four-step-tour-installation.md)).
[ADR 0013](adr/0013-entity-first-admin-and-quiz-edit-guard.md) amends that
file-is-truth rule for Quizzes edited in the admin app: after an admin edit, the
database is authoritative for that Admin-touched Quiz until a confirmed
`quiz:persist` overwrites it. Real quiz content stays in the gitignored `_local/`
directory and is never committed; the decision records are
[ADR 0010](adr/0010-quiz-rating-blind-runs.md),
[ADR 0011](adr/0011-quiz-persist-keeps-progress.md) for progress-preserving
re-persists, [ADR 0012](adr/0012-quiz-dont-know-resolution.md) for Don't know,
[ADR 0013](adr/0013-entity-first-admin-and-quiz-edit-guard.md) for the
Admin-touched Quiz guard, and
[ADR 0014](adr/0014-tour-entity-and-group-removal.md) for the multi-Tour model;
Quizzes remain global and independent of Tours and Tour visibility.

## Running the commands

```sh
# 1. Author missing distractors in place (file only; no database).
pnpm quiz:parse:distractors --file path/to/quiz.yaml

# 2. Install one Quiz into one database.
pnpm quiz:persist --dev|--prod --file path/to/quiz.yaml
```

`--file` is required and has no default. The parse step takes no instance flag
and never opens a database; the persist step targets exactly one instance.
`quiz:persist` requires an initialised database (`pnpm db:init --dev|--prod`).
Quizzes are global: they are independent of Tours and their Showable status,
and every learner can open every Quiz.

## The YAML shape

See [spec file](./import-shape-quiz.yaml).

### Quizzes

- `quiz_code` is required, unique across installed Quizzes, and URL-safe:
  lowercase ASCII letters, digits and single hyphens, 2–64 characters, starting
  and ending alphanumeric. It is the Quiz's identity for import/persist, API
  paths and learner routes. The YAML filename is irrelevant.
- `name` is required, non-empty display copy. It is not the identity: changing
  the name updates the same Quiz; changing `quiz_code` creates a different Quiz
  and leaves the old one untouched. Display names need not be unique.
- `questions` is required and non-empty. Their array order is irrelevant;
  Questions are shown in `number` order.

### Questions

- `number` is a positive integer, unique within the file. Persist matches
  Questions by it, so inserting or renumbering never shifts another Question's
  identity.
- `text` is required and non-empty. A single-slot Question's text carries no
  markers; a multi-slot Question's text carries each marker `{1}` … `{N}`
  exactly once, where `N` is the number of Slots. A Slot-less `choice` Question's
  text carries no markers.
- A single-slot shorthand still has one Slot even without a marker; the run
  screen places that blank after the Question. A `choice` Question has no Slot
  and shows no blank.
- A Question carries exactly one of `answer` (single-slot shorthand), `slots`
  (one or more Slots), or `choice` (no Slots, one whole-answer choice).
- `answer` is the correct option for the whole Question; it must be non-empty.
  For `choice`, `choice.answer` is the correct whole answer.

### Slots, Choices and Distractors

- `slots` is a non-empty array; entry `i` answers marker `{i}` in the text.
  Every `answer` is required and non-empty.
- `choice` is a mapping with `answer`, `distractors`, and optional
  `multi_item`; it creates four whole-answer Options with no Slots. The Question
  text has no markers.
- `multi_item` is a boolean generation hint on a `choice`, default `false`. When
  `true`, the correct answer and each Distractor are multi-item lists; generation
  must keep that multi-item form (dropping or adding an item), not switch to
  single values. The flag does not parse or validate list separators and is not
  persisted; runtime treats the Options as text.
- `distractors` holds the wrong options offered beside an answer: at Question
  level for the shorthand and for `choice`, at Slot level for multi-slot
  Questions. A playable Quiz needs exactly three per Slot or per `choice` —
  four options total, one correct.
- Distractors must be non-empty, distinct from each other and from the correct
  answer (after trimming). Existing distractors are never rewritten by
  generation; only missing ones are added.
- A distractor must be plausible and realistic in the same units, format and
  precision as its answer — never an obvious throwaway. Numeric answers should
  get a natural spread around the true value, not even steps.
- A `choice` distractor is a near-miss whole answer in the same structure and
  format as the correct answer. For a list answer, drop part of the list or add
  a plausible but wrong part; for a single-value answer, use the same units and
  precision with a natural spread. It must never be accidentally correct.
- A `choice` Question with any marker in its text is invalid; a slotted Question
  with a missing or duplicate marker is invalid. Unknown keys are refused.

Unknown keys are refused anywhere in the file, so a typo, an unknown marker or a
malformed Slot is an error naming the offending path rather than a silent
default.

## What quiz:parse:distractors does

- Validates the whole file first and refuses to write anything if it is
  invalid. Requires `DEEPSEEK_API_KEY` (and optionally `DEEPSEEK_API_BASE`) in
  the root `.env`, like the Tour parse step.
- For every Question with a question-level option set (the `answer` shorthand or
  `choice`) and every Slot with fewer than three Distractors, asks the model for
  only the missing ones. A fully generated file is skipped, so re-runs spend no
  model calls.
- For a `choice`, generation produces whole-answer near-miss Options, not values
  to fill. Match the correct answer's structure and format: for a list answer,
  drop or add a part; for a single-value answer, use the same units and
  precision with a natural spread. When `multi_item: true`, the correct answer
  and every generated Distractor must remain multi-item lists; when omitted or
  `false`, generate single-value Options.
- Never rewrites an existing Distractor: hand-authored or previously generated
  options survive every rerun.
- Writes the file through a temporary file and atomic rename after each
  completed Question. A crash keeps every finished Question and loses at most
  the in-flight one.
- Never opens the database and takes no instance flag.

## What quiz:persist writes

Persist updates one Quiz's content in one transaction, matching Questions by
their stable `number`:

1. The Quiz is upserted by `quiz_code`; its display `name` is replaced from the
   file. A different code creates a new Quiz and leaves the old one untouched.
2. A stored Question is kept when its stored shape is well formed, its Slot
   count and positions match the file, and every correct answer is unchanged.
   Its Question text and Distractor texts are updated in place; its correct
   Option row, every Option id, its Slots and all Blind and Feedback replies
   survive. Distractors are matched by text, with any remaining rows absorbing
   new texts, so stored positions need no reordering.
3. A Question whose correct answer, Slot count or position, or slotted/Slot-less
   shape changed — or whose stored Option data is malformed — is reset as a
   whole: its Slots, Options and every Blind and Feedback reply go, and fresh
   deterministic Options are written. Every Slot of that Question resets
   together.
4. Questions whose `number` is absent from the file are deleted with their
   Slots, Options, replies and Feedback snapshot rows. Added Questions receive
   fresh deterministic Options and have no replies.
5. Blind Runs and Feedback Runs survive. An incomplete Blind Run keeps its
   surviving replies and Don't know markers; a completed Blind Run stays
   completed and its Rating is derived over the currently installed Questions,
   with reset and added Questions counted as unanswered. A Don't know marker is
   a reply: text and Distractor edits keep it on a kept Question, while a reset
   or removed Question loses it. Feedback Runs keep unaffected failed Questions
   and replies; reset or removed Questions leave their snapshot, and a Feedback
   Run whose snapshot becomes empty is deleted.
6. A completed Blind Run that no longer covers every current Question gets a
   continuation open Blind Run, seeded with the completed run's surviving
   replies and Don't know markers, when the Account has no open Blind Run. An
   existing open run, including an empty Start-over run, is never seeded, merged
   or replaced. The completed result stays until the continuation's first
   reply.
7. Other Quizzes' content and progress, Accounts, invite attempts, and Tours
   with their content and progress are never touched.

A Question's number is its identity: renumbering a Question makes it new content
at the new number rather than a content match. Text-only and Distractor-only
edits keep progress because only the correct-answer structure decides a reset.
Fresh installs and reset Questions get a new deterministic stored Option order;
unchanged Questions keep that order and their Option ids. Stored order is an
internal storage detail: the app shuffles display order on every entrance.
Persist is deterministic: it calls no model and needs no network. The file is
the source of truth for the Quiz whose `quiz_code` it contains, so a confirmed
persist overwrites any manual database edits to that Quiz's content.

An Admin-touched Quiz is guarded by its `admin_touched` flag set by the admin
app. When the flag is absent, persist behaves exactly as before. When the flag is
present, persist writes nothing until the operator types the exact `quiz_code`
in an interactive terminal, on both dev and prod. On prod, the existing summary
and typed `prod` confirmation still also apply; both confirmations must pass
before any write. A wrong value, EOF, or non-interactive stdin aborts nonzero
with the database, runs, replies, and `admin_touched` flag unchanged. A confirmed
persist applies the whole file under the ADR 0011 matching and reply rules in one
transaction and clears `admin_touched` in that same transaction. There are no
partial keep/overwrite options or force-persist tickboxes.

On prod, an unflagged Quiz first shows exact counts of Questions kept (including
how many were edited), reset, added and removed, plus replies kept and reset,
learners losing a reply, continuation open runs created, completed results left
with missing answers, and Feedback Runs pruned or removed. It then requires the
operator to type `prod`; any other answer or EOF aborts nonzero with nothing
written. Dev never prompts for an unflagged Quiz.

## Learner behaviour

Every Quiz is addressed by its `quiz_code` in learner routes; the Quiz list shows its display
`name`. The list shows every Quiz to every learner, with its name, its Rating as a
percentage (shown only when a Blind Run is complete; there is no stat line
otherwise), and two icon buttons whose labels stay neutral and whose progress
rings are blue:

- **Quiz Run** starts or resumes a Blind Run. It shows a circular progress ring
  when the run has at least one reply or Don't know marker, and a play icon when
  there is no run or the last Blind Run is complete.
- **Learn** starts or resumes a Feedback Run. It is hidden unless the latest
  Blind Result has failures or a Feedback Run is in progress; its ring follows
  the same rule.

In the list summary a Don't know marker counts as an answered, failed Question.
An open run holding only markers is still the current run and shows incomplete;
its markers count toward the answered total and progress ring, and a completed
result whose only failures are markers still offers Learn. The Rating counts a
marker as wrong, never as right.

On every entrance to either run mode — a **Blind Run** (Quiz Run) or a
**Feedback Run** (Learn) — the app shuffles each Question's whole-answer
Options and each Slot's Options independently. A new run, a resumed run,
reopening the run from the Quiz list and **Start over** all count as entrances.
Within an entrance the order stays fixed: moving between Questions, using Back
or Don't know, saving a reply, retrying a failed save and revealing a Feedback
result never regenerate it. A–D labels follow the displayed order, and replies
are matched by Option id, so a saved choice stays selected at its shuffled
position. Shuffling is presentation-only: stored Option order, API payload
order and grading stay unchanged.

A **Blind Run** walks every Question in number order with no right/wrong
feedback. A slotted Question needs one Option for every Slot; a Slot-less
Question needs one whole-answer Option. Within a multi-Slot Question, choosing an
Option auto-advances focus to the next unfilled blank, and Next is never
disabled: while blanks remain it moves focus to the next unfilled blank; once all
blanks are filled it navigates. A Slot-less Question has no slot-focus step;
Next stays disabled until its one Option is chosen, then navigates normally.

Every Question's bottom nav also offers **Don't know** in place of Skip. It is a
reply, not navigation: it resolves the Question as a deliberate failure without
choosing an Option, discards any partial Slot picks, and advances to the next
unresolved Question; on the last unresolved Question it opens the Finish
confirmation. A marked Question shows the button pressed, with no extra hint.
Choosing an Option unpresses it, and pressing Don't know again clears the local
picks and advances. A complete answer chosen after the marker replaces it when
committed by Next, Back or leaving, and is then graded normally. The marker is
stored immediately, so an interrupted run resumes with it intact; pressing Don't
know when the Question is already marked keeps the same marker.

Next always targets the next unresolved Question, so unanswered Questions are
revisited. Once the last unresolved Question is answered or marked, the button
reads Finish and asks for confirmation. Interrupting is always safe — every
reply is stored immediately and the run resumes where it left off — but results
and the Rating appear only once every Question is answered or marked. Starting a
retry after a completed Blind Run replaces the previous Blind Result once the
retry's first reply is confirmed; until then nothing changes. An existing
Feedback Run survives a blind retry untouched; the new Blind Run's completion is
what deletes it.

A content re-persist keeps progress for Questions whose correct-answer structure
did not change. Text and Distractor edits leave replies in place; a changed
correct answer, Slot shape or removed Question drops those replies. An
interrupted run resumes with its surviving replies, and a completed Blind Run
stays completed.
Its Rating is recalculated over the currently installed Questions, so reset or
added Questions count as unanswered rather than as failures. If the completed
result no longer covers every current Question and the learner has no open Blind
Run, persist seeds a continuation open Blind Run with the surviving replies.
Quiz Run opens that continuation; answering the missing Questions and finishing
replaces the old completed result and Rating. An existing open run, including
an empty Start-over run, is left untouched and never seeded.

The **Blind results** screen shows counts only — how many Questions were
answered right and how many failed — never which ones. A Question marked Don't
know counts as failed, with no separate category. With failures it offers
"Learn Failures" and Back; with none, Back only.

A **Feedback Run** practices the Questions failed in the latest Blind Result,
including Questions marked Don't know. A slotted Question uses the same
blank-filling flow; a Slot-less Question shows
its four whole-answer Options and submits one choice. Submitting reveals the
result: green when every Slot is right, red/green per Slot otherwise; for a
Slot-less Question the single answer is green or red and the correct whole answer
is shown when wrong. The Options sheet never hides a Question's Options: tapping
a blank after submitting shows that blank's Options with its right answer green
and a wrong reply red. Next advances, so the learner sees each result before the
next Question. Replies lock once submitted, and rewinding shows them read-only.
Finish needs no confirmation. Feedback replies are kept apart from every Blind
Run and never change the Rating; after a pass, Learn can start a fresh pass over
the same failed set. A completed Feedback Run's results screen shows that pass's
counts and Back. Completing a new Blind Run deletes all Feedback Runs for that
Quiz.

There is no force-complete: leaving an unanswered run only interrupts it. There
is no flashcard-style self-grading on Questions.

## Warnings and errors

- Invalid YAML or a schema violation exits nonzero naming the file and the
  offending path; nothing is written.
- A missing or malformed `quiz_code` is a schema error naming `quiz_code`;
  nothing is written. A code that matches an installed Quiz is the upsert path,
  not an error.
- `quiz:persist` refuses a file where any Slot or `choice` lacks exactly three
  Distractors, names the Question and the Slot or `choice`, and points at
  `quiz:parse:distractors`; nothing is written.
- A `choice` Question with a marker in its text, or a slotted Question whose
  markers and Slots disagree, is invalid and names the offending path.
- A non-boolean `choice.multi_item` is a schema error naming the offending path;
  the flag is a generation hint and is not stored.
- A missing database makes `quiz:persist` exit nonzero and point at
  `pnpm db:init --dev|--prod`.
- `quiz:persist` on an Admin-touched Quiz exits nonzero and writes nothing when
  the exact `quiz_code` confirmation is wrong, on EOF, or when stdin is not an
  interactive terminal; on prod a wrong or missing `prod` also aborts. The
  database, runs, replies, and the `admin_touched` flag stay unchanged.
- A missing `DEEPSEEK_API_KEY` makes `quiz:parse:distractors` exit nonzero
  before any model call or write.
