import path from "node:path";
import { tool } from "@future-agi/omega-core";
import { writeJsonAtomic } from "../fsutil.js";
import { loadPreviousSnapshot } from "./scout.js";

export const ANALYST_AGENT_ID = "risk-analyst";
export const PROMPT_MARKER = "FLAGS_JSON:";

const INSTRUCTIONS =
  "You are the Night Watch risk analyst. Explain the given risk flags in at most 4 sentences. " +
  "Be factual, name the coins, and do not give trading advice.";

export function analystSpec(modelId) {
  return {
    id: ANALYST_AGENT_ID,
    name: "Risk Analyst",
    instructions: INSTRUCTIONS,
    model: modelId,
    tools: [],
  };
}

export function basisBpsOf(row) {
  if (!row.oraclePx) return 0;
  return ((row.markPx - row.oraclePx) / row.oraclePx) * 10000;
}

export function oiChangePct(row, previousRow) {
  if (!previousRow || !previousRow.openInterest) return null;
  return ((row.openInterest - previousRow.openInterest) / previousRow.openInterest) * 100;
}

function flag(coin, type, value, threshold) {
  return { coin, type, value: Number(value.toFixed(6)), threshold };
}

function flagsFor(market, thresholds) {
  const found = [];
  if (Math.abs(market.funding) >= thresholds.fundingAlert) {
    found.push(flag(market.coin, "funding", market.funding, thresholds.fundingAlert));
  }
  if (market.oiChangePct !== null && Math.abs(market.oiChangePct) >= thresholds.oiSpikePct) {
    found.push(flag(market.coin, "oi_spike", market.oiChangePct, thresholds.oiSpikePct));
  }
  if (Math.abs(market.basisBps) >= thresholds.basisBps) {
    found.push(flag(market.coin, "basis", market.basisBps, thresholds.basisBps));
  }
  return found;
}

function toMarket(row, previousRows) {
  const previous = previousRows.find((p) => p.coin === row.coin);
  return {
    coin: row.coin,
    markPx: row.markPx,
    oraclePx: row.oraclePx,
    funding: row.funding,
    openInterest: row.openInterest,
    oiChangePct: oiChangePct(row, previous),
    basisBps: basisBpsOf(row),
  };
}

export function scoreRisk({ rows, previousRows = [], thresholds }) {
  const markets = rows.map((row) => toMarket(row, previousRows));
  const flags = markets.flatMap((market) => flagsFor(market, thresholds));
  return { markets, flags };
}

export function buildPrompt(flags) {
  const header = "Explain these risk flags in at most 4 sentences.";
  return `${header}\n${PROMPT_MARKER} ${JSON.stringify(flags)}`;
}

export function parseFlagsFromPrompt(prompt) {
  const index = prompt.indexOf(PROMPT_MARKER);
  if (index < 0) return [];
  const line = prompt.slice(index + PROMPT_MARKER.length).split("\n")[0];
  try {
    const parsed = JSON.parse(line);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const TEMPLATES = {
  funding: (f) => `${f.coin} funding is ${f.value} against an alert level of ${f.threshold}.`,
  oi_spike: (f) => `${f.coin} open interest moved ${f.value}% since the last snapshot.`,
  basis: (f) => `${f.coin} mark price sits ${f.value} bps from the oracle.`,
};

function describeFlag(item) {
  const template = TEMPLATES[item.type];
  return template ? template(item) : `${item.coin} raised a ${item.type} flag.`;
}

export function rulesWriter(prompt) {
  const flags = parseFlagsFromPrompt(prompt);
  if (flags.length === 0) return "No risk flags were raised this cycle; all watched markets are within thresholds.";
  const coins = [...new Set(flags.map((f) => f.coin))];
  const intro = `${flags.length} flag(s) were raised on ${coins.join(", ")}.`;
  const details = flags.slice(0, 3).map(describeFlag);
  return [intro, ...details].join(" ");
}

export function findingsPath(stateDir, night, cycle) {
  return path.join(stateDir, "findings", night, `${cycle}.json`);
}

export function createAnalystTools({ config }) {
  const scoreRiskTool = tool({
    name: "score_risk",
    description: "Deterministically score risk flags for a market snapshot.",
    inputSchema: { night: "string", cycle: "number", rows: "array" },
    annotations: { readOnly: true, idempotent: true, openWorld: false },
    mutating: false,
    execute({ night, cycle, rows }) {
      const previous = loadPreviousSnapshot(config.stateDir, night, cycle);
      const thresholds = {
        fundingAlert: config.fundingAlert,
        oiSpikePct: config.oiSpikePct,
        basisBps: config.basisBps,
      };
      const { markets, flags } = scoreRisk({
        rows,
        previousRows: previous ? previous.rows : [],
        thresholds,
      });
      return { markets, flags, prompt: buildPrompt(flags) };
    },
  });

  const appendFindings = tool({
    name: "append_findings",
    description: "Write the findings for this cycle. Overwrite-safe.",
    inputSchema: { night: "string", cycle: "number", markets: "array", flags: "array", notes: "string" },
    annotations: { readOnly: false, idempotent: true, openWorld: false },
    mutating: true,
    execute({ night, cycle, markets, flags, notes }) {
      const file = findingsPath(config.stateDir, night, cycle);
      writeJsonAtomic(file, { night, cycle, savedAt: new Date().toISOString(), markets, flags, notes });
      return { path: file, flagCount: flags.length };
    },
  });

  return [scoreRiskTool, appendFindings];
}
