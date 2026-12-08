# Quiz format

A Quiz is a named set of Questions on general history beyond the Tour, shared by
every learner. One YAML file per Quiz is the source of truth: the Quiz's name,
its numbered Questions and Slots, and — once generated — three Distractors per
Slot. `quiz:parse:distractors` authors missing distractors into that same file;
`quiz:persist` installs the file into one database. The two commands mirror the
parse/persist split of the Tour pipeline ([ADR 0009](adr/0009-four-step-tour-installation.md)).
Real quiz content stays in the gitignored `_local/` directory and is never
committed; the decision record is [ADR 0010](adr/0010-quiz-rating-blind-runs.md).

## Running the commands

```sh
# 1. Author missing distractors in place (file only; no database).
pnpm quiz:parse:distractors --file path/to/quiz.yaml

# 2. Install one Quiz into one database.
pnpm quiz:persist --dev|--prod --file path/to/quiz.yaml
```

`--file` is required and has no default. The parse step takes no instance flag
and never opens a database; the persist step targets exactly one instance.
`quiz:persist` requires an initialised database (`pnpm db:init --dev|--prod`)
and ignores Groups: Quizzes are global, not scoped by Group.

## The YAML shape

```yaml
name: Hong Kong General History
questions:
  - number: 1                 # integer, unique within the Quiz
    text: In what year was the Convention of Peking signed?
    answer: "1898"            # single-slot shorthand; no marker in the text
    distractors:              # written by quiz:parse:distractors
      - "1842"
      - "1860"
      - "1901"
  - number: 2
    text: "Hong Kong lies at {1} of China, with an area of {2} km²."
    slots:                    # one entry per marker, in marker order
      - answer: "the south"
        distractors:
          - "the north"
          - "the east"
          - "the west"
      - answer: "1,104"
        distractors:
          - "764"
          - "981"
          - "1,421"
```

### Quizzes

- `name` is required, non-empty after trimming. It is the Quiz's identity on
  persist: a file whose name matches a stored Quiz updates it; a new name
  creates a new Quiz, leaving the old one untouched.
- `questions` is required and non-empty. Their array order is irrelevant;
  Questions are shown in `number` order.

### Questions

- `number` is a positive integer, unique within the file. Persist matches
  Questions by it, so inserting or renumbering never shifts another Question's
  identity.
- `text` is required and non-empty. A single-slot Question's text carries no
  markers; a multi-slot Question's text carries each marker `{1}` … `{N}`
  exactly once, where `N` is the number of Slots.
- A Question carries exactly one of `answer` (single-slot shorthand) or `slots`
  (one or more Slots).
- `answer` is the correct option for the whole Question; it must be non-empty.

### Slots and Distractors

- `slots` is a non-empty array; entry `i` answers marker `{i}` in the text.
  Every `answer` is required and non-empty.
- `distractors` holds the wrong options offered beside an answer: at Question
  level for the shorthand, at Slot level for multi-slot Questions. A playable
  Quiz needs exactly three per Slot — four options total, one correct.
- Distractors must be non-empty, distinct from each other and from the correct
  answer (after trimming). Existing distractors are never rewritten by
  generation; only missing ones are added.
- A distractor must be plausible and realistic in the same units, format and
  precision as its answer — never an obvious throwaway. Numeric answers should
  get a natural spread around the true value, not even steps.

Unknown keys are refused anywhere in the file, so a typo, an unknown marker or
a malformed Slot is an error naming the offending path rather than a silent
default.

## What quiz:parse:distractors does

- Validates the whole file first and refuses to write anything if it is
  invalid. Requires `DEEPSEEK_API_KEY` (and optionally `DEEPSEEK_API_BASE`) in
  the root `.env`, like the Tour parse step.
- For every Question and every Slot with fewer than three Distractors, asks the
  model for only the missing ones. A fully generated file is skipped, so
  re-runs spend no model calls.
- Never rewrites an existing Distractor: hand-authored or previously generated
  options survive every rerun.
- Writes the file through a temporary file and atomic rename after each
  completed Question. A crash keeps every finished Question and loses at most
  the in-flight one.
- Never opens the database and takes no instance flag.

## What quiz:persist writes

Persist replaces one Quiz's content in one transaction:

1. The Quiz is upserted by `name`.
2. Stored Questions whose `number` is absent from the file are deleted with
   their Slots and Distractors.
3. The file's Questions are upserted by `number`; their Slots and Distractors
   are replaced from the file.
4. Every Blind Run and Feedback Run of that Quiz — replies included, for every
   learner — is deleted, and the Quiz's Rating is gone until a new Blind Run
   completes. Other Quizzes' content and progress are untouched.
5. Accounts, Group memberships and invite attempts are never touched.

Persist is deterministic: it calls no model and needs no network. The file is
the source of truth for the Quiz it names, so a confirmed persist overwrites
any manual database edits to that Quiz.

On prod, persist first shows the exact counts it will destroy — Questions
added, updated and deleted, and learners/runs/replies affected — and requires
the operator to type `prod`; any other answer or EOF aborts nonzero with nothing
written. Dev never prompts.

## Learner behaviour

The Quiz list shows every Quiz to every learner, with its name, its Rating as a
percentage (shown only when a Blind Run is complete; there is no stat line
otherwise), and two icon buttons whose labels stay neutral and whose progress
rings are blue:

- **Quiz Run** starts or resumes a Blind Run. It shows a circular progress ring
  when the run has at least one reply, and a play icon when there is no run or
  the last Blind Run is complete.
- **Learn** starts or resumes a Feedback Run. It is hidden unless the latest
  Blind Result has failures or a Feedback Run is in progress; its ring follows
  the same rule.

A **Blind Run** walks every Question in number order with no right/wrong
feedback. Per Question the learner picks one option for every Slot and presses
Next; replies stay changeable until the run completes. Next always targets the
next unanswered Question, so skipped Questions are revisited. On the last
unanswered Question the button reads Finish and asks for confirmation.
Interrupting is always safe — every reply is stored immediately and the run
resumes where it left off — but results and the Rating appear only once every
Question is answered. Starting a retry after a completed Blind Run replaces the
previous Blind Result once the retry's first reply is confirmed; until then
nothing changes. An existing Feedback Run survives a blind retry untouched; the
new Blind Run's completion is what deletes it.

The **Blind results** screen shows counts only — how many Questions were
answered right and how many failed — never which ones. With failures it offers
"Learn Failures" and Back; with none, Back only.

A **Feedback Run** practices the Questions failed in the latest Blind Result.
The flow is the same slot picking, but submitting shows the result: green when
every Slot is right, red/green per Slot otherwise, and Next advances. Replies
lock once submitted, and rewinding shows them read-only. Finish needs no
confirmation. Feedback replies are kept apart from every Blind Run and never
change the Rating; after a pass, Learn can start a fresh pass over the same
failed set. A completed Feedback Run's results screen shows that pass's counts
and Back. Completing a new Blind Run deletes all Feedback Runs for that Quiz.

There is no force-complete: leaving an unanswered run only interrupts it. There
is no flashcard-style self-grading on Questions.

## Warnings and errors

- Invalid YAML or a schema violation exits nonzero naming the file and the
  offending path; nothing is written.
- `quiz:persist` refuses a file where any Slot lacks exactly three
  Distractors, names the Question and Slot, and points at
  `quiz:parse:distractors`; nothing is written.
- A missing database makes `quiz:persist` exit nonzero and point at
  `pnpm db:init --dev|--prod`.
- A missing `DEEPSEEK_API_KEY` makes `quiz:parse:distractors` exit nonzero
  before any model call or write.
