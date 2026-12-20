import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { demoConfig, resumeCycle, spawnAndKill } from "../scripts/demo-crash.js";
import { createCheckpointStore } from "../src/checkpoint.js";
import { readJsonl } from "../src/fsutil.js";
import { cleanup, tmpDir } from "./helpers.js";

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
