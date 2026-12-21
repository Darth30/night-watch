import test from "node:test";
import assert from "node:assert/strict";
import {
  cycleDueAt,
  loadCursor,
  loadSchedule,
  newCursor,
  nightIdFor,
  runNight,
  saveCursor,
  totalCycles,
} from "../src/night.js";
import { createRulesModel } from "../src/model.js";
import { loadConfig } from "../src/config.js";
import { createMarketSource } from "../src/market.js";
import { readJsonl } from "../src/fsutil.js";
import { cleanup, tmpDir } from "./helpers.js";

const START = new Date("2026-03-01T22:00:00.000Z");

function harness(extraEnv = {}) {
  const dir = tmpDir();
  const config = loadConfig(
    { MARKET_SOURCE: "fixture", NIGHT_WATCH_HOME: dir, FETCH_BACKOFF_MS: "1", CYCLE_MINUTES: "30", NIGHT_HOURS: "2", ...extraEnv },
    dir,
  );
  const clock = { t: START.getTime() };
  const sleeps = [];
  const deps = {
    config,
    model: createRulesModel(),
    night: "2026-03-01",
    now: () => new Date(clock.t),
    sleep: async (ms) => {
      sleeps.push(ms);
      clock.t += ms;
    },
    source: createMarketSource(config),
  };
  return { dir, config, clock, sleeps, deps };
}

test("helpers compute night ids, due times and totals", () => {
  assert.equal(nightIdFor(START), "2026-03-01");
  const cursor = newCursor("n", START.toISOString());
  assert.equal(cycleDueAt(cursor, 30, 2), START.getTime() + 3600000);
  assert.equal(totalCycles({ nightHours: 2, cycleMinutes: 30 }), 4);
  assert.equal(totalCycles({ nightHours: 2, cycleMinutes: 30 }, 2), 2);
  assert.equal(totalCycles({ nightHours: 2, cycleMinutes: 30 }, 99), 4);
});

test("a night waits for each cycle slot, finalizes once and writes the schedule last", async () => {
  const { dir, config, sleeps, deps } = harness();
  const order = [];
  const finalize = async ({ night }) => {
    order.push(`finalize:${night}:schedule=${loadSchedule(config.stateDir).lastNight}`);
  };
  const out = await runNight({ ...deps, maxCycles: 3, finalize });
  assert.deepEqual(sleeps, [30 * 60000, 30 * 60000]);
  assert.deepEqual(order, ["finalize:2026-03-01:schedule=null"]);
  const cursor = loadCursor(config.stateDir);
  assert.deepEqual(cursor.completed, [0, 1, 2]);
  assert.equal(cursor.done, true);
  assert.equal(cursor.nextCycle, 3);
  assert.equal(loadSchedule(config.stateDir).lastNight, "2026-03-01");
  assert.equal(out.alreadyDone, false);
  cleanup(dir);
});

test("running a finished night again says it already has a morning report", async () => {
  const { dir, deps } = harness();
  await runNight({ ...deps, maxCycles: 1 });
  const out = await runNight({ ...deps, maxCycles: 1 });
  assert.equal(out.alreadyDone, true);
  assert.match(out.message, /already has a morning report/);
  cleanup(dir);
});

test("a failing cycle is logged as cycle.failed and the night continues", async () => {
  const { dir, config, deps } = harness();
  const original = deps.source.fetch;
  deps.source.fetch = async (args) => {
    if (args.cycle === 1) throw new Error("exchange down");
    return original(args);
  };
  const out = await runNight({ ...deps, maxCycles: 3 });
  assert.deepEqual(out.cursor.completed, [0, 2]);
  assert.deepEqual(out.cursor.failed, [1]);
  const failed = readJsonl(out.stack.logger.stepsFile).filter((r) => r.kind === "cycle.failed");
  assert.equal(failed.length, 1);
  assert.match(failed[0].message, /exchange down|failed/);
  assert.equal(loadSchedule(config.stateDir).lastNight, "2026-03-01");
  cleanup(dir);
});

test("a restarted night continues from the cursor without redoing finished cycles", async () => {
  const { dir, config, clock, sleeps, deps } = harness();
  const cursor = newCursor("2026-03-01", START.toISOString());
  cursor.completed = [0, 1];
  cursor.nextCycle = 2;
  saveCursor(config.stateDir, cursor);
  clock.t = START.getTime() + 2 * 30 * 60000;
  const out = await runNight({ ...deps, maxCycles: 4 });
  assert.deepEqual(out.cursor.completed, [0, 1, 2, 3]);
  assert.equal(deps.source.calls, 2);
  assert.deepEqual(sleeps, [30 * 60000]);
  cleanup(dir);
});

test("a done cursor with no schedule is finalized without running cycles", async () => {
  const { dir, config, deps } = harness();
  const cursor = newCursor("2026-03-01", START.toISOString());
  cursor.done = true;
  cursor.nextCycle = 4;
  saveCursor(config.stateDir, cursor);
  let finalized = 0;
  await runNight({ ...deps, finalize: async () => { finalized += 1; } });
  assert.equal(finalized, 1);
  assert.equal(deps.source.calls, 0);
  assert.equal(loadSchedule(config.stateDir).lastNight, "2026-03-01");
  cleanup(dir);
});

test("run without a night resumes an unfinished night after the UTC date changed", async () => {
  const { dir, config, clock, deps } = harness();
  const cursor = newCursor("2026-03-01", START.toISOString());
  cursor.completed = [0, 1];
  cursor.nextCycle = 2;
  saveCursor(config.stateDir, cursor);
  clock.t = Date.parse("2026-03-02T03:00:00.000Z");
  delete deps.night;
  const out = await runNight({ ...deps, maxCycles: 4 });
  assert.equal(out.night, "2026-03-01");
  assert.equal(out.cursor.startedAt, START.toISOString());
  assert.deepEqual(out.cursor.completed, [0, 1, 2, 3]);
  assert.equal(deps.source.calls, 2);
  assert.equal(loadSchedule(config.stateDir).lastNight, "2026-03-01");

  const next = await runNight({ ...deps, maxCycles: 1 });
  assert.equal(next.night, "2026-03-02");
  cleanup(dir);
});

test("run without a night writes the missing report of an earlier done night", async () => {
  const { dir, config, clock, deps } = harness();
  const cursor = newCursor("2026-03-01", START.toISOString());
  cursor.done = true;
  saveCursor(config.stateDir, cursor);
  clock.t = Date.parse("2026-03-02T22:00:00.000Z");
  delete deps.night;
  const out = await runNight(deps);
  assert.equal(out.night, "2026-03-01");
  assert.equal(deps.source.calls, 0);
  assert.equal(loadSchedule(config.stateDir).lastNight, "2026-03-01");
  cleanup(dir);
});

test("a new night replaces a cursor of another night; night id defaults to the clock date", async () => {
  const { dir, config, deps } = harness();
  saveCursor(config.stateDir, newCursor("old", START.toISOString()));
  const out = await runNight({ ...deps, night: "fresh", maxCycles: 1 });
  assert.equal(out.cursor.night, "fresh");
  const rest = { ...deps };
  delete rest.night;
  const auto = await runNight({ ...rest, maxCycles: 1, now: () => new Date("2026-05-05T01:00:00Z") });
  assert.equal(auto.night, "2026-05-05");
  cleanup(dir);
});
