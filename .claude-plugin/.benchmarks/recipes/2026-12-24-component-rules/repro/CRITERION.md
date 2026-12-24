# Criterion, written before any data exists (bd tea-rags-mcp-hyp8y.11)

Component-wide rule: mandatory for a kind of change to a component (create,
extend, fix, remove, refactor, rename), whatever the change is about.

Sets, each author blind to the others: rules (4 layers, 8 component-wide and 16
situational rules each), tasks (4 layers, 20 tasks each), lookups (written from
the tool description and the task alone).

Measured per approach:

- complete: share of tasks whose list holds EVERY component-wide rule mandatory
  for the kind of change;
- recall: mean share of those rules listed;
- rows: mean and p95 length of the list;
- retention: sets C and D (480 blind tasks of the tea-rags recipes), right rule
  listed, against today's build measured in the same run.

Adopted: the approach with complete >= 95 % and retention no more than 2 tasks
below today. Several pass: the one without a new frontmatter field, then the one
with fewer rows. The always-listed field was turned down by the owner (hyp8y.9),
so it is measured as the upper bound and adopted only when nothing else passes.

## Frozen after the first set, before the second one was read

The first set (`data/`) served to choose among variants, so its numbers are not
evidence. Frozen: today's list of 10 by the intent, plus the 12 best rules by
the circumstance the server derives itself. For every folder of the path it says
"a new <folder, singular>" or "change an existing <folder, singular>"; a rule
scores the mean cosine of that text with its `when` lines, its best folder
counts. The second set (`data2/`: another stack, project-wide rules in every
area) is scored once with the built code. Same criterion: complete >= 95 %.
