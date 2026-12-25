# Admin UI

The admin app is a desktop web app for correcting Tour content, correcting Quiz
content, and monitoring Quiz progress. This spec records the entity screens,
edit rules, Quiz persist guard, and Quiz stats read model agreed in the December
2026 design session, plus the multi-Tour directory and Tour-scoped editor
contracts from [ADR 0014](adr/0014-tour-entity-and-group-removal.md) and the
Milestone editor, Side deprecation, and Admin-touched Tour contracts from
[ADR 0015](adr/0015-topic-milestones.md).
[ADR 0013](adr/0013-entity-first-admin-and-quiz-edit-guard.md) records the
entity-first and Quiz-guard decisions; this file holds the concrete rules. The
throwaway admin prototype is deferred to a separate session.

## General rules

- Every screen or modal transition is a separate URL and route. Browser Back,
  refresh, and deep links work as the normal step back. No screen or modal is
  only client-side state on another route.
- The home screen is a directory of primary entities. It shows minimal tables
  only: no counts, no edit forms, and no inline detail panels.
- Admin authorization is unchanged: every `/api/admin/*` capability stays
  enforced on the API, not by hiding a screen.
- The admin app does not create or delete Tours, Tour content, or Quiz content.
  It never renames a Tour or changes its Tour Alias; Tour installation owns
  lifecycle. Existing entities are read and edited only.
- Interactive UI keeps using the existing native HTML controls and
  typed-confirmation pattern. No new component library is adopted by this spec;
  the throwaway prototype, layout styling, and visual design details stay
  deferred.

## Routes

| Route | Screen |
| --- | --- |
| `/admin/` | Home directory: Tours, Quizzes, Learners |
| `/admin/tours/[alias]` | Tour detail and its Sections |
| `/admin/tours/[alias]/sections/[number]` | Section detail and its Topics |
| `/admin/tours/[alias]/topics/[id]` | Topic detail and its Milestones |
| `/admin/tours/[alias]/topics/[id]/milestones/[milestoneId]` | Milestone name and Field editor |
| `/admin/quizzes/[code]` | Quiz overview, Questions, learner stats rows |
| `/admin/quizzes/[code]/questions/[number]` | Question answer and Distractors editor |
| `/admin/quizzes/[code]/learners/[telegramId]` | One learner's Quiz stats detail |
| `/admin/learners/[telegramId]` | Learner summary as a modal route over the current screen |
| `/admin/people` | Existing People screen |

## Tour content

### Tour

Every installed Tour has a display name and a stable, case-sensitive Tour Alias.
Installation owns Tour lifecycle, so the admin app has no Tour create, rename,
alias-edit or delete UI or API. Admins see and edit every Tour, including hidden
Tours that learners cannot open yet.

### Admin-touched Tour

An Admin-touched Tour is a Tour whose content was saved or reordered through the
admin app: any successful Tour content save (a Section draft save, including a
Topic or Milestone edit or a no-op) or Topic reorder sets the Tour-level
`admin_touched` flag. Installation and learner activity never set it. The home
Tours table shows the indicator. `tour:persist` writes nothing over an
Admin-touched Tour until the operator types its exact Tour Alias in an
interactive terminal on dev and prod, plus `prod` on prod; a confirmed persist
clears the flag in the same transaction as the content replacement and progress
reset.

### Home tables

- **Tours**: display name, Tour Alias, and an Admin-touched indicator when the
  Tour was edited in the admin app. Every installed Tour is listed, including
  hidden Tours. Select the name to open Tour detail.
- **Quizzes**: display name, Quiz Code, and an Admin-touched indicator when
  the Quiz was edited in the admin app. Select the name to open Quiz detail.
- **Learners**: display name only. Every Account is listed. Select a learner to
  open the learner summary modal route.

No topic counts, field counts, status badges, completion counts, or ratings
appear on the home tables. They belong on detail screens.

### Tour detail

`/admin/tours/[alias]` shows the Tour's name and alias and lists its Sections in
number order. Selecting a Section opens Section detail under the same Tour.

### Section detail

- Main fields: Section number read-only, name editable.
- Section rename saves without a progress prompt (ADR 0003).
- Topics are listed in route order without Side. Drag reorder saves the new
  order immediately through `PUT /api/admin/tours/:alias/sections/:number/order`.
- Section draft loads, review, and saves carry each Topic's ordered Milestones
  with id, name, and six Fields. Drafts identify Topics and Milestones by id and
  refuse added, deleted, duplicated, reordered, or cross-Tour entities.
- Selecting a Topic opens Topic detail under the same Tour.
- There is no Add Topic control and no Delete Topic control.

### Topic detail

- Topic name is editable and saves without a progress prompt.
- The screen shows the ordered Milestone breakdown: each Milestone's name,
  each of its six Fields as authored, not applicable, or unwritten, and a link
  to its deep-linkable Milestone editor.
- There is no Milestone add, delete, or reorder control; Milestones arrive
  with Tour installation.
- Side is not shown or editable. Stored Side values are preserved by saves.
- Step back returns to Section detail.

### Milestone editor

