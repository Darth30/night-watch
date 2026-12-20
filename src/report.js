import fs from "node:fs";
import path from "node:path";
import { readJson, writeTextAtomic } from "./fsutil.js";
import { openMemory, previousNights, saveNightSummary } from "./memory.js";

const TOP_ALERTS = 5;
const LATEST_NOTES = 3;

export function loadFindings(stateDir, night) {
  const dir = path.join(stateDir, "findings", night);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => readJson(path.join(dir, name)))
    .sort((a, b) => a.cycle - b.cycle);
}

function fmt(value, digits) {
  if (value === null || value === undefined || Number.isNaN(value)) return "n/a";
  return Number(value).toFixed(digits);
}

function larger(current, candidate) {
  return Math.abs(candidate) > Math.abs(current) ? candidate : current;
}

function emptyCoin(coin) {
  return { coin, lastMark: null, peakFunding: 0, firstOi: null, lastOi: null, peakBasisBps: 0, alerts: 0 };
}

function foldMarket(entry, market) {
  entry.lastMark = market.markPx;
  entry.peakFunding = larger(entry.peakFunding, market.funding);
  entry.peakBasisBps = larger(entry.peakBasisBps, market.basisBps);
  if (entry.firstOi === null) entry.firstOi = market.openInterest;
  entry.lastOi = market.openInterest;
}

function oiChangeOvernight(entry) {
  if (!entry.firstOi) return null;
  return ((entry.lastOi - entry.firstOi) / entry.firstOi) * 100;
}

export function summarizeCoins(findings) {
  const coins = new Map();
  const slot = (coin) => coins.get(coin) || coins.set(coin, emptyCoin(coin)).get(coin);
  for (const finding of findings) {
    for (const market of finding.markets) foldMarket(slot(market.coin), market);
    for (const flag of finding.flags) slot(flag.coin).alerts += 1;
  }
  return [...coins.values()].map((entry) => ({ ...entry, oiChangePct: oiChangeOvernight(entry) }));
}

function severity(flag) {
  return flag.threshold ? Math.abs(flag.value) / flag.threshold : 0;
}

export function topAlerts(findings, limit = TOP_ALERTS) {
  const all = findings.flatMap((f) => f.flags.map((flag) => ({ ...flag, cycle: f.cycle })));
  return all.sort((a, b) => severity(b) - severity(a)).slice(0, limit);
}

export function latestNotes(findings, limit = LATEST_NOTES) {
  return findings
    .filter((f) => f.notes)
    .slice(-limit)
    .map((f) => ({ cycle: f.cycle, notes: f.notes }));
}

export function buildSummary({ config, night, cursor }) {
  const findings = loadFindings(config.stateDir, night);
  return {
    night,
    cycles: cursor.completed.length,
    failedCycles: cursor.failed.length,
    hours: (cursor.completed.length * config.cycleMinutes) / 60,
    alerts: findings.reduce((sum, f) => sum + f.flags.length, 0),
    coins: summarizeCoins(findings),
    topAlerts: topAlerts(findings),
    notes: latestNotes(findings),
  };
}

function coinRow(c) {
  const cells = [
    c.coin,
    fmt(c.lastMark, 4),
    fmt(c.peakFunding, 6),
    `${fmt(c.oiChangePct, 2)}%`,
    fmt(c.peakBasisBps, 2),
    String(c.alerts),
  ];
  return `| ${cells.join(" | ")} |`;
}

function headerSection(summary) {
  return [
    `# Night Watch morning report: ${summary.night}`,
    "",
    `- Cycles completed: ${summary.cycles} (failed: ${summary.failedCycles})`,
    `- Hours covered: ${fmt(summary.hours, 1)}`,
    `- Alerts: ${summary.alerts}`,
  ];
}

function marketSection(summary) {
  const head = [
    "",
    "## Markets",
    "",
    "| Coin | Last mark | Peak funding | OI change overnight | Peak basis (bps) | Alerts |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  return [...head, ...summary.coins.map(coinRow)];
}

function alertLine(alert, index) {
  const detail = `${alert.coin} ${alert.type} ${alert.value} (threshold ${alert.threshold})`;
  return `${index + 1}. ${detail}, cycle ${alert.cycle}`;
}

function alertSection(summary) {
  const lines = summary.topAlerts.length ? summary.topAlerts.map(alertLine) : ["No alerts."];
  return ["", "## Top alerts", "", ...lines];
}

function notesSection(summary) {
  const lines = summary.notes.length
    ? summary.notes.map((n) => `- Cycle ${n.cycle}: ${n.notes}`)
    : ["No analyst notes."];
  return ["", "## Latest analyst notes", "", ...lines];
}

function historyRow(entry) {
  return `| ${entry.night} | ${entry.cycles} | ${entry.alerts} | ${fmt(entry.hours, 1)} |`;
}

function comparisonSection(summary, history) {
  if (history.length === 0) return ["", "## Comparison with previous nights", "", "No earlier nights in memory."];
  const average = history.reduce((sum, h) => sum + h.alerts, 0) / history.length;
  const head = ["| Night | Cycles | Alerts | Hours |", "| --- | --- | --- | --- |"];
  const verdict = `This night: ${summary.alerts} alerts versus an average of ${fmt(average, 1)} over the last ${history.length}.`;
  return ["", "## Comparison with previous nights", "", verdict, "", ...head, ...history.map(historyRow)];
}

export function renderReport(summary, history) {
  const sections = [
    headerSection(summary),
    marketSection(summary),
    alertSection(summary),
    notesSection(summary),
    comparisonSection(summary, history),
  ];
  return `${sections.flat().join("\n")}\n`;
}

export function reportPath(runsDir, night) {
  return path.join(runsDir, night, "morning-report.md");
}

export async function writeMorningReport({ config, night, cursor, logger, memory }) {
  const store = memory || openMemory(config.stateDir);
  const summary = buildSummary({ config, night, cursor });
  const history = await previousNights(store, night);
  const file = reportPath(config.runsDir, night);
  writeTextAtomic(file, renderReport(summary, history));
  await saveNightSummary(store, summary);
  if (logger) logger.note("report.written", undefined, file);
  return { file, summary, history };
}
