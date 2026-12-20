import path from "node:path";
import { FileMemoryStore } from "@future-agi/omega-memory";

export const MEMORY_AGENT_ID = "night-watch";
export const SUMMARY_TAG = "night-summary";
const SCOPE = "agent";

export function openMemory(stateDir) {
  return new FileMemoryStore(path.join(stateDir, "memory.json"));
}

function isSummary(record) {
  return Array.isArray(record.tags) && record.tags.includes(SUMMARY_TAG);
}

async function allSummaries(store) {
  const records = await store.list(SCOPE);
  return records.filter(isSummary).filter((r) => r.agentId === MEMORY_AGENT_ID);
}

export function summaryLine(summary) {
  return `${summary.night}: ${summary.cycles} cycles, ${summary.alerts} alerts`;
}

export async function saveNightSummary(store, summary) {
  const existing = await allSummaries(store);
  if (existing.some((r) => r.metadata.night === summary.night)) return null;
  return store.put({
    kind: "episodic",
    scope: SCOPE,
    agentId: MEMORY_AGENT_ID,
    content: summaryLine(summary),
    tags: [SUMMARY_TAG],
    importance: 0.5,
    metadata: {
      night: summary.night,
      cycles: summary.cycles,
      failedCycles: summary.failedCycles,
      alerts: summary.alerts,
      hours: summary.hours,
    },
  });
}

export async function previousNights(store, night, limit = 5) {
  const records = await allSummaries(store);
  return records
    .map((r) => r.metadata)
    .filter((meta) => meta.night !== night)
    .sort((a, b) => (a.night < b.night ? 1 : -1))
    .slice(0, limit);
}