- The deep-linkable nested route edits the Milestone name and all six Fields;
  each Field has its text and Marked not applicable state.
- Saving is explicit and keeps the existing diff review, which identifies
  changed Milestones. When changed Milestone content carries learner verdicts,
  the admin chooses Keep or Reset before anything is written (ADR 0003).
  Keep/Reset is scoped to only the changed Milestones that carry verdicts, and
  Reset deletes verdicts for those Milestones across all Accounts in the same
  transaction.
- Milestone rename, Topic rename, Section rename, and Topic reorder save
  without a progress prompt.
- Every successful Tour content save, including a no-op save, and every Topic
  reorder mark the Tour Admin-touched.
- There are always exactly six Fields. No Field, Milestone, Topic, or Section
  can be added or deleted, and Milestones cannot be reordered.

### Removed lifecycle and Side controls

The admin app has no Topic or Milestone create, delete, or (for Milestones)
reorder API routes or controls. Topics and Milestones arrive with Tour
installation; only Topic reorder remains. Side is removed from Section Topic
lists and Topic detail, and admin draft saves preserve stored Side values
without exposing them.

### People

The existing People screen and its API endpoints list every Account: Telegram
id, display name, number of Sections touched (counting a Section in each Tour
it belongs to), and admin grant/revoke.

## Quiz editing

### Editable fields

An admin can change only:

- the Quiz display name;
- each Slot's correct answer text, or the whole correct answer on a Slot-less
  Question;
- each Distractor text.

Everything else about a Question is read-only: its text and `{1}`…`{N}` markers,
its Slot count and positions, its number, and whether it is slotted or
Slot-less. Quiz Code is immutable.

There is no Quiz create/delete, no Question create/delete, no Question
renumbering, and no Slot add, remove, or reorder.

### Validation and save

- Answer and Distractor texts must be non-empty. A Distractor must differ from
  the correct answer and from the other two Distractors in its set.
- Quiz name saves from Quiz detail. Answer and Distractor texts save together
  per Question from the Question editor.
- Save has no pre-save diff or impact review. Every save from the admin UI sets
  the Quiz's Admin-touched flag.
- Changing an answer changes the Question's correct-answer structure, so that
  Question's replies reset: its Blind and Feedback replies and Don't know
  markers go, and its Options are rebuilt with fresh ids. This matches ADR 0011.
  Other Questions keep their replies.
- Changing a Distractor updates its Option row in place, keeping the Option id
  and every reply on the Question.
- Changing the Quiz name resets no replies.
- The save response reports how many replies reset. The UI shows a simple
  post-save notice; it does not show a field-by-field diff.

### Admin-touched Quiz

An Admin-touched Quiz is a Quiz with at least one admin save of its name, an
answer, or a Distractor. The flag is Quiz-level and is stored with the Quiz.
Learner activity never sets it. Admin UI shows the state on the Quiz list and
Quiz detail.

## Quiz persist guard

`quiz:persist` keeps its current role: bootstrap a Quiz from YAML, optionally
refine it by re-persist before any admin edit. The import checks only whether
the Quiz's Admin-touched flag exists; it does not compare content or offer
partial overwrite choices.

- When the flag is absent, persist behaves as today.
- When the flag is present, persist writes nothing until the operator confirms
  overall overwrite by typing the exact `quiz_code`. This confirmation applies
  on dev and prod. Prod still also requires typing `prod`. A wrong value, EOF,
  or a non-interactive input aborts nonzero and leaves the database and flag
  unchanged.
- After a confirmed persist succeeds, the database applies the whole file under
  the existing ADR 0011 Question matching and reply rules, and the flag clears
  in the same transaction.
- There are no force-persist tickboxes and no partial keep/overwrite options.
  A successful confirmed persist is an overall overwrite.

After an admin edit, the database is authoritative for that Quiz until a
confirmed persist. Unconfirmed re-persist attempts cannot overwrite the edit.
To change read-only Question text or structure, edit the YAML and run
`quiz:persist`, answering the confirmation.

## Quiz stats

All stats are derived on read. No Rating, progress snapshot, or attempt history
is stored. Only the latest relevant runs are visible.

### Quiz detail learner rows

Quiz detail lists every learner: every Account, including those who have not
started. Each row shows:

- learner display name;
- latest completed Blind Result: right, failed, total, and Rating;
- current open Blind Run: answered and total, or none;
- latest Feedback Run: right, wrong, total, or none.

Rating is the share of currently installed Questions answered right in the
latest completed Blind Result. A Question marked Don't know counts as failed.
Reset or newly added Questions count as unanswered, not failed.

### Learner Quiz stats detail

Selecting a learner on Quiz detail opens
`/admin/quizzes/[code]/learners/[telegramId]`. It shows three blocks.

