import test from "node:test";
import assert from "node:assert/strict";
import { cyclesPerNight, loadConfig } from "../src/config.js";

test("loadConfig applies defaults", () => {
  const c = loadConfig({}, "/tmp/x");
  assert.equal(c.marketSource, "live");
  assert.deepEqual(c.watchlist, ["BTC", "ETH", "SOL", "HYPE"]);
  assert.equal(c.fundingAlert, 0.0005);
  assert.equal(c.oiSpikePct, 5);
  assert.equal(c.basisBps, 25);
  assert.equal(c.liveModel, null);
  assert.equal(c.stateDir, "/tmp/x/state");
});

test("loadConfig reads env overrides and ignores bad numbers", () => {
  const c = loadConfig(
    {
      MARKET_SOURCE: "fixture",
      WATCHLIST: "BTC, DOGE",
      FUNDING_ALERT: "0.001",
      OI_SPIKE_PCT: "abc",
      OMEGA_LIVE_MODEL: "openai:gpt-x",
      CYCLE_MINUTES: "15",
      NIGHT_HOURS: "2",
    },
    "/tmp/x",
  );
  assert.equal(c.marketSource, "fixture");
  assert.deepEqual(c.watchlist, ["BTC", "DOGE"]);
  assert.equal(c.fundingAlert, 0.001);
  assert.equal(c.oiSpikePct, 5);
  assert.equal(c.liveModel, "openai:gpt-x");
  assert.equal(cyclesPerNight(c), 8);
});

test("cyclesPerNight is at least one", () => {
  assert.equal(cyclesPerNight({ nightHours: 0, cycleMinutes: 30 }), 1);
});
