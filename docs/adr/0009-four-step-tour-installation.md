# Tour installation is a four-step pipeline over uploaded files, with the content file as its field cache

_Amended by [ADR 0014](0014-tour-entity-and-group-removal.md): the four-step
pipeline, file-only parse steps, inspectable field cache, atomic writes and
deterministic persist stand, but the rejection of a Tour entity is reversed.
Tours exist with case-sensitive Tour Alias identity; Content files require
top-level `tour_alias` and `name`; `tour:parse:topics` requires `--alias` and
`--name` for a new file, preserves an existing header, rejects mismatched
flags, and rewrites legacy headerless files with `HARTCO-2026` defaults while
dropping legacy `group:` keys; `tour:persist` is strict about the header and
`group:`, replaces and resets only the named Tour, and leaves other Tours,
Accounts, invite attempts, Quizzes and quiz progress intact. Group bootstrap,
group keys and Group→Section assignments are removed. The Group references
below are superseded._

Tour content is installed from two uploaded documents, the Brief PDF and the
Syllabus PDF, through four commands: `db:init`, `tour:parse:sides`,
`tour:parse:topics`, and `tour:persist`. `db:init` provisions only the
tour-independent structure — the schema and Groups A–E — and installs no tour
content; no section names, group map, count, or other tour data lives in code
or seeds. `tour:parse:sides` parses the Syllabus into a hand-editable sides
cache. `tour:parse:topics` parses the Brief, takes every side from that cache,
and authors missing fields with the LLM into the content file, which is both
the durable field cache and the single persist input. `tour:persist` replaces
the database's tour content from that file and resets learner progress. The
parse commands run locally and never open the database; persist runs against
one named instance. Every file argument is required, with no `_local` defaults;
deploy uploads only the content file.

Extraction is expensive and non-deterministic, so its output must be
inspectable, mergeable, and editable between steps. A second field cache was
rejected because the content file already performs that merge and a second
artifact creates two sources of truth. A single combined command was rejected
because it makes the final import depend on network and LLM availability;
the final persist is deterministic and LLM-free. A Tour/Route entity was
rejected because there is exactly one tour and it would add no behavior.
Committing 25 sections, their names, or a group map was rejected because tour
data must not live in code.

`tour:parse:topics` divides all detected sections evenly across A–E as
contiguous chunks in number order, extras to earlier groups, and writes the
initial `group:` into the file; on rerun it preserves every existing assignment
and only fills sections with none. It always re-derives every topic's side from
the cache, leaving unmatched sides unset with a warning. Existing topics are
skipped verbatim unless `--force-regenerate-fields`, and the file is written
after each completed topic so a hard kill loses at most the in-flight work.
`tour:persist` trusts the file: it upserts sections, deletes sections absent
from the file with their topics, assignments and verdicts, applies the file's
group map, and never touches accounts or memberships. It always resets field
states — prod shows exact counts and requires typing `prod`, dev does not
prompt. The file is the source of truth, so persist overwrites admin content
edits made since the previous persist.

State is derived, never stored: each command re-validates its direct
prerequisites from the artifacts (schema and groups, the sides cache, the
content file) and, on failure, prints the four-step checklist with the missing
step; no pipeline-state table exists to go stale after manual edits. File-only
steps are independent of `db:init`; persist does not re-verify the file against
the Brief. The learner UI counts and lists only filled sections — those with at
least one authored, applicable field — and hides the all-sections link when
there are none; no tour identity or 25 is hardcoded. Admin views still show
every stored section.

Consequences: manual maintenance between full reinstalls happens in the admin
app, and those edits are overwritten by the next persist; carrying them forward
would need a database-to-content-file export/merge. The old `db:reset`,
`import:content` and `extract:content` commands (including its `--syllabus`
flag) are retired. Tests keep synthetic fixtures; they are not tour data.
