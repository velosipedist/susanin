# Learner API and routes

The learner Mini App talks to one Tour-scoped JSON API over the shared signed
session cookie. Every onboarded Account studies every learnable Section of every
Showable Tour; Quizzes remain global and independent. The agent-facing schema
types live in [`packages/shared/src/index.ts`](../packages/shared/src/index.ts),
and the concrete implementation is [`apps/api/src/app.ts`](../apps/api/src/app.ts).
[ADR 0014](adr/0014-tour-entity-and-group-removal.md) records the multi-Tour
model.

## Onboarding and session

- `POST /api/bot/start` (internal, `x-bot-secret`) receives
  `{ telegramId, firstName }` and returns `{ stage: 'awaiting-invite' | 'ready' }`.
  An existing Account is immediately `ready`.
- `POST /api/bot/invite` (internal, `x-bot-secret`) receives
  `{ telegramId, firstName, code }`. A correct Invite Code creates the Account
  in ready state and returns `{ status: 'joined' }`; an existing Account returns
  `{ status: 'already-member' }`; a wrong code returns 401
  `{ status: 'invalid' }`; after 20 failures in an hour it returns 429
  `{ status: 'rate-limited' }`. Onboarding has no second step.
- `POST /api/auth/telegram` receives `{ initData }`, validates Telegram initData
  and sets the signed session cookie. A valid identity with no Account returns
  403 `{ error: 'onboarding-required' }`; invalid initData returns 401
  `{ error: 'invalid-init-data', reason }`.
- Every learner route below requires that session and returns 401
  `{ error: 'unauthorized' }` without it.

## Visibility and identity

A Tour is addressed by its exact, case-sensitive Tour Alias. A Tour is
**Showable** while it has at least one Topic, every Topic has at least one
Milestone, and at least one authored, applicable Milestone Field exists. Empty
Sections are allowed; a Tour with no Topics or any milestone-less Topic is
hidden. Showability is derived on read and never stored. Hidden Tours stay
stored with their content and progress. Unknown, wrong-case, and hidden aliases
are indistinguishable to learners: every Tour-scoped route returns 404
`{ error: 'tour-not-found' }`.

Side is deprecated compatibility metadata stored on a Topic and accepted in
Content files. Learner read models and UI do not depend on or display it.

Tour lists are ordered by case-insensitive display name with exact alias as
tiebreak.

## Learner Tour endpoints

- `GET /api/tours`
  Returns `{ tours: [{ alias, name }] }`, containing only Showable Tours. This
  is the Tours directory; it is returned even when only one Showable Tour
  exists.
- `GET /api/tours/:alias`
  Returns the Tour study home:
  ```json
  {
    "account": { "firstName": "Mei" },
    "tour": { "alias": "HARTCO-2026", "name": "HARTCO-2026" },
    "sections": [
      { "number": 1, "name": "Example Waterfront", "learned": 0, "unlearned": 0, "untouched": 12 }
    ],
    "totalSections": 1
  }
  ```
  `sections` contains only filled Sections in number order, with counts over
  authored, applicable Milestone Fields. `totalSections` is the filled-Section
  count.
- `GET /api/tours/:alias/sections`
  Returns the same shape as the Tour home for the all-sections screen: every
  filled Section of that Tour in number order, with no labels or filters.
- `GET /api/tours/:alias/runs/:kind`
  `kind` is `learn-new` or `repeat-gaps`; any other value returns 404
  `{ error: 'run-not-found' }`. Returns
  `{ kind, cards: [{ id, position, name, milestones: [{ id, position, name, fields: [{ key, text }] }], section: { number, name }, topicCount }] }`.
  Milestones with no authored, applicable Field and Topics with no visible
  Milestone are omitted. Learn new walks every filled Section of the Tour;
  Repeat gaps walks only Sections holding at least one Unlearned Field on an
  authored, applicable Milestone Field.
- `GET /api/tours/:alias/sections/:number/cards`
  Returns one Section's cards:
  `{ section: { number, name }, topicCount, cards: [{ id, position, name, milestones: [{ id, position, name, fields: [{ key, text }] }], progress: { learned, unlearned, untouched } }] }`.
  Milestones with no authored, applicable Field and Topics with no visible
  Milestone are omitted. Each Topic's `progress` counts its authored, applicable
  Milestone Fields. Milestone Fields are in canonical What, When, Where, Why,
  Who, How order. Unknown Section numbers or an invalid number return 404
  `{ error: 'section-not-found' }`.
