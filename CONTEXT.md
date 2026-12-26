# Susanin

A study tool for a small number of candidate Hong Kong tour guides: each learner drills the facts of Tours until they can recall them, while the Tours' content itself is shared and corrected by admins.

## Language

**Tour**:
A named itinerary under study, made of numbered Sections. More than one Tour may exist; each has a unique Tour Alias as its identity, and its display name is copy.
_Avoid_: route, program, course, curriculum

**Tour Alias**:
A stable, case-sensitive alias unique across the instance, used as the Tour's identity at import, in API paths and in learner routes. It is 2–64 ASCII letters, digits and single internal hyphens, starting and ending alphanumeric; `HARTCO-2026` and `hartco-2026` are distinct. The display name may change without changing identity.
_Avoid_: id, code, slug, key

**Admin-touched Tour**:
A Tour whose content has been changed through the admin app after installation. The database is authoritative for it, and re-importing its YAML requires confirmation.
_Avoid_: edited tour, dirty tour, locked tour, overridden tour

**Showable Tour**:
A Tour with at least one Topic, every Topic containing at least one Milestone, and at least one authored, applicable Milestone Field. Only Showable Tours are listed or open in the learner app; a hidden Tour stays stored with its progress.
_Avoid_: visible tour, active tour, complete tour

**Syllabus**:
The table document that assigns each section's required items to the passengers' left, the supplementary column, or the passengers' right. It is the only source of a topic's side.
_Avoid_: table, plan, outline

**Sides cache**:
The hand-editable record of which side the Syllabus assigns to each of its items. It is the only source of a topic's side; a Content file's sides are derived from it.
_Avoid_: syllabus cache, sides table

**Brief**:
The detailed commentary document: prose entries, one per heading, carrying the facts and figures a guide says at that point.
_Avoid_: script, description, notes

**Content file**:
The single document that defines one Tour's identity (`tour_alias` and `name`), Sections, Topics, Sides, and Fields. It is the durable record of authored Fields and the source from which a Tour's content is installed.
_Avoid_: export, seed file, fixture

**Section**:
A numbered block of one Tour with a name and an ordered list of Topics. It is the unit a learner selects, trains, and sees progress for.
_Avoid_: chapter, lesson, deck

**Topic**:
One item of a section's commentary, at a fixed position in the route's order — a place, building, monument, event, or person. It is made of an ordered list of Milestones and is the unit a learner navigates between with Back and Next.
_Avoid_: object, item, card, POI, entry, heading

**Milestone**:
A named, ordered period or event within a Topic, carrying its own six Fields. It is the unit a learner grades and sees progress for.
_Avoid_: period, stage, phase, event, block, question set

**Side**:
Deprecated: which column of the syllabus a Topic belonged to — passengers' left, supplementary, or passengers' right. It stays stored on the Topic and in Content files for compatibility, is never graded, and is no longer shown or edited in the learner or admin UI.
_Avoid_: direction, position, column

**Field**:
One of the six prompts a Milestone is answered by: What, When, Where, Why, Who, How. When a Topic is a person, Who describes the person, not the author, builder, or owner of a place.
_Avoid_: sub-card, point, sub-item, question, detail

**Marked not applicable**:
A field an admin has declared permanently unaskable for its topic — directly, or through the extraction tooling acting on the admin's behalf — as opposed to one still waiting to be written. It is hidden from learners and excluded from progress and stats.
_Avoid_: empty, missing, N/A (as a value), placeholder

**Field State**:
A learner's most recent graded verdict on one Milestone Field — Untouched, Learned ("I Remember"), or Unlearned ("I Forgot"). Revealing a Field never changes its state; a whole Milestone's verdicts are written together or not at all.
_Avoid_: mastery, score, confidence, progress status

**Run**:
One pass through a set of sections, section by section in number order, showing each selected Topic's Milestones until the set is exhausted or the learner leaves. Entered from Learn New, Repeat Unlearned, or a single section. A Run cannot be resumed: leaving ends it, and only its Field States survive.
_Avoid_: session, drill, lesson

**Quiz**:
A named set of Questions on general history beyond the Tours' sections, shared by every learner. Every Quiz has a unique Quiz Code used as its identity; its name is display copy.
_Avoid_: test, exam, deck

**Quiz Code**:
A stable, URL-safe alias unique across the instance, used as the Quiz's identity at import, in API paths and in learner routes. The display name may change without changing identity.
_Avoid_: id, slug, key

**Admin-touched Quiz**:
A Quiz whose display name, answer or Distractor content has been changed through the admin app after installation. The database is authoritative for it, and re-importing its YAML requires confirmation.
_Avoid_: edited quiz, dirty quiz, locked quiz, overridden quiz

