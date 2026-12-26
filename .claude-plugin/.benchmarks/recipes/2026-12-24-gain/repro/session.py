#!/usr/bin/env python3
"""Ten tasks one after another in one session, six ways to give the agent the project's rules and tea-rags.
Usage: session.py <claude|qwen> <parallel> <label> <variants> <forward,reverse> [how many tasks] [talk]   (env: cell.py)
`talk` puts each task into a conversation (session/talk.json): questions before it, a correction right after it, a question
about another part of the project (session/asides.json), then the other corrections.

  variant        tea-rags   rules in CLAUDE.md   recipes
  bare           -          -                    -
  rules          -          yes                  -
  recipes        -          yes                  find_recipe and the tea-rags-recipes plugin only
  tea            yes        -                    -
  tea-rules      yes        yes                  -
  tea-recipes    yes        yes                  yes
  only-recipes   -          -                    find_recipe and its plugin; the navigators and .claude/rules are removed as well
  tea-only-recipes  yes     -                    yes; the navigators (nested CLAUDE.md) and .claude/rules are removed as well

Rules are the same 133 everywhere: 123 of the project and the ten of session/recipes that no code shows. tea-rags is the
real server with both an index and the tea-rags plugin. The change after each task is kept, cumulative.
Env GAIN_BASE: folder with rules.json and two repositories, `base` (with recipes/, indexed as trc1) and `plain` (without, trc2).
They must not share git data: the server picks one index per repository for a checkout it was not given the alias of."""
import json, os, queue, shutil, socket, subprocess, sys, threading, time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path

from cell import CLIENTS, HERE, MAIN, NODE, ROOT, USER, bridge, mktemp, profile, with_digest

CLIENT, PARALLEL, LABEL = sys.argv[1], int(sys.argv[2]), sys.argv[3]
VARIANTS, ORDERS = sys.argv[4].split(","), sys.argv[5].split(",")
TASKS = json.loads((HERE / "session/tasks.json").read_text())
COUNT = int(sys.argv[6]) if len(sys.argv) > 6 else len(TASKS)
TALK = "talk" in sys.argv[7:]
BASES = Path(os.environ["GAIN_BASE"]).resolve()
STEP_LIMIT = {"claude": 1800, "qwen": 3600}[CLIENT]
SEARCH = ("find_symbol", "semantic_search", "hybrid_search", "find_similar", "get_callers", "get_callees", "trace_path", "rank_chunks", "find_co_changed",
          "get_naming_lexicon", "review_changes", "get_architecture_report", "get_index_status", "list_projects")
CLOSING = "\n\nNobody answers questions. Implement the change and cover it with a test; node_modules is installed, run single test files with `npx vitest run <file>`. Do not commit."


