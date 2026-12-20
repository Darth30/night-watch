#!/usr/bin/env node
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
import { createModel } from "./model.js";
import { loadCursor, loadSchedule, runNight } from "./night.js";
import { reportPath, writeMorningReport } from "./report.js";

export const USAGE = [
  "Usage: night-watch <command>",
  "  run [--night YYYY-MM-DD] [--max-cycles N]   run (or resume) tonight's watch",
  "  status                                       show the night cursor and schedule",
  "  report [--night YYYY-MM-DD]                  rebuild the morning report",
].join("\n");

export function parseArgs(args) {
  const options = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--night") options.night = args[++i];
    else if (arg === "--max-cycles") options.maxCycles = Number(args[++i]);
    else return { error: `unknown argument: ${arg}` };
  }
  if (options.night === undefined && args.includes("--night")) return { error: "--night needs a value" };
  if ("maxCycles" in options && !(options.maxCycles >= 1)) return { error: "--max-cycles needs a number >= 1" };
  return { options };
}

async function commandRun(config, options, io) {
  const result = await runNight({ config, model: createModel(config), night: options.night, maxCycles: options.maxCycles });
  if (result.alreadyDone) {
    io.out(result.message);
    return 0;
  }
  const { completed, failed } = result.cursor;
  io.out(`night ${result.night} finished: ${completed.length} cycles ok, ${failed.length} failed`);
  io.out(`report: ${reportPath(config.runsDir, result.night)}`);
  return 0;
}

function commandStatus(config, io) {
  const cursor = loadCursor(config.stateDir);
  const schedule = loadSchedule(config.stateDir);
  if (!cursor) io.out("no night started yet");
  else io.out(`night ${cursor.night}: next cycle ${cursor.nextCycle}, completed ${cursor.completed.length}, failed ${cursor.failed.length}, done ${cursor.done}`);
  io.out(`last reported night: ${schedule.lastNight || "none"} (lastRunAt ${schedule.lastRunAt || "never"})`);
  return 0;
}

async function commandReport(config, options, io) {
  const cursor = loadCursor(config.stateDir);
  if (!cursor || (options.night && cursor.night !== options.night)) {
    io.err("no cursor for that night; nothing to report");
    return 1;
  }
  const { file } = await writeMorningReport({ config, night: cursor.night, cursor });
  io.out(`report written: ${file}`);
  return 0;
}

function defaultIo() {
  return { out: (text) => console.log(text), err: (text) => console.error(text) };
}

export async function main(argv = process.argv.slice(2), env = process.env, io = defaultIo()) {
  const [command, ...rest] = argv;
  const parsed = parseArgs(rest);
  if (!command || parsed.error) {
    io.err(parsed.error || USAGE);
    io.err(USAGE);
    return 2;
  }
  const config = loadConfig(env);
  if (command === "run") return commandRun(config, parsed.options, io);
  if (command === "status") return commandStatus(config, io);
  if (command === "report") return commandReport(config, parsed.options, io);
  io.err(`unknown command: ${command}`);
  io.err(USAGE);
  return 2;
}

export function isEntryFile(argv1, moduleUrl) {
  if (!argv1) return false;
  return fs.realpathSync(argv1) === fileURLToPath(moduleUrl);
}

if (isEntryFile(process.argv[1], import.meta.url)) {
  process.exitCode = await main();
}
