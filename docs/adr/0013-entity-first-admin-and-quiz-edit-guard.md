# Admin UI is entity-first on routes; admin-edited Quizzes guard against plain YAML persist

_Amended by [ADR 0014](0014-tour-entity-and-group-removal.md): the entity-first
admin routes, Quiz editor and Admin-touched guard, Keep/Reset, no Topic
create/delete and installation lifecycle ownership stand. Tours are now
first-class: the admin home lists Tours, Quizzes and Learners; Section and
Topic screens and APIs are nested under `/admin/tours/[alias]` and
`/api/admin/tours/:alias`; every installed Tour including hidden ones is
editable; there is no Tour create, rename, alias-edit or delete; and all Group
UI, fields, cohort routes and Group moves are removed from admin screens, API
payloads and Quiz rosters. The prior rejection of a Tour entity noted below is
reversed, and the Group references below are superseded._

_Amended by [ADR 0015](0015-topic-milestones.md): Fields and Field States belong
to Milestones owned by Topics. Topic detail shows the ordered Milestone
breakdown and links to the deep-linkable nested Milestone editor at
`/admin/tours/[alias]/topics/[id]/milestones/[milestoneId]`; Section drafts and
saves carry each Topic's ordered Milestones by id and refuse added, deleted,
duplicated, reordered, or cross-Tour entities. Keep/Reset is scoped to the
changed Milestones that carry verdicts, with Reset clearing only those
Milestones across all Accounts in the same transaction; Milestone, Topic, and
Section renames and Topic reorder do not prompt. There is no Milestone create,
delete, or reorder endpoint or control. Side is removed from Section Topic
lists and Topic detail while stored Side values are preserved; every successful
Tour content save or Topic reorder, including a no-op save, sets the Tour-level
Admin-touched flag; and hidden Tours remain listed and editable. The Topic
Field ownership, Side, Keep/Reset, and Milestone lifecycle statements below are
superseded._

The admin app was one page that mixed summary tables, an inline Section editor,
the cohort map, and People into one screen. Quiz content had no admin surface at all. Admins could not correct a Quiz name, answer, or Distractor without editing YAML and re-running `quiz:persist`. This ADR makes the admin app an entity-first directory with a route per screen or modal transition, adds a narrow Quiz editor, and protects those edits from a plain `quiz:persist`. The admin app edits installed content only: it never creates or deletes Tour content or Quiz content. Content installation keeps lifecycle ownership. ADR 0009's rejection of a Tour entity stays; there is no Tour table or screen, and the home Sections table is the Tour. People stays unchanged, so ADR 0006 stays. ADR 0003's Topic save-time Keep/Reset choice stays. This ADR amends ADR 0010 and ADR 0011's file-is-truth rule for Quizzes after an admin edit.

The home screen shows only primary entity tables with no counts and no forms: Sections (number, name, group select), Quizzes (name, Quiz Code, admin-touched indicator), and Learners (name, Group). Selecting an entity opens its own route: Section detail (`/admin/sections/[number]`), Topic detail (`/admin/topics/[id]`), Quiz detail (`/admin/quizzes/[code]`), Question editor (`/admin/quizzes/[code]/questions/[number]`), learner Quiz stats detail (`/admin/quizzes/[code]/learners/[telegramId]`), and the learner summary modal route (`/admin/learners/[telegramId]`). Browser Back is the normal step back. Every screen or modal transition is a separate URL, deep-linkable and refreshable, rather than client-side state on another route. Sections keep name, group select, Topic drill-down, and immediate drag reorder. Topics keep name, Side, six Fields, explicit save, diff review, and Keep/Reset when changed content carries verdicts. Add and delete Topic leave the UI and the API: `POST /api/admin/sections/:number/topics`, `DELETE /api/admin/topics/:topicId`, and the `appendTopic` and `deleteTopic` service functions go. Fields stay exactly six. People keeps group moves and admin grants.

The Quiz editor can change only the Quiz display name, each Slot's correct answer text (or a Slot-less Question's whole answer), and each Distractor text. Question text and its `{1}`…`{N}` markers, Slot shape, Question number, and Quiz Code stay read-only. There is no Quiz or Question create, delete, or renumber. Every admin save is always allowed after text validation, has no pre-save diff or impact review, and sets a Quiz-level `admin_touched` flag. An answer change resets that Question's Blind and Feedback replies and Don't know markers and rebuilds its Options, matching ADR 0011's structural reset; a Distractor change updates its Option in place and keeps replies; a name change resets no replies. The save response reports reset counts for a simple post-save notice. This was chosen over structure editing and partial Slot carry-over because Question number and correct-answer structure are the identity boundaries replies attach to.

`quiz:persist` remains the bootstrap and refinement tool. When a Quiz's `admin_touched` flag is absent, persist behaves as before. When the flag exists, persist checks only its existence: it writes nothing until the operator types the exact `quiz_code`, on dev and prod; prod still also requires typing `prod`. A wrong value, EOF, or non-interactive input aborts nonzero with the database and flag unchanged. A confirmed persist applies the whole file under ADR 0011's matching rules in one transaction and clears the flag. There are no partial keep/overwrite tickboxes and no content diff for the guard. This was chosen over tracking per-Question or per-field dirty state, over writing admin values back into YAML, and over checkboxes for name, question texts, and replies: after an admin edit the database is authoritative, and the only safe question persist asks is whether to overwrite it. Rejected alternatives include adding a Tour row (ignored by the learner side), removing the People screen and its admin tools (the existing tools stay), creating/deleting Quizzes or Questions from admin (installation owns lifecycle), and exposing attempt history (the schema keeps one completed Blind Run and one Feedback Run per learner and Quiz).

Quiz monitoring is quiz-first and read-only. Quiz detail lists every grouped learner, including not-started learners, with Group, latest completed Blind Result counters and Rating, open Blind Run answered count, and latest Feedback Run counters. One learner's Quiz stats detail shows three blocks: latest completed Blind Result, current open Blind Run, and latest Feedback Run. Completed runs list every Question with right, wrong, Don't know, or unanswered status, chosen Option(s), correct answer(s), per-Slot marks, and timestamps. The open run shows answered/unanswered progress and chosen Options but no right/wrong. Feedback keeps its own replies and never changes Rating. No history is shown because none is stored; Rating remains derived on read over currently installed Questions. The home Learners table opens a learner summary modal route listing every Quiz's status, Rating, and Feedback status, with links into the one-learner Quiz stats detail. Stats need no new tables; only the `quizzes.admin_touched` boolean is added.

Consequences: Question text and structure can only change through YAML and a confirmed `quiz:persist`, which overwrites the admin-touched Quiz after confirmation. The home directory loses summary counts; they live on detail screens. Admin save no longer previews which replies reset, only reports the result. `docs/admin-ui.md` holds the concrete screen, route, API, stats, and validation rules.
