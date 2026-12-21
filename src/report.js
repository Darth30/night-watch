import fs from "node:fs";
import path from "node:path";
import { readJson, readJsonl, writeTextAtomic } from "./fsutil.js";
import { stepsPath } from "./logger.js";
import { openMemory, previousNights, saveNightSummary } from "./memory.js";

const TOP_ALERTS = 5;
const LATEST_NOTES = 3;
const HOUR_MS = 3_600_000;

// One entry per alert rule: its limit in the config and the coin's largest reading of the night.
const ALERT_RULES = [
  { type: "funding", name: "funding rate", limitKey: "fundingAlert", peakKey: "peakFunding", digits: 6 },
  { type: "oi_spike", name: "one-cycle open-interest jump", limitKey: "oiSpikePct", peakKey: "peakOiStepPct", digits: 2 },
  { type: "basis", name: "gap to the oracle price", limitKey: "basisBps", peakKey: "peakBasisBps", digits: 2 },
];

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
  return {
    coin,
    firstMark: null,
    lastMark: null,
    peakFunding: 0,
    firstOi: null,
    lastOi: null,
    peakOiStepPct: null,
    peakBasisBps: 0,
    alerts: 0,
  };
}

function foldMarket(entry, market) {
  if (entry.firstMark === null) entry.firstMark = market.markPx;
  entry.lastMark = market.markPx;
  if (Number.isFinite(market.oiChangePct)) {
    entry.peakOiStepPct = larger(entry.peakOiStepPct ?? 0, market.oiChangePct);
  }
  entry.peakFunding = larger(entry.peakFunding, market.funding);
  entry.peakBasisBps = larger(entry.peakBasisBps, market.basisBps);
  if (entry.firstOi === null) entry.firstOi = market.openInterest;
  entry.lastOi = market.openInterest;
}

function oiChangeOvernight(entry) {
  if (!entry.firstOi) return null;
  return ((entry.lastOi - entry.firstOi) / entry.firstOi) * 100;
}

function priceChange(entry) {
  if (!entry.firstMark) return null;
  return ((entry.lastMark - entry.firstMark) / entry.firstMark) * 100;
}

