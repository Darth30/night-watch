import fs from "node:fs";
import path from "node:path";
import { tool } from "@future-agi/omega-core";
import { readJson, writeJsonAtomic } from "../fsutil.js";

export const SCOUT_AGENT_ID = "scout";

export function snapshotPath(stateDir, night, cycle) {
  return path.join(stateDir, "snapshots", night, `${cycle}.json`);
}

export function loadPreviousSnapshot(stateDir, night, cycle) {
  for (let n = cycle - 1; n >= 0; n -= 1) {
    const snap = readJson(snapshotPath(stateDir, night, n));
    if (snap) return snap;
  }
  return null;
}

export function createScoutTools({ config, source }) {
  const fetchMarkets = tool({
    name: "fetch_markets",
    description: "Fetch read-only perp market data for the watchlist.",
    inputSchema: { night: "string", cycle: "number" },
    annotations: { readOnly: true, idempotent: true, openWorld: true },
    mutating: false,
    async execute({ cycle }) {
      const rows = await source.fetch({ cycle });
      return { rows, fetchedAt: new Date().toISOString() };
    },
  });

  const saveSnapshot = tool({
    name: "save_snapshot",
    description: "Write the market snapshot for this cycle. Overwrite-safe.",
    inputSchema: { night: "string", cycle: "number", rows: "array" },
    annotations: { readOnly: false, idempotent: true, openWorld: false },
    mutating: true,
    execute({ night, cycle, rows }) {
      const file = snapshotPath(config.stateDir, night, cycle);
      writeJsonAtomic(file, { night, cycle, savedAt: new Date().toISOString(), rows });
      return { path: file, count: rows.length };
    },
  });

  return [fetchMarkets, saveSnapshot];
}

export function listSnapshots(stateDir, night) {
  const dir = path.join(stateDir, "snapshots", night);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => readJson(path.join(dir, name)))
    .sort((a, b) => a.cycle - b.cycle);
}
