import { agentStep, defineWorkflow, inputStep, outputStep, toolStep } from "@future-agi/omega-core";
import { analystSpec, createAnalystTools } from "./agents/analyst.js";
import { createScoutTools } from "./agents/scout.js";

export const STEP_IDS = [
  "input",
  "fetch_markets",
  "save_snapshot",
  "score_risk",
  "analyst",
  "append_findings",
  "final",
];

const NIGHT = "{{input.night}}";
const CYCLE = "{{input.cycle}}";
const ROWS = "{{nodes.fetch_markets.content.rows}}";

function buildSteps({ tools, spec, config }) {
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  return [
    inputStep("input"),
    toolStep("fetch_markets", byName.fetch_markets, {
      arguments: { night: NIGHT, cycle: CYCLE },
      retry: { maxAttempts: 3, backoffMs: config.fetchRetryBackoffMs },
    }),
    toolStep("save_snapshot", byName.save_snapshot, {
      arguments: { night: NIGHT, cycle: CYCLE, rows: ROWS },
    }),
    toolStep("score_risk", byName.score_risk, {
      arguments: { night: NIGHT, cycle: CYCLE, rows: ROWS },
    }),
    agentStep("analyst", spec, { input: "{{nodes.score_risk.content.prompt}}" }),
    toolStep("append_findings", byName.append_findings, {
      arguments: {
        night: NIGHT,
        cycle: CYCLE,
        markets: "{{nodes.score_risk.content.markets}}",
        flags: "{{nodes.score_risk.content.flags}}",
        notes: "{{nodes.analyst.content}}",
      },
    }),
    outputStep("final", { input: "{{nodes.append_findings.content}}" }),
  ];
}

export function buildWorkflow({ config, source, modelId }) {
  const tools = [
    ...createScoutTools({ config, source }),
    ...createAnalystTools({ config }),
  ];
  const spec = analystSpec(modelId);
  const steps = buildSteps({ tools, spec, config });
  const definition = defineWorkflow({ id: "night-watch-cycle", name: "night-watch-cycle", steps });
  return { definition, workflow: definition.workflow, tools, spec };
}
