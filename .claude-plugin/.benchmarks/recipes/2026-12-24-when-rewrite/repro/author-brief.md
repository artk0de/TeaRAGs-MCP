# Brief: rewrite the `when` field of project recipes

Tree: <checkout> (cd there; other agents edit other folders of `recipes/` at the
same time). A recipe is one rule for writing code. `find_recipe` lists up to ~20
recipes to a coding agent that is about to change a file: it finds them by the
mean of the `when` lines, shows every `when` line, and the agent KEEPS a rule
only if one of its lines is true of the change it is making. A rule whose lines
are narrower than the rule itself is dropped although it is obligatory; a line
that is true of changes the rule does not bind makes agents keep a useless rule.

Read first: the `when` part of
`plugins/tea-rags-recipes/skills/write-recipe/SKILL.md`, lines 86-115. It is
binding. Then for every recipe of your folders, read the WHOLE file and do this:

1. Write down (for yourself) every change on which the rule is obligatory. Look
   at the code the recipe names if the body leaves it open (`find_symbol`, never
   whole-file dumps).
2. Kind. COMPONENT = binds a component whatever the change is about: at least
   "created" and "gets more behaviour". SITUATION = how to do one technical
   thing. Most recipes here are SITUATION. Do not promote a rule to COMPONENT to
   have it listed more often.
3. Check each present line. It must be (a) sayable by the author of a ticket who
   has not seen the code and does not know the rule; (b) a change to make or a
   defect seen from OUTSIDE, never a step of the solution, a helper, the wanted
   architecture or bad code; (c) true only of changes on which the rule IS
   obligatory; (d) not equally true of a neighbour rule (SITUATION). Then check
   the set: is every circumstance of step 1 covered by some line, in the breadth
   in which the rule holds? A line narrowed to one example ("list the tags that
   contain a commit" for a rule on EVERY git call) is fine only beside a line
   that states the whole circumstance.
4. A line that passes stays byte-identical. Rewrite, replace or merge the ones
   that fail. Exactly 5 lines at the end. SITUATION: at least 2 changes and at
   least 2 outside defects. COMPONENT: five plain, whole events, no defect
   lines. If a recipe passes as it is, do not touch it: a change without a
   reason is a loss, the present lines were tuned by measurement.

Change ONLY the `when` list. `what`, `triggers`, `check`, `mode`, `tags`,
`paths` and the body stay byte-identical. If you see one of them wrong (for
example `mode` hides the rule from tasks it binds), do not fix it, report it.
Forbidden to open: anything under `.claude-plugin/.benchmarks/` (test tasks live
there), other agents' folders except to compare a neighbour's `when`. No git
commands that write, no commit, no indexing. After editing:
`node build/cli/index.js recipes validate recipes --json` must report no error
for your files.

Write to the JSON file named in your prompt: [{"recipe": "<path>", "kind":
"SITUATION|COMPONENT", "changed": true|false, "changes": [{"old": "...", "new":
"...", "why": "<which test a-d or which uncovered circumstance>"}],
"obligatoryAt": "<one sentence>"}] for EVERY recipe. Report back in under 200
words: counts (changed / untouched / COMPONENT), the recipes you were unsure
about, defects seen outside `when`. Budget: stay under ~150k tokens. Keep tool
output bounded (metaOnly, limit, tail, offset reads; never dump whole files or
full harness output). If you are running long, stop and report what is done and
what remains.
