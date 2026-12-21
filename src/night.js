import path from "node:path";
import { cyclesPerNight } from "./config.js";
import { createStack } from "./cycle.js";
import { readJson, writeJsonAtomic } from "./fsutil.js";
import { writeMorningReport } from "./report.js";

const MINUTE_MS = 60_000;

export function nightIdFor(date) {
  return date.toISOString().slice(0, 10);
}

export function cursorFile(stateDir) {
  return path.join(stateDir, "night.json");
}

export function scheduleFile(stateDir) {
  return path.join(stateDir, "nightly.schedule.json");
}

export function loadCursor(stateDir) {
  return readJson(cursorFile(stateDir));
}

export function saveCursor(stateDir, cursor) {
  writeJsonAtomic(cursorFile(stateDir), cursor);
}

export function loadSchedule(stateDir) {
  return readJson(scheduleFile(stateDir), { lastNight: null, lastRunAt: null });
}

export function newCursor(night, startedAt) {
  return { night, startedAt, nextCycle: 0, completed: [], failed: [], done: false };
}

export function cycleDueAt(cursor, cycleMinutes, cycle) {
  return Date.parse(cursor.startedAt) + cycle * cycleMinutes * MINUTE_MS;
}

export function totalCycles(config, maxCycles) {
  const planned = cyclesPerNight(config);
  return maxCycles ? Math.min(planned, maxCycles) : planned;
}

function pickCursor({ config, night, now }) {
  const existing = loadCursor(config.stateDir);
  if (existing && existing.night === night) return { cursor: existing, resumed: true };
  return { cursor: newCursor(night, now().toISOString()), resumed: false };
}

// A night is unfinished until its morning report is written, whatever today's date is.
function unfinishedNight(config) {
  const cursor = loadCursor(config.stateDir);
  return cursor && !alreadyReported(config, cursor.night) ? cursor.night : null;
}

async function waitUntilDue({ cursor, config, cycle, now, sleep }) {
  const wait = cycleDueAt(cursor, config.cycleMinutes, cycle) - now().getTime();
  if (wait > 0) await sleep(wait);
}

async function runOneCycle({ stack, cursor, cycle }) {
  try {
    await stack.runner.runCycle(cursor.night, cycle);
    cursor.completed.push(cycle);
  } catch (error) {
    stack.logger.note("cycle.failed", `${cursor.night}#${cycle}`, error.message);
    cursor.failed.push(cycle);
  }
  cursor.nextCycle = cycle + 1;
}

function markDone(config, cursor) {
  cursor.done = true;
  saveCursor(config.stateDir, cursor);
}

async function completeNight({ config, cursor, stack, finalize, now }) {
  await finalize({ config, night: cursor.night, cursor, logger: stack.logger });
  const lastRunAt = now().toISOString();
  writeJsonAtomic(scheduleFile(config.stateDir), { lastNight: cursor.night, lastRunAt });
  stack.logger.note("night.finished", undefined, `${cursor.night} morning report written`);
}

export function alreadyReported(config, night) {
  return loadSchedule(config.stateDir).lastNight === night;
}

export async function runNight(deps) {
  const { config, model, maxCycles, source, finalize = writeMorningReport } = deps;
  const now = deps.now || (() => new Date());
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const night = deps.night || unfinishedNight(config) || nightIdFor(now());
  if (alreadyReported(config, night)) {
    return { night, alreadyDone: true, message: `night ${night} already has a morning report` };
  }
  const stack = createStack({ config, model, night, source });
  const { cursor, resumed } = pickCursor({ config, night, now });
  const total = totalCycles(config, maxCycles);
  if (!resumed) stack.logger.note("night.started", undefined, `${night} cycles=${total}`);
  for (let cycle = cursor.nextCycle; cycle < total && !cursor.done; cycle += 1) {
    await waitUntilDue({ cursor, config, cycle, now, sleep });
    await runOneCycle({ stack, cursor, cycle });
    saveCursor(config.stateDir, cursor);
  }
  markDone(config, cursor);
  await completeNight({ config, cursor, stack, finalize, now });
  return { night, alreadyDone: false, cursor, stack };
}
