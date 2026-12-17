import { spawn } from "node:child_process";

const children = [
  spawn("pnpm", ["--filter", "@taki/control", "dev"], { stdio: "inherit" }),
  spawn("pnpm", ["--filter", "@taki/worker", "dev"], { stdio: "inherit" }),
  spawn("pnpm", ["--filter", "@taki/web", "dev"], { stdio: "inherit" }),
];

console.log("[taki:dev] Đã khởi động Control Plane (127.0.0.1:4010), Worker (127.0.0.1:4020) và Web UI (127.0.0.1:5173).");

function shutdown() {
  for (const c of children) {
    if (!c.killed) c.kill("SIGTERM");
  }
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
