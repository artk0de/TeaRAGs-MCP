// Usage: listtools.mjs <checkout> → tools/list of that build's MCP server, JSON on stdout
import { spawn } from "node:child_process";

const p = spawn("node", [`${process.argv[2]}/build/cli/index.js`, "server"], {
  cwd: process.argv[2],
  stdio: ["pipe", "pipe", "ignore"],
});
let buf = "";
const send = (m) => p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
p.stdout.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const l = buf.slice(0, i);
    buf = buf.slice(i + 1);
    let m;
    try {
      m = JSON.parse(l);
    } catch {
      continue;
    }
    if (m.id === 1) {
      send({ method: "notifications/initialized" });
      send({ id: 2, method: "tools/list" });
    }
    if (m.id === 2) {
      process.stdout.write(JSON.stringify(m.result.tools), () => {
        p.kill();
        process.exit(0);
      });
    }
  }
});
send({
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "bench", version: "1" } },
});
setTimeout(() => {
  p.kill();
  process.exit(1);
}, 40000);
