"""A sandboxed copy of the project for one agent, and the bridge that answers its find_recipe calls. Used by run.py and session.py.
Env: GAIN_ROOT  work folder outside the checkout; holds deps/node_modules (a copy of the project's) and gets out/<run>/.
     GAIN_MAIN  built checkout: its command line answers find_recipe, its plugins/ and recipes/ go into the cells."""
import json, os, shutil, subprocess, time
from contextlib import contextmanager
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO, ROOT, MAIN = HERE.parents[4], Path(os.environ["GAIN_ROOT"]).resolve(), Path(os.environ["GAIN_MAIN"]).resolve()
NODE = Path(subprocess.check_output(["node", "-p", "process.execPath"], text=True).strip()).parent
TOOLS = HERE.parents[1] / "2026-12-24-plugin/repro/tools.json"
USER = Path.home()
CLIENTS = {
    "claude": ["claude", "-p", "--strict-mcp-config", "--setting-sources", "project", "--no-session-persistence", "--output-format", "stream-json", "--verbose",
               "--model", "opus", "--permission-mode", "acceptEdits", "--disallowedTools", "WebFetch", "WebSearch", "Agent", "Bash(mdfind:*)",
               "--allowedTools", "mcp__tea-rags__*", "Bash", "Read", "Grep", "Glob", "Edit", "Write", "Skill"],
    "qwen": ["qwen", "--auth-type", "openai", "--openai-base-url", "http://127.0.0.1:8090/v1", "--openai-api-key", "local", "-m", "qwen4-35b-a3b-ultra",
             "-y", "--exclude-tools", "web_fetch,web_search,agent", "-o", "stream-json"],
}


def mktemp(prefix):
    return Path(subprocess.check_output(["mktemp", "-d", f"/private/tmp/{prefix}-XXXXXXXX"], text=True).strip())


def with_digest(manifest, command):
    data = json.loads(manifest.read_text())
    data["hooks"]["SessionStart"] = [{"hooks": [{"type": "command", "command": command, "timeout": 5}]}]
    manifest.write_text(json.dumps(data))


def profile(client, cell):
    """Everything of the user is unreadable except the toolchain, the client's own files and the copy of node_modules."""
    q = json.dumps
    shut = [USER / d for d in ("Dev", "Downloads", "Documents", "Desktop", ".tea-rags", ".codex", ".claude/jobs", ".claude/plans")] + [ROOT]
    if client == "qwen":
        shut += [USER / ".claude", USER / ".qwen"]
    return "\n".join(["(version 1)", "(allow default)",
                      "(deny file-read* " + " ".join(f"(subpath {q(str(p))})" for p in shut) + ")",
                      f'(deny file-read* (regex #"^{USER}/.claude/projects/-Users-") (regex #"^/private/tmp/claude-[0-9]+/-Users-") '
                      '(regex #"^/private/tmp/(acme|srv)-") (subpath "/private/tmp/cc-socks"))',
                      f"(allow file-read* (subpath {q(str(cell))}) (subpath {q(str(ROOT / 'deps'))}))",
                      # Parallel agents write scripts to /tmp under the same short names.
                      '(deny file-write* (subpath "/private/tmp"))',
                      f'(allow file-write* (subpath {q(str(cell))}) (regex #"^/private/tmp/claude-"))',
                      "(allow file-read-metadata " + " ".join(f"(literal {q(str(p))})" for p in (ROOT, *ROOT.parents)) +
                      # node aborts at start when it cannot stat its own stdout, a file of the run folder.
                      f" (subpath {q(str(ROOT / 'out'))}))", ""])


