import path from "node:path";
import { appendJsonl, appendLine } from "./fsutil.js";

const STEP_EVENTS = new Set([
  "workflow.step.started",
  "workflow.step.finished",
  "workflow.step.failed",
  "workflow.step.retrying",
]);

function describe(entry) {
  const parts = [entry.ts, entry.kind];
  for (const key of ["cycleId", "nodeId", "status", "attempt", "durationMs"]) {
    if (entry[key] !== undefined) parts.push(`${key}=${entry[key]}`);
  }
  if (entry.message) parts.push(entry.message);
  return parts.join(" ");
}

function stepDuration(event) {
  const step = event.step;
  if (!step || !step.startedAt || !step.endedAt) return undefined;
  return Date.parse(step.endedAt) - Date.parse(step.startedAt);
}

function statusOf(event) {
  if (event.kind.endsWith(".started")) return "started";
  if (event.kind.endsWith(".finished")) return "succeeded";
  if (event.kind.endsWith(".retrying")) return "retrying";
  return "failed";
}

export function stepsPath(runsDir, night) {
  return path.join(runsDir, night, "steps.jsonl");
}

export function createLogger({ runsDir, night, now = () => new Date() }) {
  const dir = path.join(runsDir, night);
  const stepsFile = stepsPath(runsDir, night);
  const logFile = path.join(dir, "run.log");

  function write(entry) {
    const full = { ts: now().toISOString(), ...entry };
    appendJsonl(stepsFile, full);
    appendLine(logFile, describe(full));
    return full;
  }

  function note(kind, cycleId, message) {
    return write({ kind, cycleId, message });
  }

  function event(cycleId, evt) {
    if (!STEP_EVENTS.has(evt.kind)) return null;
    return write({
      kind: evt.kind,
      cycleId,
      nodeId: evt.nodeId,
      status: statusOf(evt),
      attempt: evt.attempt,
      durationMs: stepDuration(evt),
    });
  }

  return { dir, stepsFile, logFile, event, note };
}