export function summarizeCoins(findings) {
  const coins = new Map();
  const slot = (coin) => coins.get(coin) || coins.set(coin, emptyCoin(coin)).get(coin);
  for (const finding of findings) {
    for (const market of finding.markets) foldMarket(slot(market.coin), market);
    for (const flag of finding.flags) slot(flag.coin).alerts += 1;
  }
  return [...coins.values()].map((entry) => ({
    ...entry,
    priceChangePct: priceChange(entry),
    oiChangePct: oiChangeOvernight(entry),
  }));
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

// Real time from the first to the last cycle entry in the night's log; null without a log.
export function loggedHours(runsDir, night) {
  const times = readJsonl(stepsPath(runsDir, night))
    .filter((entry) => entry.cycleId)
    .map((entry) => Date.parse(entry.ts));
  if (times.length === 0) return null;
  return (times.reduce((a, b) => Math.max(a, b)) - times.reduce((a, b) => Math.min(a, b))) / HOUR_MS;
}

export function buildSummary({ config, night, cursor }) {
  const findings = loadFindings(config.stateDir, night);
  return {
    night,
    cycles: cursor.completed.length,
    failedCycles: cursor.failed.length,
    hours: loggedHours(config.runsDir, night),
    limits: Object.fromEntries(ALERT_RULES.map((rule) => [rule.limitKey, config[rule.limitKey]])),
    alerts: findings.reduce((sum, f) => sum + f.flags.length, 0),
    coins: summarizeCoins(findings),
    topAlerts: topAlerts(findings),
    notes: latestNotes(findings),
  };
}

function signedPct(value) {
  if (value === null || value === undefined) return "n/a";
  return `${value > 0 ? "+" : ""}${fmt(value, 2)}%`;
}

function coinRow(c) {
  const cells = [
    c.coin,
    fmt(c.firstMark, 4),
    fmt(c.lastMark, 4),
    signedPct(c.priceChangePct),
    fmt(c.peakFunding, 6),
    `${fmt(c.oiChangePct, 2)}%`,
    fmt(c.peakBasisBps, 2),
    String(c.alerts),
  ];
  return `| ${cells.join(" | ")} |`;
}

// Share of each alert limit that each coin reached, as a ratio (1 means at the limit).
function closeness(summary) {
  return summary.coins.flatMap((coin) =>
    ALERT_RULES.map((rule) => {
      const limit = summary.limits?.[rule.limitKey];
      const reading = coin[rule.peakKey];
      const peak = Number.isFinite(reading) ? Math.abs(reading) : null;
      const ratio = peak !== null && limit > 0 ? peak / limit : null;
      return { coin: coin.coin, rule, peak, limit, ratio };
    }),
  );
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function watchSentence(summary) {
  const span = Number.isFinite(summary.hours) ? ` over ${fmt(summary.hours, 1)} hours` : "";
  const flagged = summary.coins.filter((c) => c.alerts > 0).map((c) => c.coin);
  const outcome = summary.alerts ? `${plural(summary.alerts, "alert")} on ${flagged.join(", ")}` : "no alerts";
  return `Night Watch followed ${plural(summary.coins.length, "coin")}${span} and raised ${outcome}.`;
}

function moveSentence(summary) {
  const moved = summary.coins.filter((c) => Number.isFinite(c.priceChangePct));
  if (moved.length === 0) return null;
  const top = moved.reduce((a, b) => (larger(a.priceChangePct, b.priceChangePct) === a.priceChangePct ? a : b));
  if (top.priceChangePct === 0) return "No price changed overnight.";
  const direction = top.priceChangePct > 0 ? "up" : "down";
  return `The biggest price move was ${top.coin}, ${direction} ${fmt(Math.abs(top.priceChangePct), 2)}%.`;
}

function alertSentence(summary) {
  if (summary.alerts) {
    const [top] = summary.topAlerts;
    const rule = ALERT_RULES.find((r) => r.type === top?.type);
    if (!rule) return null;
    return `The strongest alert was the ${top.coin} ${rule.name}, at ${fmt(severity(top), 1)} times its limit.`;
  }
  const known = closeness(summary).filter((c) => c.ratio !== null);
  if (known.length === 0) return null;
  const near = known.reduce((a, b) => (b.ratio > a.ratio ? b : a));
  const share = Math.floor(near.ratio * 100);
  return `The closest call was the ${near.coin} ${near.rule.name}, which reached ${share}% of its alert limit.`;
}

function overview(summary) {
  if (summary.coins.length === 0) {
    return "No market data was saved for this night. There are no prices or alerts to summarize.";
  }
  return [watchSentence(summary), moveSentence(summary), alertSentence(summary)].filter(Boolean).join(" ");
}

function headerSection(summary) {
  return [
    `# Night Watch morning report: ${summary.night}`,
    "",
    overview(summary),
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
    "| Coin | First price | Last price | Price change overnight | Peak funding | OI change overnight | Peak basis (bps) | Alerts |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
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

function closenessCell({ peak, limit, ratio, rule }) {
  if (ratio === null) return "n/a";
  return `${fmt(peak, rule.digits)} of ${fmt(limit, rule.digits)} (${Math.floor(ratio * 100)}%)`;
}

function closenessSection(summary) {
  if (summary.alerts || summary.coins.length === 0) return [];
  const cells = closeness(summary);
  const row = (c) => `| ${[c.coin, ...cells.filter((x) => x.coin === c.coin).map(closenessCell)].join(" | ")} |`;
  return [
    "",
    "## How close each coin came to an alert",
    "",
    "Largest reading of the night in either direction, against the alert limit set when this report was written.",
    "",
    "| Coin | Funding rate | Open-interest jump in one cycle (%) | Gap to oracle price (bps) |",
    "| --- | --- | --- | --- |",
    ...summary.coins.map(row),
  ];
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
    closenessSection(summary),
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
  // Older memory entries hold planned hours, so prefer what that night's log shows.
  const history = (await previousNights(store, night)).map((entry) => ({
    ...entry,
    hours: loggedHours(config.runsDir, entry.night) ?? entry.hours,
  }));
  const file = reportPath(config.runsDir, night);
  writeTextAtomic(file, renderReport(summary, history));
  await saveNightSummary(store, summary);
  if (logger) logger.note("report.written", undefined, file);
  return { file, summary, history };
}
