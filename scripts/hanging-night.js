// Runs one cycle with a model that never answers. Used to be killed mid-analyst.
// Usage: node scripts/hanging-night.js <night> <cycle>   (config from env)
import { functionModel } from "@future-agi/omega-core/testing";
import { loadConfig } from "../src/config.js";
import { createStack } from "../src/cycle.js";

// Spawned with an IPC channel: never outlive the parent, even one that was SIGKILLed.
if (process.send) {
  process.once("disconnect", () => process.exit(1));
  if (!process.connected) process.exit(1);
}

const [night = "crash-night", cycleArg = "0"] = process.argv.slice(2);
const config = loadConfig(process.env);
const model = functionModel({ id: "hanging-model", respond: () => new Promise(() => {}) });
const { runner } = createStack({ config, model, night });

setInterval(() => {}, 60_000); // keep the event loop alive while the model hangs
await runner.runCycle(night, Number(cycleArg));
