import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createLogger } from "../src/logger.js";
import { readJsonl } from "../src/fsutil.js";
import { cleanup, tmpDir } from "./helpers.js";

const fixedNow = () => new Date("2026-01-01T00:00:00.000Z");

test("event logs step events to steps.jsonl and run.log", () => {
  const dir = tmpDir();
  const log = createLogger({ runsDir: dir, night: "2026-01-01", now: fixedNow });
  log.event("c1", {
    kind: "workflow.step.finished",
    nodeId: "analyst",
    attempt: 1,
    step: { startedAt: "2026-01-01T00:00:00.000Z", endedAt: "2026-01-01T00:00:01.500Z" },
  });
  const [row] = readJsonl(log.stepsFile);
  assert.equal(row.kind, "workflow.step.finished");
  assert.equal(row.cycleId, "c1");
  assert.equal(row.nodeId, "analyst");
  assert.equal(row.status, "succeeded");
  assert.equal(row.attempt, 1);
  assert.equal(row.durationMs, 1500);
  assert.equal(row.ts, "2026-01-01T00:00:00.000Z");
  const lines = fs.readFileSync(log.logFile, "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  assert.match(lines[0], /nodeId=analyst status=succeeded/);
  cleanup(dir);
});

test("event maps started, retrying and failed, and ignores other kinds", () => {
  const dir = tmpDir();
  const log = createLogger({ runsDir: dir, night: "n", now: fixedNow });
  assert.equal(log.event("c", { kind: "workflow.step.started", nodeId: "a" }).status, "started");
  assert.equal(log.event("c", { kind: "workflow.step.retrying", nodeId: "a" }).status, "retrying");
  assert.equal(log.event("c", { kind: "workflow.step.failed", nodeId: "a" }).status, "failed");
  assert.equal(log.event("c", { kind: "workflow.checkpointed" }), null);
  assert.equal(readJsonl(log.stepsFile).length, 3);
  cleanup(dir);
});

test("note writes a free-form entry", () => {
  const dir = tmpDir();
  const log = createLogger({ runsDir: dir, night: "n", now: fixedNow });
  log.note("cycle.failed", "c2", "boom");
  log.note("night.started", undefined, "hello");
  const rows = readJsonl(log.stepsFile);
  assert.equal(rows[0].message, "boom");
  assert.equal(rows[1].cycleId, undefined);
  assert.match(fs.readFileSync(log.logFile, "utf8"), /cycle.failed cycleId=c2 boom/);
  cleanup(dir);
});
