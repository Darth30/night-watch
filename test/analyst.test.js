import test from "node:test";
import assert from "node:assert/strict";
import {
  analystSpec,
  buildPrompt,
  createAnalystTools,
  findingsPath,
  parseFlagsFromPrompt,
  rulesWriter,
  scoreRisk,
} from "../src/agents/analyst.js";
import { createScoutTools } from "../src/agents/scout.js";
import { createMarketSource } from "../src/market.js";
import { createModel, createRulesModel, requestText } from "../src/model.js";
import { loadConfig } from "../src/config.js";
import { readJson } from "../src/fsutil.js";
import { cleanup, tmpDir } from "./helpers.js";

const THRESHOLDS = { fundingAlert: 0.0005, oiSpikePct: 5, basisBps: 25 };

function row(coin, over = {}) {
  return { coin, markPx: 100, oraclePx: 100, funding: 0.0001, openInterest: 1000, dayNtlVlm: 1, ...over };
}

test("scoreRisk raises no flags for calm markets", () => {
  const { flags, markets } = scoreRisk({ rows: [row("BTC")], thresholds: THRESHOLDS });
  assert.deepEqual(flags, []);
  assert.equal(markets[0].oiChangePct, null);
});

test("scoreRisk flags funding, OI spike and basis at their thresholds", () => {
  const rows = [
    row("BTC", { funding: 0.0005 }),
    row("ETH", { openInterest: 1050 }),
    row("SOL", { markPx: 100.25 }),
  ];
  const previousRows = [row("BTC"), row("ETH"), row("SOL")];
  const { flags } = scoreRisk({ rows, previousRows, thresholds: THRESHOLDS });
  assert.deepEqual(flags.map((f) => [f.coin, f.type]), [
    ["BTC", "funding"],
    ["ETH", "oi_spike"],
    ["SOL", "basis"],
  ]);
});

test("scoreRisk uses absolute values and stays quiet just below thresholds", () => {
  const rows = [
    row("BTC", { funding: -0.0006, openInterest: 900, markPx: 99.5 }),
    row("ETH", { funding: 0.00049, openInterest: 1049, markPx: 100.24 }),
  ];
  const { flags } = scoreRisk({ rows, previousRows: [row("BTC"), row("ETH")], thresholds: THRESHOLDS });
  assert.deepEqual(flags.map((f) => f.coin), ["BTC", "BTC", "BTC"]);
});

test("scoreRisk handles zero oracle and zero previous OI", () => {
  const { markets } = scoreRisk({
    rows: [row("BTC", { oraclePx: 0 })],
    previousRows: [row("BTC", { openInterest: 0 })],
    thresholds: THRESHOLDS,
  });
  assert.equal(markets[0].basisBps, 0);
  assert.equal(markets[0].oiChangePct, null);
});

test("prompt round-trips flags and rulesWriter writes at most 4 sentences", () => {
  const flags = [
    { coin: "BTC", type: "funding", value: 0.0007, threshold: 0.0005 },
    { coin: "ETH", type: "oi_spike", value: 6.1, threshold: 5 },
    { coin: "SOL", type: "basis", value: 30, threshold: 25 },
    { coin: "HYPE", type: "funding", value: 0.001, threshold: 0.0005 },
    { coin: "XRP", type: "mystery", value: 1, threshold: 1 },
  ];
  const prompt = buildPrompt(flags);
  assert.deepEqual(parseFlagsFromPrompt(prompt), flags);
  const text = rulesWriter(prompt);
  assert.equal(text.match(/\.(\s|$)/g).length, 4);
  assert.match(text, /5 flag\(s\)/);
});

test("rulesWriter handles empty, missing and corrupt flag JSON", () => {
  assert.match(rulesWriter(buildPrompt([])), /No risk flags/);
  assert.match(rulesWriter("nothing here"), /No risk flags/);
  assert.match(rulesWriter("FLAGS_JSON: {oops"), /No risk flags/);
  assert.match(rulesWriter("FLAGS_JSON: {\"a\":1}"), /No risk flags/);
  assert.match(rulesWriter(buildPrompt([{ coin: "X", type: "zzz" }])), /X raised a zzz flag/);
});

test("analystSpec has no tools", () => {
  const spec = analystSpec("m");
  assert.deepEqual(spec.tools, []);
  assert.equal(spec.model, "m");
});

test("score_risk tool compares with the previous snapshot; append_findings writes", async () => {
  const dir = tmpDir();
  const config = loadConfig({ MARKET_SOURCE: "fixture", NIGHT_WATCH_HOME: dir }, dir);
  const [, saveSnapshot] = createScoutTools({ config, source: createMarketSource(config) });
  const [scoreTool, appendTool] = createAnalystTools({ config });
  await saveSnapshot.execute({ night: "n", cycle: 0, rows: [row("BTC")] });
  const out = await scoreTool.execute({ night: "n", cycle: 1, rows: [row("BTC", { openInterest: 2000 })] });
  assert.equal(out.flags[0].type, "oi_spike");
  assert.match(out.prompt, /FLAGS_JSON:/);
  const first = await scoreTool.execute({ night: "n", cycle: 0, rows: [row("BTC")] });
  assert.equal(first.flags.length, 0);
  const res = await appendTool.execute({ night: "n", cycle: 1, markets: out.markets, flags: out.flags, notes: "hi" });
  assert.equal(res.flagCount, 1);
  assert.equal(readJson(findingsPath(config.stateDir, "n", 1)).notes, "hi");
  cleanup(dir);
});

test("createRulesModel answers from the prompt; createModel picks rules by default", async () => {
  const prompt = buildPrompt([{ coin: "BTC", type: "funding", value: 0.001, threshold: 0.0005 }]);
  const model = createRulesModel();
  const reply = await model.generate({ agent: {}, messages: [{ role: "user", content: prompt }], tools: [], modalities: [] });
  assert.match(reply.content, /BTC funding/);
  assert.equal(createModel({ liveModel: null }).id, "night-watch-rules");
  assert.equal(requestText({ messages: [] }), "");
  assert.equal(requestText({ messages: [{ role: "user", content: [{ text: "a" }, {}] }] }), "a\n");
});
