import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createCycleRunner } from "../src/cycle.js";
import { createCheckpointStore } from "../src/checkpoint.js";
import { createLogger } from "../src/logger.js";
import { createMarketSource } from "../src/market.js";
import { createRulesModel } from "../src/model.js";
import { loadConfig } from "../src/config.js";
import { readJson, readJsonl } from "../src/fsutil.js";
import { findingsPath } from "../src/agents/analyst.js";
import { snapshotPath } from "../src/agents/scout.js";
import { cleanup, tmpDir } from "./helpers.js";

function setup(extraEnv = {}) {
  const dir = tmpDir();
  const config = loadConfig({ MARKET_SOURCE: "fixture", NIGHT_WATCH_HOME: dir, FETCH_BACKOFF_MS: "1", ...extraEnv }, dir);
  const source = createMarketSource(config);
  const logger = createLogger({ runsDir: config.runsDir, night: "n" });
  const checkpoints = createCheckpointStore(config.stateDir);
  const runner = createCycleRunner({ config, source, model: createRulesModel(), logger, checkpoints });
  return { dir, config, source, logger, checkpoints, runner };
}

test("a cycle runs every step in order and writes snapshot and findings", async () => {
  const { dir, config, logger, checkpoints, runner } = setup();
  await runner.runCycle("n", 3);
  const started = readJsonl(logger.stepsFile)
    .filter((r) => r.kind === "workflow.step.started")
    .map((r) => r.nodeId);
  assert.deepEqual(started, ["input", "fetch_markets", "save_snapshot", "score_risk", "analyst", "append_findings", "final"]);
  assert.equal(readJson(snapshotPath(config.stateDir, "n", 3)).rows.length, 4);
  const findings = readJson(findingsPath(config.stateDir, "n", 3));
  assert.equal(findings.cycle, 3);
  assert.equal(typeof findings.notes, "string");
  assert.ok(findings.notes.length > 0);
  assert.equal(checkpoints.load("n#3"), null);
  assert.equal(fs.existsSync(checkpoints.history), true);
  cleanup(dir);
});

test("fetch_markets retries and then succeeds", async () => {
  const { dir, source, logger, runner } = setup();
  const original = source.fetch;
  let failures = 2;
  source.fetch = async (args) => {
    if (failures-- > 0) throw new Error("flaky");
    return original(args);
  };
  await runner.runCycle("n", 0);
  const rows = readJsonl(logger.stepsFile).filter((r) => r.nodeId === "fetch_markets");
  assert.equal(rows.filter((r) => r.status === "retrying").length, 2);
  cleanup(dir);
});

test("a cycle that keeps failing throws with the step failure", async () => {
  const { dir, source, runner, checkpoints } = setup();
  source.fetch = async () => {
    throw new Error("exchange down");
  };
  await assert.rejects(runner.runCycle("n", 0), /n#0 failed/);
  assert.notEqual(checkpoints.load("n#0"), null);
  cleanup(dir);
});

test("resuming from the checkpoint before analyst re-runs only the remaining steps", async () => {
  const { dir, source, logger, checkpoints, runner } = setup();
  await runner.runCycle("n", 1);
  const saved = readJsonl(checkpoints.history).find((r) => r.checkpoint.nextNodeIds[0] === "analyst");
  checkpoints.save("n#1", saved.checkpoint);
  const callsBefore = source.calls;
  const mark = readJsonl(logger.stepsFile).length;
  await runner.runCycle("n", 1);
  const rows = readJsonl(logger.stepsFile).slice(mark);
  assert.match(rows.find((r) => r.kind === "cycle.resumed").message, /^superstep \d+ next \[analyst\]$/);
  const started = rows.filter((r) => r.kind === "workflow.step.started").map((r) => r.nodeId);
  assert.deepEqual(started, ["analyst", "append_findings", "final"]);
  assert.equal(source.calls, callsBefore);
  cleanup(dir);
});