class Cell:
    """`tree` a git revision; `recipes` folders merged into recipes/, empty = the project has none and no tea-rags;
    `edit` changes the checkout before its only commit."""

    def __init__(self, client, tree, recipes, port, log, edit=lambda cwd: None):
        self.dir = cell = mktemp("acme")
        self.cwd, home = cell / "tea-rags", cell / "home"
        for d in (self.cwd, home / ".qwen", cell / "bin", cell / "tmp"):
            d.mkdir(parents=True)
        self.env = env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AI_AGENT", "GAIN_"))}
        env.update(PATH=f"{cell / 'bin'}:{NODE}:{os.environ['PATH']}", TMPDIR=str(cell / "tmp"), GIT_CONFIG_GLOBAL="/dev/null",
                   GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="core.excludesFile", GIT_CONFIG_VALUE_0="/dev/null",
                   CELL_PROJECT=str(self.cwd), CELL_BRIDGE=str(port), CELL_TOOLS=str(cell / "tools.json"))
        # The benchmark records are 95 MB, this stand among them.
        archive = subprocess.Popen(["git", "archive", tree, "--", ":/", ":(top,exclude).claude-plugin/.benchmarks"], cwd=REPO, stdout=subprocess.PIPE)
        subprocess.run(["tar", "-x", "-C", str(self.cwd)], stdin=archive.stdout, check=True)
        shutil.rmtree(self.cwd / "recipes", ignore_errors=True)
        for folder in recipes:
            shutil.copytree(folder, self.cwd / "recipes", dirs_exist_ok=True)
        if recipes:
            (self.cwd / ".tea-rags").mkdir(exist_ok=True)
            (self.cwd / ".tea-rags/collections.yml").write_text("collections:\n  recipes:\n    description: Project rules for writing code\n    type: recipes\n")
        edit(self.cwd)
        os.symlink(ROOT / "deps/node_modules", self.cwd / "node_modules")
        self.git("init", "-q", "-b", "main")
        self.git("add", "-A", ":!node_modules")
        self.git("-c", "user.name=dev", "-c", "user.email=dev@example.invalid", "commit", "-q", "-m", "base")
        (self.cwd / ".git/info/exclude").write_text("node_modules\n")
        self.base = self.git("rev-parse", "HEAD").strip()
        # The installed `tea-rags` reads the index of the finished code, so no arm may reach it.
        cli = cell / "bin/tea-rags"
        cli.write_text(f"#!/bin/sh\nexec /opt/homebrew/bin/python3 '{cell}/stub.py' \"$@\"\n" if recipes else "#!/bin/sh\necho 'tea-rags: command not found' >&2\nexit 127\n")
        cli.chmod(0o755)
        self.command = self._command(client, home, len(list((self.cwd / "recipes").rglob("*.md"))) if recipes else 0, log)
        (cell / "profile.sb").write_text(profile(client, cell))
        for p in (USER / "Dev", MAIN / "src", ROOT / "out", USER / "Downloads", USER / ".tea-rags"):
            assert subprocess.run(["sandbox-exec", "-f", str(cell / "profile.sb"), "ls", str(p)], capture_output=True).returncode, f"sandbox leaks {p}"

    def _command(self, client, home, recipes, log):
        cell, servers, plugin = self.dir, {}, self.dir / "plugin/tea-rags-recipes"
        if recipes:
            shutil.copy(HERE / "stub.py", cell / "stub.py")
            (cell / "digest.txt").write_text((HERE / "digest.txt").read_text().replace("123 files", f"{recipes} files"))
            (cell / "tools.json").write_text(json.dumps([t for t in json.loads(TOOLS.read_text()) if t["name"] == "find_recipe"]))
            servers = {"tea-rags": {"command": "/opt/homebrew/bin/python3", "args": [str(cell / "stub.py"), "server"],
                                    "env": {k: self.env[k] for k in ("CELL_PROJECT", "CELL_BRIDGE", "CELL_TOOLS")}}}
            shutil.copytree(MAIN / ("harness/qwen" if client == "qwen" else "plugins") / "tea-rags-recipes", plugin)
            with_digest(plugin / ("hooks/hooks.json" if client == "qwen" else ".claude-plugin/plugin.json"), f"cat {cell}/digest.txt")
        command = ["sandbox-exec", "-f", str(cell / "profile.sb"), *CLIENTS[client]]
        if client == "claude":
            (cell / "mcp.json").write_text(json.dumps({"mcpServers": servers}))
            return [*command, "--mcp-config", str(cell / "mcp.json"), *(["--plugin-dir", str(plugin)] if recipes else [])]
        self.env["HOME"] = str(home)
        (home / ".qwen/settings.json").write_text(json.dumps({**json.loads((USER / ".qwen/settings.json").read_text()), "tools": {"approvalMode": "yolo"}, "mcpServers": servers}))
        if recipes:
            subprocess.run(["qwen", "extensions", "install", str(plugin), "--consent"], cwd=self.cwd, env=self.env, check=True, stdin=subprocess.DEVNULL, stdout=log.open("w"), stderr=subprocess.STDOUT, timeout=60)
        return command

    def git(self, *args, **env):
        return subprocess.run(["git", *args], cwd=self.cwd, env={**self.env, **env}, check=True, capture_output=True, text=True).stdout

    def change(self):
        """The whole change since the base, new files included, without touching the agent's own index."""
        index = {"GIT_INDEX_FILE": str(self.dir / "snapshot.index")}
        self.git("read-tree", self.base, **index)
        self.git("add", "-A", **index)
        return self.git("diff", "--cached", self.base, **index)


@contextmanager
def bridge(name, project="tea-rags", path=MAIN):
    """Port of a bridge whose lookups search `project`, indexed at `path`."""
    work = mktemp("srv")
    with (work / "bridge.err").open("w") as err:
        process = subprocess.Popen(["node", str(HERE / "scripts/bridge.mjs"), str(MAIN), str(work / "port"), str(ROOT / f"bridge-{name}.jsonl"), project, str(path)], stderr=err)
    try:
        while not (work / "port").exists():
            assert process.poll() is None, (work / "bridge.err").read_text()
            time.sleep(0.2)
        yield int((work / "port").read_text())
    finally:
        process.terminate()
