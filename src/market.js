const FIXTURE_BASES = {
  BTC: { mark: 97000, oi: 52000, vlm: 4.1e9 },
  ETH: { mark: 3400, oi: 640000, vlm: 2.2e9 },
  SOL: { mark: 190, oi: 9.5e6, vlm: 9.0e8 },
  HYPE: { mark: 24, oi: 2.2e7, vlm: 3.5e8 },
};
const DEFAULT_BASE = { mark: 10, oi: 1e6, vlm: 1e7 };

export function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(text) {
  let hash = 2166136261;
  for (const ch of text) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619);
  return hash >>> 0;
}

function round(value, digits) {
  return Number(value.toFixed(digits));
}

function fixtureRow(coin, cycle, seed) {
  const base = FIXTURE_BASES[coin] || DEFAULT_BASE;
  const rand = seededRandom(hashString(coin) ^ (seed * 7919) ^ (cycle * 104729));
  const drift = 1 + 0.003 * Math.sin(cycle * 0.7 + (hashString(coin) % 7));
  const markPx = base.mark * drift;
  const basisBps = (rand() - 0.5) * (cycle % 6 === 5 ? 120 : 20);
  const oraclePx = markPx / (1 + basisBps / 10000);
  const funding = 0.0001 + rand() * 0.0002 + (cycle % 5 === 4 ? 0.0005 : 0);
  const oiJump = cycle % 4 === 3 ? 0.07 : 0.004;
  return {
    coin,
    markPx: round(markPx, 4),
    oraclePx: round(oraclePx, 4),
    funding: round(funding, 8),
    openInterest: round(base.oi * (1 + oiJump * cycle * 0.2 + rand() * 0.01), 2),
    dayNtlVlm: round(base.vlm * (0.9 + rand() * 0.2), 2),
  };
}

export function fixtureMarkets({ watchlist, cycle, seed }) {
  return watchlist.map((coin) => fixtureRow(coin, cycle, seed));
}

export function parseMetaAndCtxs(payload, watchlist) {
  if (!Array.isArray(payload) || payload.length < 2) {
    throw new Error("unexpected metaAndAssetCtxs response");
  }
  const [meta, ctxs] = payload;
  const wanted = new Set(watchlist);
  const rows = [];
  meta.universe.forEach((asset, index) => {
    if (!wanted.has(asset.name) || !ctxs[index]) return;
    const ctx = ctxs[index];
    rows.push({
      coin: asset.name,
      markPx: Number(ctx.markPx),
      oraclePx: Number(ctx.oraclePx),
      funding: Number(ctx.funding),
      openInterest: Number(ctx.openInterest),
      dayNtlVlm: Number(ctx.dayNtlVlm),
    });
  });
  return rows;
}

export async function fetchLiveMarkets(config, fetchImpl = fetch) {
  const response = await fetchImpl(config.marketUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "metaAndAssetCtxs" }),
  });
  if (!response.ok) throw new Error(`market api returned HTTP ${response.status}`);
  return parseMetaAndCtxs(await response.json(), config.watchlist);
}

export function createMarketSource(config, fetchImpl = fetch) {
  const source = {
    calls: 0,
    async fetch({ cycle }) {
      source.calls += 1;
      if (config.marketSource === "fixture") {
        return fixtureMarkets({ watchlist: config.watchlist, cycle, seed: config.fixtureSeed });
      }
      return fetchLiveMarkets(config, fetchImpl);
    },
  };
  return source;
}
