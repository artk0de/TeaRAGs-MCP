// Usage: server_info.mjs <built checkout> → {instructions, tools} of that build's MCP server, JSON on stdout
import { spawn } from "node:child_process";

const p = spawn("node", [`${process.argv[2]}/build/cli/index.js`, "server"], {
  cwd: process.argv[2],
  env: { ...process.env, TEA_RAGS_AUTO_UPDATE: "0" },
  stdio: ["pipe", "pipe", "ignore"],
});
const send = (m) => p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
let buf = "";
let instructions = "";
p.stdout.on("data", (d) => {
  const lines = (buf + d).split("\n");
  buf = lines.pop();
  for (const m of lines.filter((l) => l.startsWith("{")).map((l) => JSON.parse(l))) {
    if (m.id === 1) {
      ({ instructions } = m.result);
      send({ method: "notifications/initialized" });
      send({ id: 2, method: "tools/list" });
    }
    if (m.id === 2) {
      process.stdout.write(JSON.stringify({ instructions, tools: m.result.tools }), () => {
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
