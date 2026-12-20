import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isEntryFile, main, parseArgs } from "../src/index.js";
import { reportPath } from "../src/report.js";
import { loadConfig } from "../src/config.js";
import { cleanup, tmpDir } from "./helpers.js";

const INDEX = fileURLToPath(new URL("../src/index.js", import.meta.url));

function capture() {
  const lines = { out: [], err: [] };
  return { lines, io: { out: (t) => lines.out.push(t), err: (t) => lines.err.push(t) } };
}

function envFor(dir) {
  return { MARKET_SOURCE: "fixture", NIGHT_WATCH_HOME: dir, CYCLE_MINUTES: "0.0001", FETCH_BACKOFF_MS: "1" };
}

test("parseArgs handles options and rejects bad input", () => {
  assert.deepEqual(parseArgs(["--night", "2026-01-02", "--max-cycles", "3"]).options, { night: "2026-01-02", maxCycles: 3 });
  assert.deepEqual(parseArgs([]).options, {});
  assert.match(parseArgs(["--bogus"]).error, /unknown argument/);
  assert.match(parseArgs(["--night"]).error, /needs a value/);
  assert.match(parseArgs(["--max-cycles", "x"]).error, /max-cycles/);
  assert.match(parseArgs(["--max-cycles", "0"]).error, /max-cycles/);
});

test("no command or an unknown command prints usage and exits 2", async () => {
  const a = capture();
  assert.equal(await main([], {}, a.io), 2);
  assert.match(a.lines.err.join("\n"), /Usage: night-watch/);
  const b = capture();
  assert.equal(await main(["nope"], {}, b.io), 2);
  assert.match(b.lines.err[0], /unknown command: nope/);
  const c = capture();
  assert.equal(await main(["run", "--bogus"], {}, c.io), 2);
});

test("run, status, report and a repeated run work end to end", async () => {
  const dir = tmpDir();
  const env = envFor(dir);
  const config = loadConfig(env, dir);
  const empty = capture();
  assert.equal(await main(["status"], env, empty.io), 0);
  assert.match(empty.lines.out[0], /no night started yet/);
  assert.match(empty.lines.out[1], /last reported night: none/);

  const run = capture();
  assert.equal(await main(["run", "--night", "2026-06-01", "--max-cycles", "2"], env, run.io), 0);
  assert.match(run.lines.out[0], /night 2026-06-01 finished: 2 cycles ok, 0 failed/);
  assert.equal(fs.existsSync(reportPath(config.runsDir, "2026-06-01")), true);

  const again = capture();
  assert.equal(await main(["run", "--night", "2026-06-01", "--max-cycles", "2"], env, again.io), 0);
  assert.match(again.lines.out[0], /already has a morning report/);

  const status = capture();
  await main(["status"], env, status.io);
  assert.match(status.lines.out[0], /night 2026-06-01: next cycle 2, completed 2, failed 0, done true/);
  assert.match(status.lines.out[1], /last reported night: 2026-06-01/);

  fs.rmSync(reportPath(config.runsDir, "2026-06-01"));
  const rebuilt = capture();
  assert.equal(await main(["report"], env, rebuilt.io), 0);
  assert.equal(fs.existsSync(reportPath(config.runsDir, "2026-06-01")), true);
  cleanup(dir);
});

test("report without a matching cursor fails", async () => {
  const dir = tmpDir();
  const none = capture();
  assert.equal(await main(["report"], envFor(dir), none.io), 1);
  assert.match(none.lines.err[0], /nothing to report/);
  cleanup(dir);
});

test("isEntryFile is true only for the module itself, and the script runs as a CLI", () => {
  assert.equal(isEntryFile(undefined, import.meta.url), false);
  assert.equal(isEntryFile(INDEX, new URL("file://" + INDEX).href), true);
  assert.equal(isEntryFile(fileURLToPath(import.meta.url), new URL("file://" + INDEX).href), false);
  const dir = tmpDir();
  const out = execFileSync(process.execPath, [INDEX, "status"], { env: { ...process.env, ...envFor(dir) }, encoding: "utf8" });
  assert.match(out, /no night started yet/);
  cleanup(dir);
});
