import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
for (const name of [".env.local", ".env"]) {
  const envPath = resolve(import.meta.dirname, "..", name);
  if (existsSync(envPath)) process.loadEnvFile(envPath);
}
const built = process.argv.includes("--built");
const children = [
  spawn(
    process.execPath,
    built
      ? ["apps/api/dist/server.mjs"]
      : ["--import", "tsx", "apps/api/src/server.ts"],
    {
      stdio: ["inherit", "inherit", "inherit", "ipc"],
      cwd: resolve(import.meta.dirname, ".."),
    },
  ),
  spawn(
    process.execPath,
    [
      resolve(import.meta.dirname, "../node_modules/next/dist/bin/next"),
      built ? "start" : "dev",
      "apps/web",
      "--hostname",
      "127.0.0.1",
      "--port",
      "3000",
    ],
    { stdio: "inherit" },
  ),
];
let stopping = false;
children[0].on("message", (message) => {
  if (stopping && message?.type === "ready" && children[0].connected)
    children[0].send("shutdown");
});
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  // Windows process termination does not reliably deliver SIGTERM. Ask the API
  // over IPC so it checkpoints/closes local Postgres before exiting.
  if (children[0].connected) children[0].send("shutdown");
  else children[0].kill();
  children[1].kill();
}
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
process.on("message", (message) => {
  if (message === "shutdown") stop();
});
for (const child of children)
  child.on("exit", (code) => {
    stop(code ?? 1);
  });
