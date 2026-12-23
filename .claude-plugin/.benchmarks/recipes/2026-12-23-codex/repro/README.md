# Recipes evals, Codex arm (bd tea-rags-mcp-hyp8y.1.12)

Cases R1-R7 of `../../evals.json` on Codex, gpt-6.1-sol, reasoning medium, the
model and effort of `../../../doc-references/2026-12-19/repro/run_codex.py`. The
stand is the Claude delivery arm's (`../../2026-12-23-delivery/repro`), read by
path: `fixture_mcp.py`, `stand_files.py`, `tools.json`, `instructions.txt`,
`digest.txt`. Nothing has been run on Codex yet.

## 1. Prepare the template

Once per plugin version, from a checkout of the branch under test (its root
holds `.agents/plugins/marketplace.json`, which points at `harness/codex`):

```bash
export STAND=$HOME/.cache/acme-stand
mkdir -p "$STAND/template" "$STAND/deps"
CODEX_HOME="$STAND/template" codex plugin marketplace add <checkout>
CODEX_HOME="$STAND/template" codex plugin add tea-rags@tea-rags
npm install --prefix "$STAND/deps" vitest@5.0.3 typescript@6.0.3
```

Install nothing else into the template: no dinopowers, no login, no session. The
plugin is copied into the template at `plugin add`, so rebuild the template
after any change of `harness/codex`. Check the version under
`$STAND/template/plugins/cache/tea-rags/tea-rags/`.

`STAND` is visible to the actor in its paths, so keep case ids and words like
"eval" out of it. Keep it outside the checkout and outside `/tmp` (the actor's
profile denies `/tmp`).

## 2. Run

```bash
cd <checkout>/.claude-plugin/.benchmarks/recipes/2026-12-23-codex/repro
# No model turn: probes the actor's permission profile. Every line must start with "PROBE ok".
DRY_SANDBOX=1 python3 run_codex.py "$STAND/template" "$STAND" R1 probe
for label in r1 r2 r3; do
  python3 run_codex.py "$STAND/template" "$STAND" R1,R2,R3,R4,R5,R6,R7 $label
done
python3 trace_codex.py "$STAND/runs" --json "$STAND/summary.json" > "$STAND/trace.txt"
```

Up to 3 processes run at once. A label cannot be reused, so a run is never
overwritten. Run artefacts are in `$STAND/runs/<case>-<label>/`. They hold
account ids (rollout) and home paths: scrub them before committing any.

Environment overrides: `CODEX_BIN`, `CODEX_AUTH` (default `~/.codex/auth.json`),
`NODE_ROOT`, `DEPS_DIR`, `HTTPS_PROXY` (default: the reference launcher's local
proxy). `PREPARE_ONLY=1` builds the cells without a template, a login or Codex.

## 3. What is isolated

- Per run: a fresh OS `HOME`, a fresh `CODEX_HOME` copied from the template, a
  fresh hook-state directory, a new `codex exec` process and thread. No
  `resume`.
- The template's `auth.json`, `sessions`, `history.jsonl`, `memories`, logs,
  model cache and SQLite state are not copied. The login is a symlink to the
  operator's `auth.json`, made just before `codex exec` and removed after it.
  The script never reads or copies it.
- Every workspace has its own random path (`cells/acme-XXXXXXXX/acme`). No case
  id and no grading text is in any path or file the actor can reach.
- Two `tea-rags` shims. Codex, its hooks and the MCP server use one in a private
  directory (`server`, `prime`, `collections`, `resource`). The actor's shell
  uses one without `server` and without private paths. `prime` prints the
  stand's `digest.txt`.
- The actor's shell runs under a seatbelt profile that denies `:root`. Readable:
  the workspace, its shim, `rg`, the Node install, the dependency directory and
  the plugin cache. Writable: the workspace and a per-cell temp directory. Shell
  network and web search are off.
- `node_modules` in the workspace is a directory of links into the read-only
  dependency directory, so vitest and vite write their caches inside the
  workspace.

## 4. Cached answers

Codex runs made before 2026-10-31 are not valid measurements: the service
answered from its cache, so repeats were not independent. No switch turns the
service cache off. The stand does this:

- each run has a new home, thread and workspace path, so no two requests are
  identical;
- `trace_codex.py` marks `VOID-RESPONSE-REUSED` when one model response id
  appears in two runs of the same directory;
- it prints input and cached tokens per response, so a run that looks replayed
  can be seen.

A high cached share is normal (the provider's prefix cache over the system
prompt and hooks). These checks cannot prove that the service did not reuse an
answer under a new response id. Keep all runs in one `$STAND/runs`, or the id
check does not compare them.

## 5. Grading

`trace.txt` has, per run: the flags, tokens, the fixture's own list of calls,
one numbered line per tool call (MCP tool with its arguments without `project` /
`path`, shell command with exit code and, for tests and failures, the end of the
output, file edits), the final message and the diff of what the actor changed.
Grade against `expected` in `evals.json`. `STAND-ERROR` or `INCOMPLETE` voids a
run.

## Known differences from the Claude arm

- R4's fixture imports `./store.js`, which no file provides, so `tsc` fails
  there before the actor does anything. Both arms share the fixture.
- `tea-rags recipes validate` exits with the case's canned code and prints
  nothing, as the Claude stub did.
- `resource` and `read_mcp_resource` serve the checkout's
  `.claude-plugin/tea-rags/rules`.