1. **Latest completed Blind Result**: overall right, failed, total, Rating, and
   started/completed timestamps. Each current Question appears with its number
   and text, status (right, wrong, Don't know, or unanswered), the learner's
   chosen Option text(s), the correct answer(s), and right/wrong marks per Slot
   (or one whole-answer mark for a Slot-less Question).
2. **Current open Blind Run**: answered and total, started timestamp, and each
   Question as answered or unanswered with the learner's chosen Option text(s).
   It shows no right/wrong and no correct answers.
3. **Latest Feedback Run**: overall right, wrong, total, and timestamps. Each
   Question in the Feedback snapshot shows right, wrong, or unanswered, chosen
   Option text(s), correct answer(s), and per-Slot marks. Feedback results never
   change the Rating.

A Don't know Question has no chosen Option and counts as failed. No earlier
attempts are listed; the schema keeps at most one completed Blind Run and one
Feedback Run per learner and Quiz.

### Learner summary modal route

Selecting a learner on the home screen opens the separate route
`/admin/learners/[telegramId]`, presented as a modal over the current screen.
It lists every installed Quiz with its status (not started, open, completed),
Rating, and Feedback status. Selecting a Quiz row opens that learner's Quiz
stats detail. The summary shows no per-Question breakdown.

## Admin API surface

Every route needs the usual `requireAdmin` gate. Tour-scoped content routes
resolve the exact, case-sensitive Tour Alias and return 404 for unknown or
wrong-case aliases; hidden Tours are editable like any other. There are no Tour
create, update or delete routes, no cohort assignment or move routes, and the
old unkeyed `/api/admin/dashboard`, `/api/admin/sections/*` and
`/api/admin/topics/*` routes are retired. Admin session, people, learner and
Quiz payloads carry no obsolete cohort fields.

- `GET /api/admin/tours` for every installed Tour, including hidden Tours, with
  display name, Tour Alias, and Admin-touched state.
- `GET /api/admin/tours/:alias` for one Tour's name, alias and Section
  summaries, and `GET /api/admin/tours/:alias/sections` for the Section
  summaries alone.
- `GET /api/admin/tours/:alias/sections/:number` and
  `GET /api/admin/tours/:alias/topics/:topicId` for the Section and Topic
  editors; drafts carry each Topic's ordered Milestones with id, name, and six
  Fields, identify every Topic and Milestone by id, and expose no Side. The
  Topic detail route links to the nested Milestone editor route
  `/admin/tours/[alias]/topics/[id]/milestones/[milestoneId]`.
- `POST /api/admin/tours/:alias/sections/:number/review`,
  `PUT /api/admin/tours/:alias/sections/:number`, and
  `PUT /api/admin/tours/:alias/sections/:number/order` for review, save with
  Milestone-scoped Keep/Reset, and immediate Topic reorder. Review and save
  refuse added, deleted, duplicated, reordered, or cross-Tour entities. There
  are no Milestone create, delete, or reorder routes. Every successful content
  save or Topic reorder, including a no-op save, marks the Tour Admin-touched.
- `GET /api/admin/quizzes` and `GET /api/admin/quizzes/:code` for the Quiz list,
  Quiz overview, Question list, and learner stats rows.
- `GET /api/admin/quizzes/:code/questions/:number` for the Question editor.
- `PUT /api/admin/quizzes/:code` for Quiz name.
- `PUT /api/admin/quizzes/:code/questions/:number` for answers and Distractors.
- `GET /api/admin/quizzes/:code/learners/:telegramId` for one learner's Quiz
  stats detail.
- `GET /api/admin/learners` and `GET /api/admin/learners/:telegramId` for the
  home Learners table and learner summary modal.
- `GET /api/admin/people` and `PUT /api/admin/accounts/:telegramId/admin` for
  People and admin grants.

## Data model changes

- Add a `tours` table with a unique case-sensitive Tour Alias and display name;
  Sections belong to one Tour with number uniqueness per Tour, and Topics and
  their ordered Milestones are Tour-scoped through them. Milestones own the six
  Fields and the Field States (database triggers keep exactly six Fields per
  Milestone). Hidden Tours stay stored and editable.
- Side remains stored on a Topic as deprecated compatibility metadata; admin
  draft saves preserve stored Side values while neither showing nor editing
  them.
- Remove the obsolete cohort schema and fields; onboarding is invite-only and
  every Account appears in admin rosters.
- Add a boolean `admin_touched` flag to `quizzes`, default false. Any admin save
  sets it; a confirmed `quiz:persist` clears it in the same transaction.
- Add a boolean `admin_touched` flag to `tours`, default false. Any successful
  admin Tour content save or Topic reorder sets it, even when the save is a
  no-op; installation and learner activity never set it, and a confirmed
  `tour:persist` clears it in the same transaction.
- No new stats or history tables. Stats derive from existing Blind Run,
  Feedback Run, reply, Slot, and Option rows.

## Out of scope

- The throwaway admin prototype and UI styling.
- Adopting a UI component library; existing native controls stay.
- Creating, renaming, changing the alias of, or deleting Tours; creating or
  deleting Sections, Topics, Milestones, Fields, Quizzes, or Questions;
  reordering Milestones.
- Picking specific Tour Sections before starting Learn new or Repeat gaps.
- Editing Question text, markers, Slot structure, or Question numbers.
- Attempt history or aggregate across-learner question counts.
- Granting admin rights outside the existing People screen.