**Question**:
One item of a Quiz: a text with zero or more Slots to fill. A Question with Slots carries a correct answer and three Distractors per Slot; a Slot-less Question carries four whole-answer Options instead. Its number is its identity across persists: text and Distractor edits keep its replies, while a changed correct answer or Slot shape resets them.
_Avoid_: item, card, field

**Slot**:
A blank in a Question's text with its own correct answer and three Distractors; the learner fills it by choosing one of four Options. A Question may have no Slots; then the answer is chosen directly and nothing is blanked.
_Avoid_: blank, gap, field

**Slot-less Question**:
A Question with no blanks: the learner picks one of four whole-answer Options, where the three wrong Options are near-miss answers — lists that drop a step or add a plausible but wrong part, or single values in the same units and format.
_Avoid_: essay, free-text question, open answer

**Option**:
One of the four choices offered for a Slot or a Slot-less Question. Exactly one is correct; the other three are Distractors. An Option keeps its id when its text or a Distractor's text is edited, so replies stay attached to the same choice; only resetting its Question replaces the Option set. Display order is shuffled for each entrance, is presentation-only, and is never graded.
_Avoid_: answer choice, selection

**Distractor**:
A wrong Option offered beside a Slot's correct answer or a Slot-less Question's correct whole answer — plausible and realistic, in the same units and format, never accidentally correct.
_Avoid_: wrong answer, decoy, fake option

**Blind Run**:
A learner's attempt to answer or mark Don't know on every Question of one Quiz without any right/wrong feedback, kept so it can be interrupted and continued where it left off. Only a completed Blind Run counts; starting a retry replaces the previous attempt once the retry's first reply is confirmed. A content update keeps surviving replies, and a completed Blind Run stays completed; when it no longer covers every current Question and the learner has no open run, persist seeds a continuation Blind Run with the surviving replies.
_Avoid_: test, exam, session, blind stage

**Quiz Run**:
The learner-visible button copy for a Blind Run; it is not a separate kind of run.
_Avoid_: quiz attempt, quiz session

**Don't know**:
A learner's explicit refusal to guess on a Blind Run Question. It resolves the Question without choosing an Option, counts as failed in the Blind Result and as not-right in the Rating, and places the Question in the Feedback Run. It is a reply, not navigation: it can be replaced by an answer until the Blind Run finishes.
_Avoid_: skip, defer, unsure

**Blind Result**:
The outcome of a completed Blind Run: the Questions answered right and the Questions failed. A Question marked Don't know is failed. It is the only source of the Quiz's Rating, and its failed Questions are the starting point for Feedback Runs.
_Avoid_: score, stage 1 result

**Feedback Run**:
A practice pass over the Questions failed in the latest Blind Result, with right/wrong shown and locked per Question, kept so it can be interrupted and continued. Its replies are kept apart from the Blind Run's and never change the Quiz's Rating; completing a new Blind Run resets it. A content update removes reset or deleted Questions from its snapshot and deletes the run when nothing remains.
_Avoid_: review, correction, session, feedback stage

**Rating**:
The share of a Quiz's Questions answered right in its latest completed Blind Result, derived over the Questions currently installed. Feedback Runs never change it; a Quiz without a completed Blind Run has no Rating. Reset or added Questions count as unanswered.
_Avoid_: knowledge rate, score, progress

**Extraction**:
The admin job of turning the Brief PDF into the content YAML: detecting Sections and Topics, authoring the six Fields from the Brief text, filling askable gaps from the web, and marking unaskable Fields not applicable. Its output is verified later by Fact check.
_Avoid_: scraping, conversion, export

**Fact check**:
The one-time admin job of verifying every imported topic's facts against current sources, tracked per topic in an admin-only worklist that learners never see.
_Avoid_: review, moderation, verification badge

**Account**:
A Telegram identity known to the system. One account may be a learner, an admin, or both; the roles are independent.
_Avoid_: user, member, person

**Learner**:
An Account that has redeemed the Invite Code and owns its Field States and stats.
_Avoid_: student, trainee

**Admin**:
An account on the allowlist that may correct Tours' content. An admin's edit changes what every learner is studying.
_Avoid_: editor, owner, superuser

**Invite Code**:
A shared secret that admits a Telegram account into Susanin, once, on first use. Membership persists afterwards.
_Avoid_: promo, promo code, password, passcode, token

**Onboarding**:
The one-time path from first open to studying, walked in the bot: redeem the Invite Code. An identity that has not completed it has no Account and cannot train; the Mini App only points it back to the bot.
_Avoid_: activation, registration, sign-up, enrollment
