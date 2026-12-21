import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { demoConfig, resumeCycle, spawnAndKill } from "../scripts/demo-crash.js";
import { createCheckpointStore } from "../src/checkpoint.js";
import { appendLine, readJsonl } from "../src/fsutil.js";
import { cleanup, tmpDir } from "./helpers.js";

const DEMO = new URL("../scripts/demo-crash.js", import.meta.url).href;

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

async function until(check, label) {
  const deadline = Date.now() + 20000;
  while (!check()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${label}`);
    await delay(25);
  }
}

// A separate process that owns a hanging child, so the test can interrupt the owner.
function spawnOwner(home) {
  const script = `
    import { spawnHanging } from ${JSON.stringify(DEMO)};
    const child = spawnHanging({ home: ${JSON.stringify(home)}, night: "owned", cycle: 0 });
    console.log(child.pid);
  `;
  return spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGKILL"]) {
  test(`the hanging child stops when its parent is ended by ${signal}`, async () => {
    const home = tmpDir("nw-orphan-");
    const owner = spawnOwner(home);
    let pid;
    try {
      owner.stdout.once("data", (chunk) => {
        pid = Number(chunk);
      });
      const stepsFile = path.join(demoConfig(home).runsDir, "owned", "steps.jsonl");
      await until(() => pid && readJsonl(stepsFile).some((r) => r.nodeId === "analyst"), "the child to hang");
      assert.equal(isRunning(pid), true);
      owner.kill(signal);
      await until(() => !isRunning(pid), "the child to exit");
    } finally {
      owner.kill("SIGKILL");
      if (pid && isRunning(pid)) process.kill(pid, "SIGKILL");
      cleanup(home);
    }
  });
}

test("the hanging child is stopped when waiting for the analyst times out", async () => {
  const home = tmpDir("nw-crash-");
  let child;
  const onSpawn = (spawned) => {
    child = spawned;
  };
  await assert.rejects(spawnAndKill({ home, night: "late", cycle: 0, timeoutMs: 0, onSpawn }), /timed out/);
  assert.equal(child.signalCode, "SIGKILL");
  cleanup(home);
});

test("the hanging child is stopped when reading the step log fails", async () => {
  const home = tmpDir("nw-crash-");
  appendLine(path.join(demoConfig(home).runsDir, "torn", "steps.jsonl"), "{not json");
  let child;
  const onSpawn = (spawned) => {
    child = spawned;
  };
  await assert.rejects(spawnAndKill({ home, night: "torn", cycle: 0, onSpawn }), SyntaxError);
  assert.equal(child.signalCode, "SIGKILL");
  cleanup(home);
});

test("SIGKILL during analyst: restart resumes at analyst without refetching", async () => {
  const home = tmpDir("nw-crash-");
  const night = "crash-night";
  const exit = await spawnAndKill({ home, night, cycle: 0 });
  assert.equal(exit.signal, "SIGKILL");

  const config = demoConfig(home);
  const stepsFile = path.join(config.runsDir, night, "steps.jsonl");
  const killed = readJsonl(stepsFile).filter((r) => r.kind === "workflow.step.started");
  assert.equal(killed.filter((r) => r.nodeId === "fetch_markets").length, 1);
  assert.notEqual(createCheckpointStore(config.stateDir).load("crash-night#0"), null);

  const result = await resumeCycle({ home, night, cycle: 0 });
  assert.match(result.resumed.message, /next \[analyst\]$/);
  assert.equal(result.resumed.kind, "cycle.resumed");
  assert.deepEqual(result.reran, ["analyst", "append_findings", "final"]);
  assert.equal(result.marketCalls, 0);
  assert.equal(createCheckpointStore(config.stateDir).load("crash-night#0"), null);
  cleanup(home);
});
