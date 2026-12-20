import test from "node:test";
import assert from "node:assert/strict";
import {
  createMarketSource,
  fetchLiveMarkets,
  fixtureMarkets,
  parseMetaAndCtxs,
  seededRandom,
} from "../src/market.js";
import { loadConfig } from "../src/config.js";

const PAYLOAD = [
  { universe: [{ name: "BTC" }, { name: "DOGE" }, { name: "ETH" }] },
  [
    { markPx: "100", oraclePx: "99.9", funding: "0.0001", openInterest: "5", dayNtlVlm: "10" },
    { markPx: "1", oraclePx: "1", funding: "0", openInterest: "1", dayNtlVlm: "1" },
    { markPx: "50", oraclePx: "50", funding: "0.0002", openInterest: "7", dayNtlVlm: "20" },
  ],
];

test("seededRandom is deterministic", () => {
  const a = seededRandom(5);
  const b = seededRandom(5);
  assert.equal(a(), b());
  assert.notEqual(seededRandom(5)(), seededRandom(6)());
});

test("fixtureMarkets is deterministic and covers the watchlist", () => {
  const args = { watchlist: ["BTC", "ETH", "SOL", "HYPE", "XYZ"], cycle: 3, seed: 7 };
  const rows = fixtureMarkets(args);
  assert.deepEqual(rows, fixtureMarkets(args));
  assert.deepEqual(rows.map((r) => r.coin), args.watchlist);
  for (const row of rows) {
    for (const key of ["markPx", "oraclePx", "funding", "openInterest", "dayNtlVlm"]) {
      assert.equal(typeof row[key], "number");
    }
  }
  assert.notDeepEqual(rows, fixtureMarkets({ ...args, cycle: 4 }));
});

test("parseMetaAndCtxs matches universe to ctxs and filters by watchlist", () => {
  const rows = parseMetaAndCtxs(PAYLOAD, ["BTC", "ETH"]);
  assert.deepEqual(rows.map((r) => r.coin), ["BTC", "ETH"]);
  assert.equal(rows[1].markPx, 50);
  assert.equal(rows[1].funding, 0.0002);
});

test("parseMetaAndCtxs rejects malformed payloads", () => {
  assert.throws(() => parseMetaAndCtxs({}, ["BTC"]), /unexpected/);
  assert.throws(() => parseMetaAndCtxs([{}], ["BTC"]), /unexpected/);
});

test("fetchLiveMarkets posts metaAndAssetCtxs", async () => {
  const config = loadConfig({ WATCHLIST: "BTC" }, "/tmp");
  let seen;
  const fake = async (url, init) => {
    seen = { url, init };
    return { ok: true, json: async () => PAYLOAD };
  };
  const rows = await fetchLiveMarkets(config, fake);
  assert.equal(seen.url, "https://api.hyperliquid.xyz/info");
  assert.equal(seen.init.method, "POST");
  assert.deepEqual(JSON.parse(seen.init.body), { type: "metaAndAssetCtxs" });
  assert.equal(rows.length, 1);
});

test("fetchLiveMarkets throws on HTTP errors", async () => {
  const config = loadConfig({}, "/tmp");
  await assert.rejects(fetchLiveMarkets(config, async () => ({ ok: false, status: 503 })), /503/);
});

test("createMarketSource counts calls and honours MARKET_SOURCE=fixture", async () => {
  const config = loadConfig({ MARKET_SOURCE: "fixture" }, "/tmp");
  const source = createMarketSource(config, async () => {
    throw new Error("network must not be used");
  });
  const rows = await source.fetch({ cycle: 1 });
  assert.equal(rows.length, 4);
  assert.equal(source.calls, 1);
});

test("createMarketSource uses the injected fetch for live data", async () => {
  const config = loadConfig({ WATCHLIST: "BTC" }, "/tmp");
  const source = createMarketSource(config, async () => ({ ok: true, json: async () => PAYLOAD }));
  assert.equal((await source.fetch({ cycle: 0 })).length, 1);
});