- `POST /api/tours/:alias/milestones/:milestoneId/progress`
  Body: `{ "verdicts": { "<fieldKey>": "learned" | "unlearned", ... } }`.
  Writes a whole Milestone's verdicts for the signed-in Account in one
  transaction and returns `{ ok: true }`. The Milestone must belong to the named
  Tour; a Milestone from another Tour returns 404
  `{ error: 'milestone-not-found' }`. Invalid verdict bodies return 400
  `{ error: 'invalid-verdicts' }`, an empty or all-not-applicable Milestone
  returns 400 `{ error: 'no-gradeable-fields' }`, and a missing or extra verdict
  returns 400 `{ error: 'incomplete-card' }` without writing anything. Field
  States are isolated per Tour, so importing another Tour never changes them,
  while re-persisting the same Tour resets them. The old Topic progress endpoint
  is retired.

Importing or editing a Tour never changes Quizzes or Quiz progress. Quiz
endpoints stay global under `/api/quizzes` and are specified in
[docs/quiz-format.md](quiz-format.md#learner-behaviour).

## Learner app routes

| Route | Behaviour |
| --- | --- |
| `/` | Hub: **Tours** (shown only when at least one Showable Tour exists) and **Quizzes** (always available) |
| `/tours` | Showable Tours directory ordered by display name, also shown with one Tour; redirects to `/` when no Showable Tour exists |
| `/tours/[alias]` | Tour study home: profile and overall progress, Learn new, Repeat gaps, every filled Section, and the all-sections footer; hidden or unknown aliases redirect to `/tours`. Tapping a Section row opens the Topic selection modal first |
| `/tours/[alias]/sections` | Every filled Section of that Tour without pagination or labels; hidden or unknown aliases redirect to `/tours`. Tapping a Section row opens the Topic selection modal first |
| `/tours/[alias]?section=N` | Deep link that removes the query, opens the Topic selection modal for Section `N`, and leaves the learner on the Tour home when cancelled |
| Topic selection modal | Lists runnable Topics in route order with checkboxes, preselecting every Topic with an Untouched or Unlearned applicable Milestone Field. `All` shows full, partial (indeterminate) or none selected and toggles every listed Topic. OK is disabled at zero selected; Cancel returns to the Tour home. Confirming starts a single-Section Run with only the selected Topics in route order. Tour-wide Learn new and Repeat gaps skip this modal |
| Run card | Shows the Topic name with the current Milestone name under it, only that Milestone's gradeable Fields, and Milestone pills above Back/Next when the Topic has multiple visible Milestones; Side is not displayed |
| `/quizzes` | Global Quiz directory with each Quiz's Rating and actions; unaffected by Tour selection or imports |
| `/quizzes/[code]/run` | Blind Run for one Quiz |
| `/quizzes/[code]/learn` | Feedback Run for one Quiz |

### Topic selection and Milestone study behaviour

- The Topic selection modal appears before a single-Section Run from a Section
  row or a Section deep link. It lists only runnable Topics — those with at
  least one visible Milestone — in route order. A Topic is preselected when at
  least one of its authored, applicable Milestone Fields is Untouched or
  Unlearned, including first-visit Topics whose Fields are Untouched; a Topic
  whose applicable Milestone Fields are all Learned starts unchecked. `All` is
  checked when every listed Topic is selected, unchecked when none is, and
  indeterminate when some are; toggling it selects or clears every listed
  Topic. OK is disabled while zero Topics are selected; Cancel closes the modal
  and leaves the learner on the Tour home.
- The Run card shows the Topic name and the Milestone name directly under it in
  place of `Topic n of m`, renders only the current Milestone's gradeable Fields,
  and never renders Side. When the Topic has more than one visible Milestone, a
  row of Milestone-name pills sits above Back/Next: the current pill is
  highlighted, tapping another pill switches immediately with no confirmation
  and no network write, and verdicts and reveals are retained per Milestone
  while switching. The pill row is hidden when the Topic has only one visible
  Milestone. Back and Next continue navigating between Topics.
- Leaving the current Topic via Back, Next, or Exit classifies each visible
  Milestone as untouched (zero verdicts), partial (some verdicts), or complete
  (every gradeable Field has a verdict). Complete Milestones are saved through
  the Milestone progress endpoint; untouched Milestones need no write. If any
  Milestone is partial, one confirmation appears before leaving: Keep editing
  stays on the card with all in-memory state, while Discard saves complete
  Milestones, drops only partial ones, then leaves. When no partial exists,
  complete Milestones are saved and the learner leaves without confirmation. If
  any save fails, the learner stays on the card with the existing error
  treatment. A single-Milestone Topic follows the same rules with the pill row
  hidden.

Old unkeyed Tour content routes (`/api/home`, `/api/sections`, `/api/runs/*`,
`/api/sections/:number/cards`, `/api/topics/:id/progress`), the Tour-scoped Topic
progress route (`/api/tours/:alias/topics/:id/progress`), and old learner URLs
(`/tours?section=N`, `/tours/sections`) are retired rather than guessing a Tour.

Admin API and routes are documented in [docs/admin-ui.md](admin-ui.md).
