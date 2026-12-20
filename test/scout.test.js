import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createScoutTools, listSnapshots, loadPreviousSnapshot, snapshotPath } from "../src/agents/scout.js";
import { createMarketSource } from "../src/market.js";
import { loadConfig } from "../src/config.js";
import { readJson } from "../src/fsutil.js";
import { cleanup, tmpDir } from "./helpers.js";

function setup() {
  const dir = tmpDir();
  const config = loadConfig({ MARKET_SOURCE: "fixture", NIGHT_WATCH_HOME: dir }, dir);
  const source = createMarketSource(config);
  const [fetchMarkets, saveSnapshot] = createScoutTools({ config, source });
  return { dir, config, source, fetchMarkets, saveSnapshot };
}

test("fetch_markets returns rows from the market source", async () => {
  const { dir, fetchMarkets, source } = setup();
  assert.equal(fetchMarkets.name, "fetch_markets");
  const out = await fetchMarkets.execute({ night: "n", cycle: 0 });
  assert.equal(out.rows.length, 4);
  assert.equal(source.calls, 1);
  cleanup(dir);
});

test("save_snapshot writes and overwrites the snapshot file", async () => {
  const { dir, config, saveSnapshot } = setup();
  await saveSnapshot.execute({ night: "n", cycle: 2, rows: [{ coin: "BTC" }] });
  await saveSnapshot.execute({ night: "n", cycle: 2, rows: [{ coin: "ETH" }] });
  const file = snapshotPath(config.stateDir, "n", 2);
  assert.deepEqual(readJson(file).rows, [{ coin: "ETH" }]);
  assert.equal(fs.readdirSync(config.stateDir + "/snapshots/n").length, 1);
  cleanup(dir);
});

test("loadPreviousSnapshot finds the latest earlier cycle; listSnapshots sorts numerically", async () => {
  const { dir, config, saveSnapshot } = setup();
  for (const cycle of [0, 2, 10]) {
    await saveSnapshot.execute({ night: "n", cycle, rows: [] });
  }
  assert.equal(loadPreviousSnapshot(config.stateDir, "n", 10).cycle, 2);
  assert.equal(loadPreviousSnapshot(config.stateDir, "n", 0), null);
  assert.deepEqual(listSnapshots(config.stateDir, "n").map((s) => s.cycle), [0, 2, 10]);
  assert.deepEqual(listSnapshots(config.stateDir, "missing"), []);
  cleanup(dir);
});
