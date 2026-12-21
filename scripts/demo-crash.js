// Demo: SIGKILL a cycle during the analyst step, restart it, and show which steps re-ran.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.js";
import { createStack } from "../src/cycle.js";
import { readJsonl } from "../src/fsutil.js";
import { createRulesModel } from "../src/model.js";

const HANGING = fileURLToPath(new URL("./hanging-night.js", import.meta.url));

export function demoConfig(home) {
  const env = { MARKET_SOURCE: "fixture", NIGHT_WATCH_HOME: home, FETCH_BACKOFF_MS: "1" };
  return loadConfig(env, home);
}

function startedNodes(stepsFile, cycleId) {
  return readJsonl(stepsFile)
    .filter((r) => r.kind === "workflow.step.started" && r.cycleId === cycleId)
    .map((r) => r.nodeId);
}

function waitFor(check, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      try {
        if (check()) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() > deadline) {
          throw new Error(`timed out waiting for ${label}`);
        }
      } catch (error) {
        // A throw out of a timer would skip the caller's cleanup.
        clearInterval(timer);
        reject(error);
      }
    }, 25);
  });
}

// The IPC channel closes when this process dies, however it dies, and the child then exits.
export function spawnHanging({ home, night, cycle }) {
  const env = { ...process.env, MARKET_SOURCE: "fixture", NIGHT_WATCH_HOME: home, FETCH_BACKOFF_MS: "1" };
  return spawn(process.execPath, [HANGING, night, String(cycle)], { env, stdio: ["ignore", "ignore", "ignore", "ipc"] });
}

export async function spawnAndKill({ home, night, cycle, timeoutMs = 20000, onSpawn }) {
  const config = demoConfig(home);
  const stepsFile = path.join(config.runsDir, night, "steps.jsonl");
  const cycleId = `${night}#${cycle}`;
  const child = spawnHanging({ home, night, cycle });
  onSpawn?.(child);
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  try {
    await waitFor(() => startedNodes(stepsFile, cycleId).includes("analyst"), timeoutMs, "analyst to start");
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
  return exited;
}

export async function resumeCycle({ home, night, cycle }) {
  const config = demoConfig(home);
  const { runner, logger, source } = createStack({ config, model: createRulesModel(), night });
  const before = readJsonl(logger.stepsFile).length;
  await runner.runCycle(night, cycle);
  const rows = readJsonl(logger.stepsFile).slice(before);
  const resumed = rows.find((r) => r.kind === "cycle.resumed");
  const reran = rows.filter((r) => r.kind === "workflow.step.started").map((r) => r.nodeId);
  return { resumed, reran, marketCalls: source.calls };
}

export async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nw-demo-"));
  console.log(`demo home: ${home}`);
  const exit = await spawnAndKill({ home, night: "demo", cycle: 0 });
  console.log(`killed child during analyst (signal ${exit.signal})`);
  const result = await resumeCycle({ home, night: "demo", cycle: 0 });
  console.log(`log: ${result.resumed ? result.resumed.message : "no resume"}`);
  console.log(`steps that re-ran after restart: ${result.reran.join(", ")}`);
  console.log(`market source calls after restart: ${result.marketCalls}`);
  fs.rmSync(home, { recursive: true, force: true });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
