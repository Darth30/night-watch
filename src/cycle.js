import path from "node:path";
import {
  AgentWorkflowRunner,
  FileOmegaDurableTaskJournalStore,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
} from "@future-agi/omega-core";
import { createCheckpointStore } from "./checkpoint.js";
import { createLogger } from "./logger.js";
import { createMarketSource } from "./market.js";
import { buildWorkflow } from "./workflow.js";

export function cycleIdFor(night, cycle) {
  return `${night}#${cycle}`;
}

function createRuntime({ tools, model }) {
  const providers = new ProviderRegistry().register(model);
  const registry = new ToolRegistry();
  for (const item of tools) registry.register(item);
  return new OmegaRuntime({ providers, tools: registry });
}

function describeCheckpoint(checkpoint) {
  return `superstep ${checkpoint.superstep} next [${checkpoint.nextNodeIds.join(", ")}]`;
}

function makeEventHandler({ cycleId, logger, checkpoints }) {
  return (event) => {
    logger.event(cycleId, event);
    if (event.kind !== "workflow.checkpointed" || !event.checkpoint) return;
    checkpoints.save(cycleId, event.checkpoint);
    logger.note(event.kind, cycleId, describeCheckpoint(event.checkpoint));
  };
}

export function createCycleRunner({ config, source, model, logger, checkpoints }) {
  const built = buildWorkflow({ config, source, modelId: model.id });
  const runtime = createRuntime({ tools: built.tools, model });
  const journalStore = new FileOmegaDurableTaskJournalStore(path.join(config.stateDir, "tool-journal.json"));

  function makeRunner(cycleId) {
    return new AgentWorkflowRunner({
      runtime,
      agents: [built.spec],
      journal: { store: journalStore, runId: cycleId },
      onEvent: makeEventHandler({ cycleId, logger, checkpoints }),
    });
  }

  async function execute(runner, input, checkpoint) {
    if (!checkpoint) return runner.run(built.workflow, { input });
    return runner.resume(built.workflow, { input: checkpoint.state.input }, { checkpoint });
  }

  async function runCycle(night, cycle) {
    const cycleId = cycleIdFor(night, cycle);
    const checkpoint = checkpoints.load(cycleId);
    if (checkpoint) logger.note("cycle.resumed", cycleId, describeCheckpoint(checkpoint));
    else logger.note("cycle.started", cycleId, "fresh run");
    const result = await execute(makeRunner(cycleId), { night, cycle }, checkpoint);
    if (result.status !== "succeeded") {
      throw new Error(`cycle ${cycleId} ${result.status}: ${result.statusReason || "no reason given"}`);
    }
    checkpoints.clear();
    logger.note("cycle.finished", cycleId, `supersteps=${result.supersteps}`);
    return result;
  }

  return { runCycle, built };
}

export function createStack({ config, model, night, source }) {
  const market = source || createMarketSource(config);
  const logger = createLogger({ runsDir: config.runsDir, night });
  const checkpoints = createCheckpointStore(config.stateDir);
  const runner = createCycleRunner({ config, source: market, model, logger, checkpoints });
  return { source: market, logger, checkpoints, runner };
}