class SessionCell:
    """A linked checkout of the indexed project, so that the real server reads the agent's own tree."""

    def __init__(self, variant, server, port, log):
        self.has_search, recipes, rules = variant.startswith("tea"), variant.endswith("recipes"), not variant in ("bare", "tea", "only-recipes", "tea-only-recipes")
        self.alias, source = ("trc1", BASES / "base") if recipes else ("trc2", BASES / "plain")
        self.dir = cell = mktemp("acme")
        self.cwd, home = cell / "tea-rags", cell / "home"
        for d in (home / ".qwen", cell / "bin", cell / "tmp"):
            d.mkdir(parents=True)
        self.env = env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AI_AGENT", "GAIN_"))}
        # npx offers to install a tool the project lacks and waits for an answer; `yes=false` makes it refuse at once.
        env.update(npm_config_yes="false", PATH=f"{cell / 'bin'}:{NODE}:{os.environ['PATH']}", TMPDIR=str(cell / "tmp"), GIT_CONFIG_GLOBAL="/dev/null",
                   GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="core.excludesFile", GIT_CONFIG_VALUE_0="/dev/null",
                   CELL_PROJECT=str(self.cwd), CELL_BRIDGE=str(port), CELL_COMMANDS="1", TEA_RAGS_PACKAGE_ROOT="/nonexistent")
        subprocess.run(["git", "worktree", "add", "-q", "--detach", str(self.cwd), "HEAD"], cwd=source, check=True, capture_output=True)
        if variant.endswith("only-recipes"):
            self._remove_guidance()
        self._write_memory(rules)
        self.git("add", "-A")
        self.git("-c", "user.name=dev", "-c", "user.email=dev@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "-q", "--allow-empty", "-m", "chore: project notes")
        os.symlink(ROOT / "deps/node_modules", self.cwd / "node_modules")
        self.base = self.git("rev-parse", "HEAD").strip()
        cli = cell / "bin/tea-rags"
        shutil.copy(HERE / "stub.py", cell / "stub.py")
        cli.write_text(f"#!/bin/sh\nexec /opt/homebrew/bin/python3 '{cell}/stub.py' \"$@\"\n" if self.has_search or recipes else "#!/bin/sh\necho 'tea-rags: command not found' >&2\nexit 127\n")
        cli.chmod(0o755)
        self.command = self._command(recipes, server, home, log)
        # The checkout's git data lives in the base repository: one history up to the base commit, nothing later.
        git_data = json.dumps(str(source / ".git"))
        (cell / "profile.sb").write_text(profile(CLIENT, cell) + f"(allow file-read* (subpath {git_data}))\n(allow file-read-metadata (literal {json.dumps(str(source))}))\n")
        for p in (USER / "Dev", MAIN / "src", BASES / "base/recipes", BASES / "rules.json", USER / ".tea-rags"):
            assert subprocess.run(["sandbox-exec", "-f", str(cell / "profile.sb"), "ls", str(p)], capture_output=True).returncode, f"sandbox leaks {p}"

    def _remove_guidance(self):
        """Recipes become the only place with rules: no navigators, no path-scoped rules, no section that points at them."""
        self.git("rm", "-r", "-q", "--", "src/**/CLAUDE.md", ".claude/rules")
        memory = self.cwd / ".claude/CLAUDE.md"
        head, rest = memory.read_text().split("## Rule File Convention", 1)
        memory.write_text(head + "## Terminology" + rest.split("## Terminology", 1)[1])

    def _write_memory(self, rules):
        memory = self.cwd / ".claude/CLAUDE.md"
        if rules:
            lines = json.loads((BASES / "rules.json").read_text())
            text = "".join(f"- {r['what']} (`{'`, `'.join(r['paths'])}`)\n" for r in lines)
            memory.write_text(f"{memory.read_text().rstrip()}\n\n## Rules for writing code (MANDATORY)\n\nEach rule names the files it governs.\n\n{text}")
        if CLIENT == "qwen":
            # Qwen Code loads AGENTS.md and never .claude/CLAUDE.md, which Claude Code gets.
            agents = self.cwd / "AGENTS.md"
            agents.write_text(f"{agents.read_text().rstrip()}\n\n{memory.read_text()}")

    def _command(self, recipes, server, home, log):
        cell, plugins = self.dir, []
        tools = [*(SEARCH if self.has_search else ["find_symbol"] if recipes else []), *(["find_recipe"] if recipes else [])]
        packages = MAIN / ("harness/qwen" if CLIENT == "qwen" else "plugins")
        for name in ([] if not self.has_search else ["tea-rags"]) + (["tea-rags-recipes"] if recipes else []):
            shutil.copytree(packages / name, cell / "plugin" / name)
            plugins.append(cell / "plugin" / name)
        if recipes and not self.has_search:
            (cell / "digest.txt").write_text((HERE / "digest.txt").read_text().replace("123 files", "133 files").replace("`tea-rags`", f"`{self.alias}`").replace('"tea-rags"', f'"{self.alias}"'))
            with_digest(plugins[0] / ("hooks/hooks.json" if CLIENT == "qwen" else ".claude-plugin/plugin.json"), f"cat {cell}/digest.txt")
        command = ["sandbox-exec", "-f", str(cell / "profile.sb"), *CLIENTS[CLIENT]]
        if CLIENT == "claude":
            (cell / "mcp.json").write_text(json.dumps({"mcpServers": {"tea-rags": {"type": "http", "url": server}} if tools else {}}))
            offered = {t["name"] for t in ALL_TOOLS}
            command[command.index("--disallowedTools") + 1:command.index("--disallowedTools") + 1] = [f"mcp__tea-rags__{t}" for t in sorted(offered - set(tools))] if tools else []
            return [*command, "--mcp-config", str(cell / "mcp.json"), *(x for p in plugins for x in ("--plugin-dir", str(p)))]
        self.env["HOME"] = str(home)
        for p in plugins:
            # The packaged server entry would start a second server inside the sandbox.
            manifest = p / "qwen-extension.json"
            manifest.write_text(json.dumps({k: v for k, v in json.loads(manifest.read_text()).items() if k != "mcpServers"}))
        settings = {**json.loads((USER / ".qwen/settings.json").read_text()), "tools": {"approvalMode": "yolo"},
                    "mcpServers": {"tea-rags": {"httpUrl": server, "includeTools": tools, "trust": True}} if tools else {}}
        (home / ".qwen/settings.json").write_text(json.dumps(settings))
        for p in plugins:
            subprocess.run(["qwen", "extensions", "install", str(p), "--consent"], cwd=self.cwd, env=self.env, check=True, stdin=subprocess.DEVNULL, stdout=log.open("a"), stderr=subprocess.STDOUT, timeout=60)
        return command

    def git(self, *args, **env):
        return subprocess.run(["git", *args], cwd=self.cwd, env={**self.env, **env}, check=True, capture_output=True, text=True).stdout

    def change(self):
        """The whole change since the base, new files included, without touching the agent's own index."""
        index = {"GIT_INDEX_FILE": str(self.dir / "snapshot.index")}
        self.git("read-tree", self.base, **index)
        self.git("add", "-A", "--", ":/", ":(top,exclude)node_modules", **index)
        return self.git("diff", "--binary", "--cached", self.base, **index)


def turns_of(tasks):
    """What the user says, in order: (task, kind, text)."""
    if not TALK:
        return [(task["id"], "task", task["prompt"] + CLOSING) for task in tasks]
    talk, asides = (json.loads((HERE / f"session/{name}.json").read_text()) for name in ("talk", "asides"))
    turns = []
    for number, task in enumerate(tasks):
        words, back = talk[task["id"]], f"Back to `{task['targetFiles'][0]}`. "
        turns += [(task["id"], "question", text) for text in words["before"]]
        turns.append((task["id"], "task", task["prompt"] + CLOSING))
        turns.append((task["id"], "correction", words["after"][0]))
        if number < len(asides):
            turns.append((task["id"], "aside", asides[number]))
        turns += [(task["id"], "correction", back + text) for text in words["after"][1:]]
    return turns


def events_of(process, log):
    events = queue.Queue()

    def read():
        for line in process.stdout:
            log.write(line)
            log.flush()
            try:
                events.put(json.loads(line))
            except ValueError:
                pass
        events.put(None)
    threading.Thread(target=read, daemon=True).start()
    return events


def finish_step(events):
    """The step's last result and its time: a finished background command may start another turn right after the first."""
    deadline, result, ended = time.time() + STEP_LIMIT, None, None
    while True:
        try:
            event = events.get(timeout=5 if result else max(1, deadline - time.time()))
        except queue.Empty:
            return (result, ended) if result else ({"subtype": "timeout"}, time.time())
        if event is None:
            return (result, ended) if result else ({"subtype": "exited"}, time.time())
        if event.get("type") == "result":
            result, ended = event, time.time()
        elif event.get("type") == "assistant":
            result = None


def run(job):
    variant, order, port = job
    tasks = (TASKS if order == "forward" else TASKS[::-1])[:COUNT]
    out = ROOT / "out" / f"session-{CLIENT}-{LABEL}-{variant}-{order}"
    out.mkdir(parents=True)
    with tea_rags_server(out / "server.log") as server:
        work_through(SessionCell(variant, server, port, out / "install.log"), variant, order, tasks, out)


def work_through(cell, variant, order, tasks, out):
    steps = []
    with (out / "stream.jsonl").open("w") as log, (out / "stderr.log").open("w") as se:
        process = subprocess.Popen([*cell.command, "--input-format", "stream-json"], cwd=cell.cwd, env=cell.env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=se, text=True)
        events = events_of(process, log)
        for position, (task, kind, text) in enumerate(turns_of(tasks), 1):
            started = time.time()
            log.write(json.dumps({"type": "step", "position": position, "task": task, "kind": kind}) + "\n")
            process.stdin.write(json.dumps({"type": "user", "message": {"role": "user", "content": text}}) + "\n")
            process.stdin.flush()
            result, ended = finish_step(events)
            (out / f"{position:02d}-{task}.diff").write_text(cell.change())
            steps.append({"position": position, "task": task, "kind": kind, "end": result.get("subtype"), "wall": round(ended - started), "costUsd": result.get("total_cost_usd")})
            (out / "run.json").write_text(json.dumps({"client": CLIENT, "variant": variant, "order": order, "cell": str(cell.dir), "steps": steps}, indent=1))
            print(out.name, position, task, kind, result.get("subtype"), steps[-1]["wall"], flush=True)
            if result.get("subtype") in ("timeout", "exited"):
                break
        process.stdin.close()
        try:
            process.wait(60)
        except subprocess.TimeoutExpired:
            process.kill()


@contextmanager
def tea_rags_server(log):
    """The real server outside the sandbox, one per cell: it takes 100 requests in 15 minutes from one address."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    process = subprocess.Popen(["node", str(MAIN / "build/cli/index.js"), "server", "--http"], cwd=BASES / "base", stdout=log.open("w"), stderr=subprocess.STDOUT,
                               env={**{k: v for k, v in os.environ.items() if not k.startswith("CLAUDE")}, "SERVER_HTTP_PORT": str(port)})
    try:
        for _ in range(300):
            try:
                socket.create_connection(("127.0.0.1", port), 1).close()
                break
            except OSError:
                assert process.poll() is None, log.read_text()[-600:]
                time.sleep(0.2)
        yield f"http://127.0.0.1:{port}/mcp"
    finally:
        process.terminate()


ALL_TOOLS = json.loads(subprocess.check_output(["node", str(MAIN / "build/cli/index.js"), "call", "--list", "--json"], text=True))["tools"]
with bridge(f"session-{CLIENT}-{LABEL}", "trc1", BASES / "base") as bridge_port, ThreadPoolExecutor(PARALLEL) as pool:
    list(pool.map(run, [(v, order, bridge_port) for order in ORDERS for v in VARIANTS]))
