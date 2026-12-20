import path from "node:path";

const DEFAULT_WATCHLIST = "BTC,ETH,SOL,HYPE";
const DEFAULT_API_URL = "https://api.hyperliquid.xyz/info";

function num(value, fallback) {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function list(value, fallback) {
  return String(value || fallback)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function cleanOrNull(value) {
  return value ? String(value) : null;
}

function thresholds(env) {
  return {
    fundingAlert: num(env.FUNDING_ALERT, 0.0005),
    oiSpikePct: num(env.OI_SPIKE_PCT, 5),
    basisBps: num(env.BASIS_BPS, 25),
  };
}

function paths(env, cwd) {
  const root = path.resolve(cwd, env.NIGHT_WATCH_HOME || ".");
  return {
    stateDir: path.join(root, env.STATE_DIR || "state"),
    runsDir: path.join(root, env.RUNS_DIR || "runs"),
  };
}

export function loadConfig(env = process.env, cwd = process.cwd()) {
  const dirs = paths(env, cwd);
  return {
    ...dirs,
    ...thresholds(env),
    marketSource: env.MARKET_SOURCE === "fixture" ? "fixture" : "live",
    marketUrl: env.HYPERLIQUID_API_URL || DEFAULT_API_URL,
    watchlist: list(env.WATCHLIST, DEFAULT_WATCHLIST),
    cycleMinutes: num(env.CYCLE_MINUTES, 30),
    nightHours: num(env.NIGHT_HOURS, 8),
    fixtureSeed: num(env.FIXTURE_SEED, 7),
    liveModel: cleanOrNull(env.OMEGA_LIVE_MODEL),
    fetchRetryBackoffMs: num(env.FETCH_BACKOFF_MS, 2000),
  };
}

export function cyclesPerNight(config) {
  return Math.max(1, Math.floor((config.nightHours * 60) / config.cycleMinutes));
}
