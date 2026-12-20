import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { openMemory, previousNights, saveNightSummary, summaryLine } from "../src/memory.js";
import {
  buildSummary,
  latestNotes,
  loadFindings,
  renderReport,
  reportPath,
  summarizeCoins,
  topAlerts,
  writeMorningReport,
} from "../src/report.js";
import { loadConfig } from "../src/config.js";
import { runNight } from "../src/night.js";
import { createRulesModel } from "../src/model.js";
import { findingsPath } from "../src/agents/analyst.js";
import { writeJsonAtomic } from "../src/fsutil.js";
import { cleanup, tmpDir } from "./helpers.js";

function market(coin, over = {}) {
  return { coin, markPx: 100, funding: 0.0001, openInterest: 1000, basisBps: 1, ...over };
}

function seedFindings(config, night) {
  const rows = [
    { cycle: 0, markets: [market("BTC"), market("ETH")], flags: [], notes: "calm" },
    {
      cycle: 1,
      markets: [market("BTC", { markPx: 101, funding: -0.0007, openInterest: 1100, basisBps: -30 }), market("ETH")],
      flags: [
        { coin: "BTC", type: "funding", value: -0.0007, threshold: 0.0005 },
        { coin: "BTC", type: "basis", value: -30, threshold: 25 },
      ],
      notes: "BTC funding is hot",
    },
  ];
  for (const r of rows) writeJsonAtomic(findingsPath(config.stateDir, night, r.cycle), { night, ...r });
  return rows;
}

test("memory keeps one summary per night and returns the last five others, newest first", async () => {
  const dir = tmpDir();
  const store = openMemory(dir);
  for (let day = 1; day <= 7; day += 1) {
    const night = `2026-03-0${day}`;
    await saveNightSummary(store, { night, cycles: 4, failedCycles: 0, alerts: day, hours: 2 });
  }
  assert.equal(await saveNightSummary(store, { night: "2026-03-03", cycles: 1, failedCycles: 0, alerts: 99, hours: 1 }), null);
  const history = await previousNights(store, "2026-03-07");
  assert.deepEqual(history.map((h) => h.night), ["2026-03-06", "2026-03-05", "2026-03-04", "2026-03-03", "2026-03-02"]);
  assert.equal(history[3].alerts, 3);
  assert.equal(summaryLine(history[0]), "2026-03-06: 4 cycles, 6 alerts");
  cleanup(dir);
});

test("summarizeCoins, topAlerts and latestNotes aggregate findings", () => {
  const dir = tmpDir();
  const config = loadConfig({ NIGHT_WATCH_HOME: dir }, dir);
  seedFindings(config, "n");
  const findings = loadFindings(config.stateDir, "n");
  const btc = summarizeCoins(findings).find((c) => c.coin === "BTC");
  assert.equal(btc.lastMark, 101);
  assert.equal(btc.peakFunding, -0.0007);
  assert.equal(btc.peakBasisBps, -30);
  assert.equal(btc.oiChangePct, 10);
  assert.equal(btc.alerts, 2);
  assert.equal(topAlerts(findings, 1)[0].type, "funding");
  assert.deepEqual(latestNotes(findings, 1), [{ cycle: 1, notes: "BTC funding is hot" }]);
  assert.deepEqual(loadFindings(config.stateDir, "missing"), []);
  cleanup(dir);
});

test("renderReport lists every required section", () => {
  const dir = tmpDir();
  const config = loadConfig({ NIGHT_WATCH_HOME: dir, CYCLE_MINUTES: "30" }, dir);
  seedFindings(config, "n");
  const cursor = { completed: [0, 1], failed: [2] };
  const summary = buildSummary({ config, night: "n", cursor });
  const text = renderReport(summary, [{ night: "m", cycles: 4, alerts: 2, hours: 2 }]);
  assert.match(text, /# Night Watch morning report: n/);
  assert.match(text, /Cycles completed: 2 \(failed: 1\)/);
  assert.match(text, /Hours covered: 1\.0/);
  assert.match(text, /Alerts: 2/);
  assert.match(text, /\| BTC \| 101\.0000 \| -0\.000700 \| 10\.00% \| -30\.00 \| 2 \|/);
  assert.match(text, /1\. BTC funding -0\.0007/);
  assert.match(text, /Cycle 1: BTC funding is hot/);
  assert.match(text, /\| m \| 4 \| 2 \| 2\.0 \|/);
  assert.match(text, /average of 2\.0 over the last 1/);
  cleanup(dir);
});

test("renderReport copes with an empty night and no history", () => {
  const text = renderReport({ night: "n", cycles: 0, failedCycles: 0, hours: 0, alerts: 0, coins: [], topAlerts: [], notes: [] }, []);
  assert.match(text, /No alerts\./);
  assert.match(text, /No analyst notes\./);
  assert.match(text, /No earlier nights in memory\./);
  const row = renderReport({ night: "n", cycles: 0, failedCycles: 0, hours: 0, alerts: 0, topAlerts: [], notes: [],
    coins: [{ coin: "X", lastMark: null, peakFunding: 0, peakBasisBps: 0, oiChangePct: null, alerts: 0 }] }, []);
  assert.match(row, /\| X \| n\/a \| 0\.000000 \| n\/a% \| 0\.00 \| 0 \|/);
});

test("a full fixture night writes the report, memory entry and compares with the next night", async () => {
  const dir = tmpDir();
  const config = loadConfig(
    { MARKET_SOURCE: "fixture", NIGHT_WATCH_HOME: dir, NIGHT_HOURS: "3", CYCLE_MINUTES: "30", FETCH_BACKOFF_MS: "1" },
    dir,
  );
  let t = Date.parse("2026-04-01T22:00:00Z");
  const clock = { now: () => new Date(t), sleep: async (ms) => { t += ms; } };
  const base = { config, model: createRulesModel(), ...clock };
  const first = await runNight({ ...base, night: "2026-04-01" });
  const report = fs.readFileSync(reportPath(config.runsDir, "2026-04-01"), "utf8");
  assert.match(report, /Cycles completed: 6/);
  assert.match(report, /No earlier nights in memory/);
  assert.equal(first.cursor.completed.length, 6);
  await runNight({ ...base, night: "2026-04-02", maxCycles: 2 });
  const second = fs.readFileSync(reportPath(config.runsDir, "2026-04-02"), "utf8");
  assert.match(second, /\| 2026-04-01 \| 6 \|/);
  cleanup(dir);
});

test("writeMorningReport logs through the logger and accepts an injected memory store", async () => {
  const dir = tmpDir();
  const config = loadConfig({ NIGHT_WATCH_HOME: dir }, dir);
  const notes = [];
  const logger = { note: (...args) => notes.push(args) };
  const out = await writeMorningReport({ config, night: "n", cursor: { completed: [], failed: [] }, logger, memory: openMemory(dir) });
  assert.equal(fs.existsSync(out.file), true);
  assert.equal(notes[0][0], "report.written");
  cleanup(dir);
});
