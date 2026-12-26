# Tour installation is a deterministic pipeline over a validated Content file

_Amended by [ADR 0014](0014-tour-entity-and-group-removal.md): the rejection of
a Tour entity is reversed. Tours exist with case-sensitive Tour Alias identity;
Content files require top-level `tour_alias` and `name`; `tour:persist` requires
the header, validates the Milestone Content contract and tolerates superset
keys (including legacy `group:`), replaces and resets only the named Tour, and
leaves other Tours, Accounts, invite attempts, Quizzes and quiz progress
intact. Group bootstrap, group keys and Group→Section assignments are removed.
The Group references below are superseded._

_Amended by [ADR 0015](0015-topic-milestones.md): Topics own ordered Milestones,
and Milestones own the six Fields and their Field States. Content YAML requires
non-empty `milestones` per Topic and all six explicit Field keys per Milestone,
allows superset keys at every object level, and reports every invalid path in
one pass. `tour:persist:validate --file <yaml>` validates offline without a
database or instance flag; `tour:progress:reset --dev|--prod` deletes every
Field State for one instance; and the PDF parse commands `tour:parse:sides` and
`tour:parse:topics`, their parse-only source, PDF dependencies, tests and
fixtures are removed. Side is deprecated compatibility metadata retained in
storage and Content files without UI. The Milestone Content contract, Superset
tolerance, Showable/filled-Section wording, and parse-pipeline references below
are superseded._

Tour content is installed from a Content file, the durable field cache and the
single persist input, through two installation commands: `db:init` and
`tour:persist`. `db:init` provisions only the tour-independent structure — the
schema — and installs no tour content; no section names, count, or other tour
data lives in code or seeds. Authors write the Milestone-shaped Content YAML and
validate it against `docs/content-format.md`, optionally offline with
`tour:persist:validate --file <yaml>`; `tour:persist` validates the whole file
and replaces one named Tour's Sections, Topics, Milestones, Fields and Sides,
resetting only that Tour's Milestone Field States. `tour:persist:validate` is
file-only and takes no instance flag; `db:init`, `tour:persist` and
`tour:progress:reset` each run against exactly one named instance. Every file
argument is required, with no `_local` defaults; deploy uploads only the content
file.

The Content file stays inspectable, editable and deterministic to install. A
second content store was rejected because the Content file already performs
that merge and a second artifact creates two sources of truth. Combining
installation with model calls was rejected because the final import must be
deterministic and LLM-free. Committing live tour content was rejected because
tour data must not live in code. The retired PDF parsing pipeline was removed
because it added non-deterministic extraction logic, PDF dependencies and
maintenance burden for a Content file that operators can author and validate
directly.

`tour:persist` trusts the validated file: it upserts the file's Sections,
inserts their Topics with their Side, ordered Milestones and Fields, deletes
Sections absent from the file with their Topics, Milestones and verdicts, and
never touches accounts or memberships. It always resets the named Tour's
Milestone Field States. When the Tour is Admin-touched, persist writes nothing
until the operator types the exact Tour Alias in an interactive terminal on dev
and prod, plus `prod` on prod; a confirmed persist clears the flag in the same
transaction. For an unflagged Tour, prod shows exact counts and requires typing
`prod` in an interactive terminal; dev does not prompt. The file is the source
of truth, so persist overwrites admin content edits made since the previous
persist after that guard.

State is derived, never stored: each command re-validates its direct
prerequisites from the schema and the Content file and, on failure, prints the
installation checklist with the missing step; no pipeline-state table exists to
go stale after manual edits. The learner UI counts and lists only filled
sections — those with at least one authored, applicable Milestone Field — and
hides the all-sections link when there are none; no tour identity or 25 is
hardcoded. Admin views still show every stored section.

Consequences: manual maintenance between full reinstalls happens in the admin
app, and those edits are overwritten by the next persist; carrying them forward
would need a database-to-content-file export/merge. The old `db:reset`,
`import:content`, `extract:content`, `tour:parse:sides` and `tour:parse:topics`
commands are retired. Tests keep synthetic fixtures; they are not tour data.
